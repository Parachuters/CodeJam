# Architecture

Volc Agent Launchpad is a single-node control plane for hackathon use. Its
middleware feature is causal execution checkpoints: planned execution stages,
an append-only execution ledger, and recoverable workspace snapshots linked at
subtask boundaries.

The version-control layer is intentionally above Git. Git can describe file
state, but it does not know which Agent subtask produced that state, what
runtime evidence preceded it, whether validation passed, or which point is safe
to resume from. This architecture versions the Agent execution path by linking
workspace state, trace evidence, validation, decision state, and recovery
lineage into one checkpoint graph.

```mermaid
flowchart LR
    Service["AgentService<br/>Node.js + TypeScript orchestration"]
    Codex["Codex runtime<br/>Codex CLI + Volcengine Ark"]
    Workspace["Agent workspace<br/>filesystem-backed mutable files"]
    Store["JSON store<br/>atomic JSON persistence"]
    Git["Git<br/>optional file diff layer"]

    subgraph Middleware["Middleware version-control layer"]
      Stages["Subtask controller<br/>Codex JSON stage plans"]
      Ledger["Execution ledger<br/>normalized Codex JSON events"]
      Checkpoint["Causal checkpoint manager<br/>filesystem snapshots + metadata"]
      Recovery["Recovery graph<br/>verify, rollback, fork, resume, compare"]
    end

    Service -->|starts Run, traceId, pre-run checkpoint| Stages
    Stages -->|asks for plan, then runs one stage at a time| Codex
    Codex -->|safe runtime evidence| Ledger
    Codex -->|file edits and validations| Workspace
    Workspace -->|copied at stage boundary| Checkpoint
    Ledger -->|explains the state transition| Checkpoint
    Checkpoint -->|parentage, branch, verification, continuation| Recovery
    Recovery -->|restore or branch files| Workspace
    Recovery -->|seed resumed work| Codex
    Workspace -.->|can still show file diffs| Git
    Git -.->|does not know task, evidence, validation, or continuation| Ledger
    Ledger --> Store
    Checkpoint --> Store
    Recovery --> Store
```

## Components

### Web UI

Lists Agents, manages lifecycle actions, submits prompts, and polls asynchronous
Runs. It renders a stage-first execution timeline where subtask checkpoints are
the main nodes and trace evidence expands inside each stage. It never receives
the Ark API key.

### Fastify API

Validates requests, protects remote demos with a shared bearer token, and
serves the compiled Web UI. The token is not user identity or authorization.

### AgentService

Coordinates lifecycle state, persistence, workspaces, Runs, execution events,
run stages, causal checkpoints, recovery, and branch comparison. One Agent can
have only one active Run.

```text
ready -> busy -> ready
  |       |
  v       v
stopped  error
```

Interrupted Runs become `cancelled` after a restart.

### Version-control layer

The version-control layer treats a recoverable Agent state as more than a file
snapshot. Each checkpoint captures five architectural concerns:

1. Workspace copy: the files that can be restored.
2. Causal interval: the ordered execution events since the parent checkpoint.
3. Verification: whether validation evidence passed, failed, or was unavailable.
4. Decision state: redacted model-visible goal, completed work, assumptions,
   evidence, unresolved issues, and next action.
5. Lineage: parent checkpoint, branch ID, run ID, trace ID, and continuation
   mode.

This gives the control plane a checkpoint graph with branchable recovery
points. Rollback restores files on the current branch and appends recovery
evidence. Fork restores the same files under a new branch ID while preserving
the failed path for comparison. Resume either reuses an aligned thread or starts
a fresh seeded thread when the original conversation has advanced beyond the
selected checkpoint.

### Technologies behind the version-control layer

The control plane is a Node.js and TypeScript service. Fastify exposes the API
surface, while `AgentService` serializes run state so a single Agent cannot
mutate the same workspace from two active Runs at once.

Codex runs through the Codex CLI, backed by the Volcengine Ark Responses API.
The middleware asks Codex for a bounded JSON stage plan when available, then
executes one stage at a time so checkpoints align with meaningful task
boundaries.

Runtime evidence comes from Codex JSON stream events. The middleware normalizes
those events into a smaller execution vocabulary before persistence, so the
checkpoint graph is not tied to every raw runtime record.

Checkpoints use filesystem snapshots for restorable workspace state and JSON
metadata for trace intervals, verification, decision state, branch lineage, and
continuation. Git remains optional: it can show file diffs, but the middleware
owns the Agent execution version-control model.

### Storage

```text
data/launchpad.json       Agent, message, Run, stage, event, and checkpoint metadata
workspaces/AgentID/       Agent-created files
workspaces/.deleted/      Archived deleted workspaces
codex-home/               Codex configuration and sessions
```

`JsonStore` serializes writes and atomically replaces one JSON file. It supports
one process only.

### Runtime providers

- `CodexRunner` runs Codex inside the application container for ECS.
- `ContainerCodexRunner` starts one disposable Docker, Colima, or Podman
  container for every local turn.

Both providers use argv-only process execution, bound output and time, request
bounded model-visible stage plans when available, resume the stored Codex
thread, emit bounded execution evidence, and escalate termination after a grace
period.

### Causal checkpoints

Each Run receives a stable `traceId`. When a safe plan is available, the
middleware decomposes the initial task into ordered stages and executes them
sequentially. Each completed stage closes with a recoverable checkpoint. The
middleware records ordered execution events for orchestration, model activity,
command/runtime activity when available, validation, checkpoints, recovery, and
redaction. A checkpoint closes the event interval since its parent checkpoint
and stores workspace state, verification status, redacted model-visible
decision state, stage linkage, and continuation metadata. A failed transition
points to the last verified recovery checkpoint when one exists.

### Subtask checkpoints

Subtask checkpoints are the user-facing unit of recovery. Before execution, the
runner may produce a bounded model-visible stage plan. The middleware then runs
each stage as a focused Agent turn and asks the Agent to stop at that boundary.
If the Agent writes a checkpoint request to `.harness/checkpoints.jsonl`, the
middleware validates and records it. If it does not, the middleware still
creates the stage checkpoint so the run remains recoverable.

Each stage has a status, checkpoint intent, evidence references, trace bounds,
verification status, and optional checkpoint ID. The browser renders stages as
primary timeline nodes, with expandable evidence, file changes, decision state,
and recovery actions. This is what makes long Agent tasks inspectable: the user
can see not only that files changed, but which subtask changed them and whether
the stage produced validation evidence.

### Execution ledger

The execution ledger is append-only within the single-node POC. Runtime
providers convert available Codex JSON stream records into a small safe event
vocabulary:

- `orchestration`
- `model_activity`
- `command_execution`
- `file_change`
- `validation`
- `checkpoint`
- `recovery`
- `redaction`

Events carry Agent, Run, trace, stage, parent event, checkpoint, status, timing,
bounded redacted metadata, errors, and usage where available. Sequence numbers
are allocated by the service, so the UI can reconstruct order without relying
on timestamps alone.

### Recovery and comparison

Recovery does not delete history. A failed branch remains inspectable after the
user rolls back or forks. Comparison identifies the common ancestor checkpoint,
workspace diff, branch IDs, verification status, stage status, duration, and
usage where available. The recovery recommendation is conservative: it points
to the last verified checkpoint before a failure and states that the failure
occurred in or after the next transition.

This differs from Git in the control plane's unit of meaning. Git commits are
repository states. Causal checkpoints are Agent execution states: file state
plus the evidence and continuation context needed to safely inspect, recover,
fork, and resume autonomous work.

## Deployment profiles

| Profile | Control plane | Agent execution |
| --- | --- | --- |
| Local POC | Host Node.js | Disposable local container |
| ECS | Application container | Codex process in the same container |
| Local development | Host Node.js | Host Codex process |

## Extension seams

| Track | Primary seam | Expected change |
| --- | --- | --- |
| Glass Box | `AgentRunner`, `AgentRun`, `AgentSnapshot` | Implemented as stage checkpoints, causal execution evidence, and a unified timeline. |
| Bouncer | API routes, Agent ownership | Add identity and server-side authorization. |
| Kill Switch | `AgentRunner` | Add threat-specific policy or a stronger sandbox. |

The current container or ECS instance is the POC trust boundary. Ordinary
containers are not hardened multi-tenant isolation.

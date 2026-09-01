# One-page architecture: Agent execution version control

Volc Agent Launchpad adds a version-control layer above the normal coding
workspace. Git can show file diffs; this layer links those diffs to Agent
subtasks, ordered execution evidence, validation status, branch lineage, and
safe continuation context.

```mermaid
flowchart LR
    Service["AgentService<br/>Node.js + TypeScript"]
    Codex["Codex runtime<br/>Codex CLI + Ark"]
    Workspace["Workspace<br/>filesystem snapshots"]
    Git["Git<br/>file diffs only"]
    Store["Store<br/>atomic JSON"]

    subgraph Middleware["Middleware version-control layer"]
      Stages["Subtask controller<br/>Codex JSON stage plans"]
      Ledger["Execution ledger<br/>normalized runtime events"]
      Checkpoint["Causal checkpoint<br/>files + evidence interval"]
      Recovery["Recovery graph<br/>verify, rollback, fork, resume, compare"]
    end

    Service -->|traceId, pre-run state| Stages
    Stages -->|plan and execute stages| Codex
    Codex -->|runtime evidence| Ledger
    Codex -->|edits and validation| Workspace
    Workspace -->|copy at boundary| Checkpoint
    Ledger -->|causal interval| Checkpoint
    Checkpoint -->|verification + lineage| Recovery
    Recovery -->|restore or branch| Workspace
    Recovery -->|seed continuation| Codex
    Workspace -.-> Git
    Git -.->|missing execution context| Ledger
    Ledger --> Store
    Checkpoint --> Store
    Recovery --> Store
```

## Component Interaction

1. `AgentService` owns run orchestration, stage sequencing, and serialized state changes.
2. Codex owns code generation, file edits, tool execution, and validation attempts.
3. The middleware version-control layer records what happened, captures the workspace at subtask boundaries, and links each checkpoint to the evidence that produced it.
4. Git remains optional and file-centric; it does not provide task boundaries, validation status, branchable Agent continuation, or failure-localized recovery.

## Technologies Used

- Node.js + TypeScript: control-plane orchestration and serialized run state.
- Codex CLI + Volcengine Ark: Agent runtime for planning, editing, tool use, and validation.
- Codex JSON events: evidence stream normalized into the execution ledger.
- Filesystem snapshots + atomic JSON: restorable workspace state plus checkpoint metadata.
- Git: optional comparison layer for file diffs only.

## Version-control Model

- Unit of versioning: an Agent execution state, not only a repository state.
- Checkpoint contents: workspace copy, trace interval, stage ID, verification status, redacted decision state, parent checkpoint, branch ID, and continuation mode.
- Branching semantics: rollback stays on the selected branch; fork creates a new branch from the selected checkpoint; neither operation deletes later failed history.
- Failure semantics: the system recommends the last verified checkpoint before a failed validation, command, or orchestration event.
- Comparison semantics: compare checkpoints by common ancestor, file diff, branch, verification, stage status, duration, and usage when available.

## Subtask Checkpoints

- Stage plan: the runtime may return a bounded model-visible plan for the initial task.
- Stage execution: the middleware runs stages sequentially, asking the Agent to complete only the current stage.
- Boundary capture: Agent-requested checkpoint JSON can close the stage; middleware-created checkpoints provide a fallback.
- User inspection: each stage exposes evidence, file changes, decision state, recovery status, and available actions.
- Recovery action: users can rollback, fork, resume, or compare directly from a stage checkpoint.

## Enforcement, Instrumentation, Recovery

- Enforcement: one active Run per Agent, request validation, shared bearer token for remote demos, bounded runtime output and timeout, ignored `.env` and log files.
- Instrumentation: bounded stage plans plus append-only execution events for orchestration, model activity, command/runtime activity when available, validation, checkpoint, recovery, and redaction.
- Recovery point: each stage checkpoint ties restorable files to the evidence and state needed to safely continue autonomous work.

## Boundary Statement

This POC protects the demo control plane and workspace state, not a production
multi-tenant environment. It does not persist private model chain-of-thought and
cannot roll back external side effects performed by commands or remote APIs.
Stage plans are model-visible task decompositions and may be unavailable.

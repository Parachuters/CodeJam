## Context

See `proposal.md` for motivation. The current implementation has causal
checkpoint primitives and an execution-history endpoint, but the browser can
still render low-level events and checkpoints as sibling rows. `AgentService`
currently invokes one runner call per user message, creates pre-run and final
checkpoints automatically, and accepts optional mid-run checkpoints through the
harness file. That records useful evidence, but it does not make the initial
task itself into sequential rollbackable stages.

This change should build on the causal execution ledger rather than replace it.
Stages are a higher-level projection over the same events and checkpoints.

## Goals / Non-Goals

**Goals:**

- Make the control plane responsible for ordered subtask stage progression.
- Ensure each completed stage closes with a recoverable checkpoint, even when
  the Agent does not voluntarily request one.
- Keep trace events as supporting evidence grouped under stage intervals.
- Preserve fallback behavior when a plan cannot be obtained safely.
- Keep rollback, fork, compare, and resume behavior compatible with causal
  checkpoint lineage.

**Non-Goals:**

- Introduce a multi-agent planner or external workflow engine.
- Guarantee that model-generated stage plans are semantically optimal.
- Store private reasoning, hidden chain-of-thought, or unredacted prompts.
- Parallelize stages or merge partially completed branches.
- Force every tiny prompt through a heavyweight planning flow when no safe plan
  is available.

## Decisions

### Add run stages as first-class persisted records

Add a run-scoped stage model alongside execution events and snapshots. A stage
has stable `id`, `agentId`, `runId`, `traceId`, `branchId`, `order`, title,
goal, acceptance intent, status, optional `startedAt`/`completedAt`, optional
checkpoint ID, optional trace bounds, evidence summary, and unavailable fields.

The stage record is not a replacement for snapshots. It names the user-visible
unit of work; the checkpoint stores recoverable workspace state; execution
events store evidence.

Alternative considered: infer stages only from checkpoint labels. Rejected
because labels are inconsistent, optional, and do not let the UI distinguish
planned pending work from work that happened to produce a checkpoint.

### Use middleware-orchestrated sequential runner invocations

For plan-capable runs, split one user request into a stage plan, then execute
each stage with a separate runner invocation on the same Agent workspace and
aligned thread state. Each stage prompt includes the original goal, prior
model-visible checkpoint state, the current stage goal, and the boundary rule:
complete this stage, run relevant validation when practical, and stop at the
checkpoint boundary.

After each stage invocation, the middleware creates a stage checkpoint if the
Agent did not create one. The next stage starts only after the current stage is
completed, failed, cancelled, or explicitly skipped. A failed stage stops
automatic progression and leaves later stages pending.

Alternative considered: keep a single long runner invocation and rely on the
Agent to append checkpoint JSON at natural boundaries. Rejected because that
does not let the control plane guarantee sequential boundaries or prevent the
UI from becoming a passive event feed.

### Obtain a bounded model-visible plan before execution

Before executing stages, request a concise structured plan from the runtime or
Agent context. The accepted plan contains ordered stages with titles, goals,
and checkpoint intent. The plan is redacted and size-limited before
persistence. If the plan is invalid, unsafe, too large, or unavailable, the run
falls back to the existing single-invocation flow and marks stage planning as
unavailable.

The planning pass must not ask for or persist hidden reasoning. It captures
only model-visible task decomposition.

Alternative considered: implement deterministic text heuristics for all plans.
Rejected because useful coding task decomposition depends on the actual prompt,
workspace, and Agent instructions. Heuristics may still be used as a fallback
for trivial labels, but not as authoritative stages.

### Project execution history around stages

Extend the history response so the browser can render a stage-first timeline:

```ts
interface ExecutionStage {
  id: string;
  order: number;
  title: string;
  goal: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled" | "skipped" | "unavailable";
  checkpointId: string | null;
  traceFromSequenceExclusive: number | null;
  traceToSequenceInclusive: number | null;
  evidenceEventIds: string[];
  verificationStatus: VerificationStatus;
}
```

The API can keep existing `entries`, `events`, and `checkpoints` for
compatibility, but the UI should prefer `stages` when present. Runtime events
whose sequence falls inside a stage interval appear under that stage. Pre-run
and final checkpoints remain visible as run boundary nodes, not ordinary
subtasks.

Alternative considered: replace the event/checkpoint projection entirely.
Rejected because existing demos, tests, and API consumers may still need raw
history entries.

### Make the UI stage-first

The primary timeline node should be the stage/checkpoint summary, not every
individual runtime event. A collapsed stage shows order, title, status,
checkpoint verification, changed files, and actions. Expanding it reveals
Evidence, Changes, State, and Recovery details. The total count should describe
stages plus checkpoints rather than raw event entries.

Failure language remains conservative: the UI can say the failure occurred in
or after a stage transition, not that the stage diff definitively caused it
without supporting evidence.

Alternative considered: add a separate "Stages" panel above the existing event
feed. Rejected because it recreates the correlation problem; users should not
need to mentally match stages, events, and snapshots.

### Preserve recovery semantics

Rollback and fork operate on stage checkpoints exactly like other causal
checkpoints. Recovery appends new evidence and checkpoint records without
deleting the original branch. Resume from a historical stage checkpoint uses
the same aligned-thread versus fresh-seeded-thread decision already defined for
causal checkpoint recovery.

Alternative considered: make stage rollback a special operation. Rejected
because it would duplicate branch lineage and continuation rules.

## Risks / Trade-offs

- [More runner invocations increase latency and token usage] -> Keep plans
  concise, cap stage count, and fall back for prompts that do not warrant
  orchestration.
- [A model-generated plan may be poor] -> Treat the plan as model-visible
  guidance, allow unavailable/invalid plans, and keep stage checkpoints
  inspectable rather than authoritative.
- [Thread continuity across stages can drift] -> Store continuation state after
  every stage and seed each stage prompt from the last checkpoint state.
- [Automatic checkpoints may duplicate Agent-requested checkpoints] -> Reuse an
  Agent-created checkpoint for the stage when it closes the same interval;
  otherwise create the middleware checkpoint.
- [UI may hide important evidence by grouping it] -> Keep expandable evidence
  lists and failure emphasis inside each stage.
- [Existing raw-entry API consumers may break if entries disappear] -> Add
  stage fields while preserving existing entries, events, checkpoints, and
  snapshot endpoints.

## Migration Plan

1. Add nullable stage collections and stage references to persisted data with a
   backward-compatible migration. Legacy runs report stage planning unavailable.
2. Add plan capture and validation behind the current run start path, with a
   fallback to the existing single runner invocation.
3. Execute plan-capable runs through the sequential stage loop and checkpoint
   each boundary.
4. Extend execution-history responses with stage projections while preserving
   existing fields.
5. Switch the Playground to prefer stage-first rendering when stages are
   present.
6. Update tests and demo documentation to describe stage checkpoints as the
   primary user-facing recovery units.

Rollback disables stage orchestration and returns to the existing single-run
causal checkpoint projection. Persisted stage records can remain ignored by the
older UI/API paths.

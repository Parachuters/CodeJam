## Context

See `proposal.md` for motivation. The current service persists runs and
snapshots in one JSON database, but there is no implemented trace record. A
snapshot has a nullable `traceSpanId` that is never populated. The runner parses
Codex JSON lines but retains only the thread ID, final Agent messages, aggregate
usage, and errors. Mid-run checkpoint requests carry only a label and reason,
and receive the thread ID that existed before the run.

The POC remains single-node and must redact evidence before persistence and API
serialization. Runtime providers expose different levels of detail, so the
model must tolerate missing evidence without presenting invented certainty.

## Goals / Non-Goals

**Goals:**

- Establish one ordered source of truth for trace evidence and recoverable state.
- Make every checkpoint explainable through the interval that produced it.
- Preserve portable, model-visible continuation state at task boundaries.
- Make recovery itself auditable and branch histories comparable.
- Preserve existing snapshot endpoints and older persisted records.

**Non-Goals:**

- Persist or reconstruct private model chain-of-thought.
- Guarantee semantic root-cause analysis from correlation alone.
- Introduce a distributed tracing backend, LangGraph, or a full event-sourcing platform.
- Replay external side effects performed before a checkpoint.
- Add collaborative merge resolution or partial-hunk rollback.

## Decisions

### Use an append-only execution ledger with checkpoint projections

Add ordered execution events to the existing store. Each event has stable
`id`, `traceId`, `runId`, `agentId`, `sequence`, optional `parentEventId`, type,
status, timestamps, redacted metadata, error, usage, and optional checkpoint
links. Sequence is allocated per run by the service so browser ordering does not
depend on equal timestamps.

Extend the existing snapshot record rather than introduce a second recoverable
object. A causal checkpoint adds:

```ts
interface CausalCheckpointFields {
  traceId: string | null;
  traceFromSequenceExclusive: number | null;
  traceToSequenceInclusive: number | null;
  triggerEventId: string | null;
  verificationStatus: "verified" | "unverified" | "failed";
  decisionState: DecisionState | null;
  continuation: ContinuationState;
}
```

The history API builds a projection from events, checkpoints, runs, and branch
lineage. Workspace files remain in the snapshot store and are not duplicated in
events.

Alternative considered: keep independent traces and join them to snapshots with
one `traceSpanId`. Rejected because a checkpoint normally materializes the
result of several spans and needs an ordered interval, not one arbitrary span.

### Capture safe runtime evidence through a runner event callback

Extend the runner contract with an event sink supplied by `AgentService`.
Providers map available Codex JSON events into a small internal event vocabulary:

- `orchestration`
- `model_activity`
- `command_execution`
- `file_change`
- `validation`
- `checkpoint`
- `recovery`
- `redaction`

The recorder stores lifecycle facts, bounded redacted command/tool summaries,
statuses, timings, errors, and usage. It does not persist raw reasoning items.
Unknown runtime event types are ignored or recorded as bounded generic runtime
metadata only when safe.

The callback also publishes `thread.started` immediately to the active run
context so later checkpoints do not automatically inherit a stale pre-run
thread ID.

Alternative considered: parse logs after the process exits. Rejected because
mid-run checkpoints need the evidence cursor and current public runtime state at
the moment they are created.

### Treat checkpoints as interval boundaries

The pre-run checkpoint establishes sequence zero. A requested or automatic
checkpoint atomically reads the latest committed event sequence, captures the
workspace, and closes the interval after the previous checkpoint. The
checkpoint-created event is linked as the trigger and starts the next interval.
Per-run serialization prevents event/checkpoint races in the single-process
POC.

No-file-change checkpoints are retained when they contain decision or execution
evidence. This is essential for design and validation milestones that do not
modify files.

Alternative considered: generate a snapshot after every event. Rejected because
filesystem copies would be noisy and expensive, while natural task boundaries
provide a clearer recovery history.

### Store a structured decision state, not hidden reasoning

Checkpoint requests accept a bounded structure containing `goal`, `completed`,
`decisions`, `evidence`, `assumptions`, `unresolved`, and `nextAction`. Text and
arrays are size-limited and recursively redacted. Pre-run state derives its goal
from the user prompt. Final state uses explicit state when available and the
redacted public Agent response as a fallback summary. Missing fields are marked
unavailable.

The workspace instructions and checkpoint example will ask the Agent for this
structure at natural task boundaries. The server remains authoritative: it
validates the request and creates mandatory pre-run and final checkpoints even
when the Agent does not cooperate.

Alternative considered: store raw reasoning events from the model stream.
Rejected for privacy, portability, and product-claim reasons.

### Align continuation context with the selected state

A checkpoint records whether its continuation can safely reuse a thread. A
terminal checkpoint may use an aligned thread ID. A historical checkpoint whose
thread later advanced starts a fresh thread seeded with a redacted resume bundle
containing the original goal, checkpoint decision state, branch identity, and
next action. This prevents future transcript context from leaking into a branch
that was rewound to an earlier workspace state.

Rollback and fork keep their current API behavior but append recovery events and
new checkpoints. Later history is never deleted. Fork changes branch identity;
rollback remains on the selected branch and records its origin.

Alternative considered: always resume the stored thread ID. Rejected because a
thread ID identifies a continuing transcript, not an immutable point within it.

### Derive verification and failure localization conservatively

A checkpoint is `verified` only when its closed interval contains a recognized
successful validation event and no later failed validation in that interval. A
failed validation or operation marks the resulting terminal checkpoint
`failed`; all other checkpoints remain `unverified`.

The service can identify the last verified ancestor and the subsequent interval
associated with a failure. UI copy must say the failure occurred in or after
that transition, not that a particular diff definitively caused it.

Alternative considered: ask the model to declare checkpoints verified.
Rejected because verification must be based on recorded evidence, not confidence.

### Expose one execution-history projection

Add a run-scoped history endpoint returning ordered timeline entries,
checkpoint summaries, recovery recommendation, and branch lineage. Add a
checkpoint comparison endpoint returning common ancestor, workspace diff,
verification outcomes, duration, and usage. Existing snapshot listing, diff,
rollback, and fork endpoints remain supported.

The Playground replaces the standalone snapshot list with a dense execution
timeline. Checkpoints are primary nodes; expandable trace events appear between
them. Selecting a node opens one unframed detail region with tabs for Overview,
Changes, Evidence, and State. Failure emphasis and the last verified recovery
action appear in context. Branch comparison is entered from checkpoint actions.

Alternative considered: add a separate trace panel beside snapshots. Rejected
because it preserves the manual correlation problem this change exists to solve.

### Migrate persisted data without synthesizing evidence

Advance the database schema and migrate older data on load. Existing snapshots
receive null trace bounds, `unverified` status, unavailable decision state, and
a continuation derived from their existing thread metadata only when safe.
Existing snapshot events can be projected as legacy recovery/checkpoint events,
but the migration does not invent command or validation evidence.

The store continues to write atomically. A backup of the prior JSON database is
created before the first schema upgrade; a failed migration leaves the original
readable.

### Make documentation and demo part of acceptance

Audit README, architecture, Glass Box guidance, security statements, local POC,
deployment guidance, and hackathon extension material for claims contradicted by
the implemented feature. Keep limitations explicit: single user, single node,
no private chain-of-thought, bounded trace evidence, and no replay of external
side effects.

Create a deterministic demo script with setup/preflight, a known-good
checkpoint, an intentionally failing transition, failure inspection, recovery
fork, corrected rerun, branch comparison, expected UI evidence, fallback data,
and reset steps. Its spoken value proposition is: "Version control for the
whole agent execution, not only its files."

## Risks / Trade-offs

- [Runtime JSON formats vary by Codex version] -> Isolate mappings, tolerate
  unknown events, and test representative fixtures.
- [Command evidence may contain secrets or excessive output] -> Redact before
  persistence, store bounded summaries, and redact again at serialization.
- [Checkpoint capture can race streamed events] -> Serialize per-run event and
  checkpoint commits and close intervals by monotonic sequence.
- [Decision state is model-authored and may be incomplete] -> Validate shape,
  label unavailable fields, and never treat it as authoritative verification.
- [Filesystem rollback cannot undo external side effects] -> State the boundary
  in recovery confirmations, trace metadata, and documentation.
- [Database growth increases with event capture] -> Bound metadata and output,
  cap events per run, and retain checkpoint summaries when detailed events are
  truncated.
- [Fresh-thread recovery loses conversational nuance] -> Seed it with the
  portable context bundle and favor correctness over context from the future.
- [Legacy records have no evidence] -> Preserve functionality and explicitly
  label evidence unavailable.

## Migration Plan

1. Add backward-compatible types, redaction, store migration, and event recorder.
2. Capture runner events and checkpoint intervals behind the existing run flow.
3. Extend checkpoint requests and recovery continuation while retaining old
   request and response fields.
4. Add history and comparison APIs, then switch the Playground to the unified
   projection.
5. Run automated migration, correlation, redaction, recovery, API, and UI tests.
6. Audit documentation and rehearse the deterministic demo from a clean POC
   data directory.

Rollback disables the new projection/UI and returns to existing snapshot APIs.
The pre-upgrade database backup supports data rollback; new event collections
and nullable checkpoint fields can otherwise be ignored by the old application.

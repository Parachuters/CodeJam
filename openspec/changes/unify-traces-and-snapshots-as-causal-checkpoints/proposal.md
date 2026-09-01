## Why

Workspace snapshots and Glass Box traceability currently describe separate
histories: snapshots show which files existed, while run diagnostics explain
execution without giving users a recovery point. Unifying them lets the
middleware answer not only what failed, but which state transition caused it
and where the user can safely rewind, fork, and resume.

## What Changes

- Introduce a causal execution ledger that correlates every run, trace event,
  and recoverable checkpoint through stable identities and parentage.
- Upgrade snapshots into causal checkpoints containing workspace state, the
  trace interval that produced it, redacted model-visible decision state,
  validation evidence, usage, and continuation metadata.
- Capture structured execution events from the runner for orchestration, model
  activity, command/tool activity when available, checkpoint creation,
  validation, failure, rollback, fork, and resume operations.
- Replace separate snapshot and trace presentations with one execution timeline
  that supports explanation, code/evidence inspection, rewind, fork, resume,
  and branch comparison.
- Identify the last verified checkpoint and the transition associated with a
  failure so a user can recover from a known state rather than restart a run.
- Preserve structured, model-visible goals, decisions, evidence, assumptions,
  unresolved issues, and next actions without claiming to persist private model
  chain-of-thought.
- Audit project documentation for outdated statements about missing tracing,
  audit, snapshot, and recovery capabilities.
- Add a repeatable demo script centered on the product value proposition:
  version control for the whole agent execution, not only its files.

## Capabilities

### New Capabilities

- `causal-execution-history`: Defines correlated execution evidence, causal
  checkpoints, decision-state continuity, failure localization, recovery,
  branching, comparison, and the unified execution timeline.

### Modified Capabilities

None. The existing `workspace-version-control` capability is still an
unarchived delta rather than a main spec; this change integrates with that
implementation while defining the new causal behavior as its own capability.

## Impact

- Backend run, snapshot, persistence, service, runner, redaction, and API models
  under `apps/server/src`.
- Frontend types, API client, and Playground timeline under `apps/web/src`.
- Persisted JSON data requires backward-compatible initialization for new
  execution-event and checkpoint fields.
- Runner event parsing must retain safe structured evidence instead of reducing
  the stream to only final messages, errors, and aggregate usage.
- Snapshot APIs may be extended or complemented by execution-history endpoints;
  existing snapshot endpoints remain compatible during the transition.
- Tests must cover correlation, redaction, failure localization, rollback/fork
  lineage, resume state, and browser-facing projections.
- README, architecture, Glass Box guidance, security statements, deployment or
  local POC instructions where affected, plus a dedicated demo script.
- No new orchestration framework or external tracing backend is required for
  the single-node POC.

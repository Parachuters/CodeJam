## Why

The execution timeline currently risks reading as a flat feed of runtime events
and snapshots. The intended product experience is stronger: split the user's
initial Agent task into ordered subtasks, run those subtasks sequentially, and
place recoverable checkpoints at the boundaries so users can inspect, compare,
rollback, or fork at meaningful stages.

## What Changes

- Introduce a subtask execution plan for each Agent run, derived from the
  initial user prompt and represented as ordered stages.
- Treat each stage boundary as the primary checkpoint unit: the system records
  stage goal, status, acceptance evidence, trace interval, resulting
  checkpoint, and next action.
- Change the execution timeline from a flat event list into a stage-first view
  where checkpoint nodes summarize stages and runtime events expand as
  supporting evidence inside each stage.
- Allow rollback, fork, compare, inspect, and resume actions from stage
  checkpoints while preserving the complete event ledger.
- Preserve automatic pre-run and final checkpoints, but distinguish them from
  planned subtask checkpoints in UI copy and API projections.
- Keep runtime evidence bounded and redacted; the system must not claim to
  expose private model reasoning or fabricate a plan when one is unavailable.

## Capabilities

### New Capabilities

- `subtask-checkpoint-orchestration`: Defines planned Agent run stages,
  sequential stage execution, checkpoint boundaries, stage-first timeline
  presentation, and recovery actions from subtask checkpoints.

### Modified Capabilities

None. This proposal introduces a new capability that builds on the unarchived
causal execution history work without changing any archived main capability.

## Impact

- Backend run orchestration, snapshot creation, execution-history projection,
  and API response types under `apps/server/src`.
- Frontend Playground timeline rendering, checkpoint actions, and history types
  under `apps/web/src`.
- Workspace instructions or runner prompts that ask Agents to create natural
  stage checkpoints.
- Tests for plan creation, sequential stage progression, unavailable plans,
  failed stages, rollback/fork lineage, and stage-first rendering.
- Documentation and demo language so the feature is positioned as rollbackable
  task stages, not just event logging.

# Knowledge Base: Glass Box Trace and Audit

This KB is based on the first concrete hackathon problem statement: Track A,
The Glass Box (Trace and Audit).

## Problem Summary

The Starter Kit can create Agents and run Codex tasks, but a failed run is hard
to diagnose without middleware. This repository implements the Glass Box track
as causal execution checkpoints: a stage-first timeline with correlated trace
and audit evidence across the backend and runtime path, tied to recoverable
workspace state.

The judge should be able to answer this question within 30 seconds:

> Which stage failed, what evidence supports that, and where can I recover?

## Selected Track

- Track: Glass Box
- Theme: Trace and audit
- Mission: Make an Agent run understandable
- Middleware boundary: Control plane and Agent Runner execution path
- Primary user: A reviewer watching a three-minute live demo

## Required Outcome

The application must show a visual timeline or tree for a real Agent run. When
a safe model-visible plan is available, the primary nodes are sequential
subtasks with checkpoint boundaries; trace events expand inside those stages.
The trace must identify meaningful steps, their status, timing, errors, and
available model usage. Secrets must be redacted before events are stored or
shown in the browser.

## Minimum Requirements

1. Define stable IDs:
   - `agentId`
   - `runId`
   - `traceId`
   - `eventId`

2. Capture at least three meaningful step types:
   - `orchestration`: backend lifecycle and queue/run/complete transitions
   - `model_call`: Codex or Ark model invocation metadata and usage when
     available
   - `command_execution`: shell command or runtime operation evidence when
     available
   - Optional: `file_change`, `workspace_event`, `redaction`

3. Store useful event and stage fields:
   - stage title and goal
   - stage status
   - checkpoint boundary
   - status
   - start time
   - end time
   - duration
   - error detail
   - token usage when available
   - parent span relationship

4. Show evidence in the browser:
   - stage-first timeline or tree per run
   - subtask and step status
   - duration
   - failing stage and diagnostic context
   - token usage if present

5. Redact secrets:
   - API keys
   - bearer tokens
   - passwords
   - configured secret values
   - values matching common secret patterns

## Non-Goals

- Do not replace the model.
- Do not rebuild the UI or control plane.
- Do not create a generic log page without run correlation.
- Do not store or display raw secrets.
- Do not rely only on static demo screens.

## Current Starter Kit Surface

Relevant backend files:

- `apps/server/src/agent-service.ts`
  - owns Agent CRUD, message creation, run lifecycle, and status transitions
  - calls `runner.run(...)`
  - stores run output, error, and usage

- `apps/server/src/types.ts`
  - defines `AgentRun`, `RunUsage`, `AgentRunner`, and persisted database shape

- `apps/server/src/store.ts`
  - JSON persistence layer

- `apps/server/src/app.ts`
  - Fastify API routes

- `apps/server/src/codex-runner.ts`
  - local Codex CLI runner

- `apps/server/src/container-codex-runner.ts`
  - container-backed Codex runner

Relevant frontend files:

- `apps/web/src/App.tsx`
  - Agent list, Playground, active run state, run polling, settings modal

- `apps/web/src/api.ts`
  - typed API client

- `apps/web/src/types.ts`
  - frontend type mirrors

## Implemented Data Model

The database stores ordered run stages, execution events, and causal checkpoint
metadata.

```ts
export type ExecutionEventStatus =
  | "started"
  | "completed"
  | "failed"
  | "cancelled"
  | "unavailable";

export type ExecutionEventType =
  | "orchestration"
  | "model_activity"
  | "command_execution"
  | "file_change"
  | "validation"
  | "checkpoint"
  | "recovery"
  | "redaction";

export interface ExecutionEvent {
  id: string;
  traceId: string | null;
  runId: string | null;
  agentId: string;
  sequence: number;
  parentEventId: string | null;
  type: ExecutionEventType;
  status: ExecutionEventStatus;
  startedAt: string;
  completedAt: string | null;
  error: string | null;
  usage: RunUsage | null;
  metadata: Record<string, unknown>;
  checkpointId: string | null;
  stageId: string | null;
}
```

`AgentSnapshot` stores `traceId`, sequence interval bounds, trigger event,
verification status, redacted model-visible decision state, branch lineage, and
continuation metadata. Stage checkpoints additionally link back to the planned
subtask they close. Older store files migrate with legacy evidence and stage
plans explicitly marked unavailable.

## Trace Lifecycle

1. User sends a prompt.
2. Backend creates `runId` and `traceId`.
3. Backend records root orchestration span:
   - name: `Agent run`
   - status: `running`
4. When supported, the runner returns a bounded model-visible stage plan.
5. Backend executes each stage sequentially and checkpoints completed
   boundaries.
6. Backend records child orchestration events:
   - `Validate request`
   - `Queue run`
   - `Start stage`
   - `Start runner`
   - `Persist result`
7. Runner records runtime span:
   - local process or container Codex invocation
8. On success:
   - mark spans completed
   - attach usage to model/runtime span when available
9. On failure:
   - mark failing stage and span failed
   - store redacted error context
   - mark root span failed
10. UI fetches stages and spans for the selected run and renders the trace.

## Redaction Rules

Redaction must happen before persistence and before UI response serialization.

Recommended redactor behavior:

- Replace exact configured secret values with `[REDACTED]`.
- Replace bearer tokens with `Bearer [REDACTED]`.
- Replace common key formats:
  - `ARK_API_KEY=...`
  - `OPENAI_API_KEY=...`
  - `AK=...`
  - `SK=...`
  - `password=...`
  - `token=...`
- Preserve enough context to debug the step.

Example:

```text
Before: command failed with ARK_API_KEY=abc123
After:  command failed with ARK_API_KEY=[REDACTED]
```

## Backend API Shape

Read endpoints:

```http
GET /api/runs/:runId/execution-history
GET /api/agents/:agentId/execution-history
```

Response:

```json
{
  "history": {
    "traceId": "trace-id",
    "entries": [],
    "events": [],
    "checkpoints": [],
    "stages": [],
    "stagePlanStatus": "planned",
    "recoveryRecommendation": {}
  }
}
```

Comparison endpoint:

```http
GET /api/snapshots/:leftId/compare/:rightId
```

## UI Behavior

The Playground renders one execution timeline near the active or selected run.
When stages exist, they are the primary rows and raw runtime events appear as
expandable evidence inside the relevant stage. When stages are unavailable,
the UI falls back to the legacy event/checkpoint history without inventing a
plan.

Minimum useful display:

- root run status
- ordered stage list or nested tree
- duration per span
- type badge
- usage badge when present
- failed stage highlighted
- expandable redacted metadata

Avoid a standalone page that is disconnected from the Playground. The trace
should be reachable directly after a run completes or fails.

## Demo Script

Positive case:

1. Create or select an Agent.
2. Run a simple coding task, such as:

```text
Create a small TypeScript function that adds two numbers and add a test for it.
```

3. Open the trace panel.
4. Show completed stages, orchestration, runner/model, and persistence spans.
5. Point out stage duration, checkpoint status, and token usage if available.

Failure case:

1. Run a task that predictably fails, such as:

```text
Run a command that does not exist, then explain the failure.
```

2. Open the trace panel.
3. Show the failed stage and its evidence.
4. Explain the redacted error detail and the last checkpoint available for recovery.

Secret redaction case:

1. Configure a known fake secret in the app config or test fixture.
2. Trigger an error containing the fake secret.
3. Show that stored trace metadata and UI output contain `[REDACTED]`.

## Acceptance Checklist

- [ ] README names Glass Box as the selected track.
- [ ] Every run has a stable `traceId`.
- [ ] Every trace has correlated `agentId`, `runId`, and `eventId`.
- [ ] Planned runs show ordered subtask stages with checkpoint boundaries.
- [ ] At least three meaningful step types are captured.
- [ ] Failed runs identify the failing stage or failing step.
- [ ] Trace UI shows status, duration, error detail, and usage when available.
- [ ] Redaction is tested before persistence.
- [ ] Automated tests cover trace creation and failure recording.
- [ ] No secrets appear in source, logs, traces, screenshots, or browser output.

## Suggested Implementation Order

1. Add trace types and store migration.
2. Add a small trace recorder service.
3. Add bounded stage plan capture and stage persistence.
4. Instrument `AgentService.executeRun` around sequential stages.
5. Instrument the runner boundary around Codex invocation.
6. Add redaction utility and unit tests.
7. Add `GET /api/runs/:runId/execution-history`.
8. Add frontend trace and stage types plus API client method.
9. Render the stage-first trace panel in the Playground.
10. Add success, failure, stage, and redaction tests.
11. Update README with selected track, demo steps, and limitations.

## Risks and Trade-Offs

- Codex CLI may not expose every internal tool call in structured form. If so,
  record the runner invocation as a span and parse only stable output fields.
- Token usage may be unavailable for some failures. Show `Unavailable` rather
  than inventing values.
- Stage plans may be unavailable or imperfect. Show that state explicitly and
  keep causal checkpoints usable.
- Redaction must prefer false positives over leaking secrets.
- A narrow end-to-end trace is better than broad but unreliable observability.

## Definition of Done

The feature is done when a reviewer can run the local POC, trigger one
successful run and one failed run, open the browser trace evidence for each, and
identify the failing stage and recovery checkpoint without reading server logs.

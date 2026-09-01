## 1. Stage Data Model and Migration

- [x] 1.1 Add backend and frontend stage/status types for run plans, stage checkpoints, evidence IDs, and unavailable fields; verify TypeScript accepts planned, failed, and unavailable-stage records.
- [x] 1.2 Extend the JSON store with a `runStages` collection and nullable checkpoint stage references; verify store migration tests load legacy databases with empty stages and no synthesized plans.
- [x] 1.3 Add redaction and size-limit coverage for stage titles, goals, acceptance intent, and evidence summaries; verify nested secret patterns and long values are redacted before persistence and serialization.

## 2. Plan Capture and Validation

- [x] 2.1 Add a bounded model-visible plan request path before stage execution; verify unit tests accept valid ordered plans and reject malformed, oversized, unsafe, or empty plans.
- [x] 2.2 Persist unavailable-plan state when planning fails or is unsupported; verify the run still executes through the existing causal checkpoint flow.
- [x] 2.3 Cap stage count and normalize stage labels/goals/checkpoint intent; verify validation tests cover minimum, maximum, trimming, duplicate titles, and redaction behavior.

## 3. Sequential Stage Orchestration

- [x] 3.1 Refactor run execution so plan-capable runs execute stages one at a time with aligned thread state; verify service tests show later stages do not start before the current stage reaches a terminal status.
- [x] 3.2 Seed each stage invocation with original goal, prior checkpoint decision state, current stage goal, and checkpoint-boundary instruction; verify runner request tests inspect the generated stage prompt without exposing private reasoning.
- [x] 3.3 Create or associate a stage checkpoint after each completed stage; verify tests cover Agent-created checkpoints, middleware-created fallback checkpoints, no-file-change stages, and checkpoint ID linkage.
- [x] 3.4 Stop automatic progression on failed or cancelled stages and preserve pending later stages; verify tests cover failed validation, runner failure, cancellation, and final run status.

## 4. History Projection and Recovery

- [x] 4.1 Extend execution-history responses with ordered stages while preserving existing entries, events, checkpoints, and snapshot fields; verify API tests cover planned runs, unavailable-plan runs, legacy data, and response redaction.
- [x] 4.2 Group runtime events into stage intervals and surface evidence summaries; verify projection tests place command, model, validation, error, usage, and unavailable events under the correct stage.
- [x] 4.3 Include stage checkpoint recovery metadata in rollback, fork, resume, and compare flows; verify recovery tests preserve original later stages and append auditable recovery evidence.
- [x] 4.4 Extend checkpoint comparison with stage status, duration, verification, usage, and common ancestor where available; verify same-branch, cross-branch, and unrelated checkpoint comparisons.

## 5. Stage-First Timeline UI

- [x] 5.1 Update web API/types for stage-aware histories and comparisons; verify the web typecheck passes with planned, failed, branched, and unavailable-stage fixtures.
- [x] 5.2 Replace the flat raw-entry timeline with a stage-first timeline when stages exist; verify browser rendering shows stage count and checkpoint nodes as the primary timeline structure.
- [x] 5.3 Add expandable stage details for Evidence, Changes, State, and Recovery while retaining keyboard-accessible actions; verify Diff, Compare, Rollback, Fork, and Resume controls keep busy/disabled protections.
- [x] 5.4 Add failed-stage emphasis and last-verified checkpoint guidance using conservative causal language; verify failed histories identify the affected transition without claiming proven root cause.
- [x] 5.5 Preserve a compatible legacy/raw-history view when stages are unavailable; verify old snapshot/event histories remain inspectable and do not show fabricated subtasks.

## 6. Integration, Documentation, and Demo

- [x] 6.1 Add an end-to-end service/API test for a planned run with a verified stage checkpoint, later failed stage, recovery fork, corrected stage, and branch comparison; verify correlation, state restoration, evidence grouping, and preserved original history.
- [x] 6.2 Run server tests, workspace typecheck, and production build; verify all commands pass or document environment-only limitations.
- [x] 6.3 Update README, architecture, Glass Box guidance, local POC, and demo docs to position the feature as sequential rollbackable task stages; verify repository search finds no contradictory flat-event-timeline claims.
- [x] 6.4 Update the deterministic demo script to show initial task decomposition, sequential stage checkpoints, failed-stage inspection, rollback/fork, corrected rerun, and stage checkpoint comparison; verify another developer can run it from a clean POC setup.

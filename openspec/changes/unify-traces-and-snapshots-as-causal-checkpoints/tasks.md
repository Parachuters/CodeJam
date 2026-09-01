## 1. Ledger Data and Safety

- [ ] 1.1 Add execution-event, decision-state, continuation, verification, and causal-checkpoint fields to backend and frontend types; verify TypeScript accepts representative complete and unavailable-evidence records.
- [ ] 1.2 Add a backward-compatible database migration and pre-upgrade backup for existing run, snapshot, and snapshot-event data; verify store tests load version-one fixtures without synthesizing evidence and preserve legacy snapshot actions.
- [ ] 1.3 Centralize recursive redaction and evidence size limits for event metadata and decision state; verify unit tests cover configured secrets, bearer tokens, nested values, long output, and safe diagnostic context.
- [ ] 1.4 Implement the per-run execution ledger recorder with stable IDs, monotonic sequence allocation, parent links, lifecycle completion, and event caps; verify recorder tests cover ordered concurrent writes, failures, and truncation summaries.

## 2. Runtime and Run Correlation

- [ ] 2.1 Map supported Codex JSON stream records into the safe internal event vocabulary without persisting raw reasoning content; verify parser fixture tests cover thread, model, command/tool, file, usage, error, and unknown events.
- [ ] 2.2 Add the runner event callback and immediate public thread-state update to local and container runtime providers; verify both runner test suites emit equivalent correlated events and retain existing result behavior.
- [ ] 2.3 Record run orchestration events from queue through terminal persistence with one trace identity and parent structure; verify service tests cover completed, failed, cancelled, timed-out, and unavailable-runtime-evidence paths.

## 3. Causal Checkpoints and Recovery

- [ ] 3.1 Extend snapshot creation to close serialized trace intervals and store trigger event, verification status, and branch lineage; verify tests cover pre-run, requested, final, no-file-change, rollback, and fork checkpoints.
- [ ] 3.2 Extend checkpoint request validation and generated workspace instructions for bounded structured decision state; verify tests preserve supplied goal/decisions/evidence/next action, mark missing automatic fields unavailable, and reject or redact unsafe input.
- [ ] 3.3 Derive checkpoint evidence summaries, verified status, last verified ancestor, and conservative failure-transition recommendations; verify tests distinguish successful validation, later failure, unverified work, and unsupported evidence.
- [ ] 3.4 Implement aligned continuation selection for rollback, fork, and resume, using a fresh seeded thread when the original thread advanced; verify recovery tests prevent future-context leakage while keeping terminal aligned-thread continuation working.
- [ ] 3.5 Append recovery events and checkpoints without deleting later history and preserve common-ancestor lineage across branches; verify rollback and fork tests inspect both original and recovered histories.

## 4. History and Comparison APIs

- [ ] 4.1 Add a run-scoped execution-history projection and endpoint containing ordered entries, checkpoints, evidence availability, lineage, and recovery recommendation; verify API tests cover success, failure, legacy data, missing runs, and response redaction.
- [ ] 4.2 Add checkpoint comparison behavior and endpoint for common ancestor, workspace differences, verification, duration, and usage; verify API tests cover same-branch, cross-branch, unrelated, and missing-checkpoint cases.
- [ ] 4.3 Keep existing snapshot list, diff, rollback, and fork endpoints compatible while exposing causal fields safely; verify the existing API and service snapshot regression tests continue to pass.

## 5. Unified Execution Timeline

- [ ] 5.1 Add frontend history and comparison types plus API client methods; verify the web typecheck passes against all backend response variants including unavailable evidence.
- [ ] 5.2 Replace the standalone snapshot list with a unified timeline whose checkpoint nodes contain expandable trace intervals; verify a browser run shows ordered events and checkpoints without a separate trace panel.
- [ ] 5.3 Add the checkpoint detail region with Overview, Changes, Evidence, and State tabs plus inspect, rewind, fork, resume, and compare actions; verify each state is keyboard accessible and actions retain busy/disabled protections.
- [ ] 5.4 Add failed-transition emphasis, last-verified recovery guidance, branch lineage, and checkpoint comparison results using conservative causal language; verify successful, failed, legacy, no-file-change, and branched histories render correctly.
- [ ] 5.5 Verify the timeline at desktop and mobile viewports with browser screenshots, checking that controls and long labels do not overlap and that the failure-to-recovery workflow remains usable.

## 6. Integration, Documentation, and Demo

- [ ] 6.1 Add an end-to-end service/API test that creates a verified checkpoint, records a later failure, forks from the recovery point, and compares the branches; verify the test asserts correlation, state restoration, evidence, and preserved original history.
- [ ] 6.2 Audit README, architecture, Glass Box KB, security, local POC, deployment, extension guide, and related hackathon documents for outdated tracing, audit, snapshot, and recovery claims; update affected files and verify repository search finds no contradictory feature statements.
- [ ] 6.3 Document the product value proposition and boundaries consistently: "Version control for the whole agent execution, not only its files," with no claims of private chain-of-thought recovery or external side-effect rollback; verify the README and demo documentation use the same positioning.
- [ ] 6.4 Create `docs/DEMO_CAUSAL_CHECKPOINTS.md` with timed narration, preflight, deterministic task prompt/fixture, known-good checkpoint, intentional failing transition, evidence inspection, recovery fork, corrected rerun, branch comparison, expected UI results, fallback path, reset steps, and judge-facing proof points; verify another developer can execute it from a clean documented POC setup.
- [ ] 6.5 Run the complete typecheck, server tests, production build, and focused browser walkthrough; verify all commands pass and record any environment-only limitations in the demo document.

# Three-minute demo: subtask checkpoint timeline

Value proposition: version control for the whole agent execution, not only its files.

## Preflight

```bash
npm install
npm run check
ARK_API_KEY=your-ark-api-key ARK_MODEL=ep-your-endpoint-id npm run poc
```

Open <http://localhost:3000>. Use a disposable key and demo workspace only.

## Deterministic Demo Prompt

Create an Agent named `Checkpoint Demo` and use this task:

```text
Create a tiny TypeScript function and test in stages. First scaffold the files, then implement the function, then add a passing test and checkpoint it as "tests green", then intentionally change the test so it fails and run the test again.
```

If the live model does not follow the failure instruction, use the fallback:

```text
Run a command that fails predictably, then request a checkpoint before fixing it.
```

## Timed Script

0:00-0:20 - Problem and hook

"This demo shows a subtask checkpoint timeline: version control for the whole agent execution, not only its files. Plain snapshots tell us what changed. Our middleware splits the initial task into sequential stages, records the evidence inside each stage, and makes stage boundaries recoverable."

0:20-0:45 - Start from the Playground

"I have a single Agent workspace. When I send this prompt, the control plane creates a Run, assigns a stable trace ID, captures a pre-run checkpoint, and asks for a bounded model-visible stage plan before execution."

Send the deterministic prompt. Point to the timeline as it shows ordered stages
rather than a raw feed of every runtime event.

0:45-1:20 - Known-good stage checkpoint

"The Agent has reached the `tests green` stage. The middleware did not trust a UI-only marker. It copied the workspace, closed the stage's trace interval, stored redacted decision state, and marked this checkpoint verified because validation evidence passed inside the stage."

Open the stage details. Show Evidence, Changes, State, and `verified`.

1:20-1:55 - Failing stage transition

"Now the next stage fails. The timeline emphasizes the failed stage and keeps later planned stages pending. The UI says the failure occurred in or after this stage transition; it does not overclaim semantic root cause."

Open the failed stage evidence. Show the error context and recovery recommendation.

1:55-2:25 - Recovery and fork

"I can recover from the `tests green` stage checkpoint. Rollback restores files on the branch and appends recovery evidence. Fork creates a new branch from the same checkpoint without deleting the failed path."

Click fork or rollback on `tests green`. Explain that later history remains inspectable.

2:25-2:50 - Corrected rerun and compare

"On the recovered branch, I ask the Agent to fix the failure and run the test. Then I compare stage checkpoints: the middleware shows workspace differences, stage status, verification status, common ancestor, and usage where available."

Run a correction prompt, then compare the new checkpoint with the failed/forked path.

2:50-3:00 - Boundary close

"The boundary is explicit: this is single-user, single-node middleware. It redacts bounded evidence and restores files, but it does not persist private chain-of-thought or undo external side effects. The important thing is that the recovery point is tied to the evidence that created it."

## Expected Proof Points

- Timeline shows ordered stages as primary nodes, not a flat raw-event feed.
- Every run has a `traceId`; stage checkpoints have sequence intervals.
- `tests green` is `verified` only after successful validation evidence.
- The later failure points back to the last verified stage checkpoint.
- Rollback or fork appends new recovery evidence instead of deleting history.
- Comparison identifies a common ancestor, stage status, and file diff.
- Browser output and persisted metadata show `[REDACTED]` for recognized secrets.

## Reset

Stop the local server with `Ctrl+C`. To start from a fresh local POC, set a new
`LOCAL_POC_DATA_ROOT` for the next run or remove only the disposable demo data
directory you created for this rehearsal.

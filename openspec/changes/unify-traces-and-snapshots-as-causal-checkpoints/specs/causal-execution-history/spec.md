## Purpose

Provide an inspectable and recoverable history that binds agent workspace state
to the execution evidence and model-visible decisions that produced it.

## ADDED Requirements

### Requirement: Correlated causal execution ledger
The system SHALL record each Agent run as an ordered causal execution ledger
whose entries use stable run, trace, event, Agent, checkpoint, and parent
identifiers where applicable.

#### Scenario: Run execution is recorded
- **WHEN** an Agent run starts, progresses, and reaches a terminal status
- **THEN** the system SHALL record ordered orchestration and runtime evidence for the run
- **AND** every entry SHALL be correlated to the same Agent, run, and trace
- **AND** parent-child relationships SHALL be preserved where the source exposes them

#### Scenario: Runtime evidence is unavailable
- **WHEN** the runtime does not expose a requested event type or field
- **THEN** the system SHALL preserve the available evidence without fabricating missing detail
- **AND** the execution history SHALL distinguish unavailable evidence from an empty successful result

### Requirement: Causal checkpoints
The system SHALL represent every recoverable workspace snapshot as a causal
checkpoint that binds materialized workspace state to the trace interval that
produced it.

#### Scenario: Checkpoint closes a trace interval
- **WHEN** the system creates a pre-run, requested, final, rollback, or fork checkpoint
- **THEN** the checkpoint SHALL identify its parent checkpoint and branch
- **AND** it SHALL identify the ordered trace interval since its parent when a run is associated
- **AND** it SHALL retain its workspace diff, creation reason, and verification status

#### Scenario: Checkpoint has no file changes
- **WHEN** a checkpoint closes an interval with execution evidence but no file changes
- **THEN** the system SHALL retain the checkpoint and its evidence
- **AND** the system SHALL present it as a state transition with no file changes rather than discard it

### Requirement: Model-visible decision state
The system SHALL preserve a redacted structured continuation bundle at causal
checkpoints without storing or claiming to recover private model
chain-of-thought.

#### Scenario: Agent supplies checkpoint state
- **WHEN** an Agent requests a checkpoint with model-visible state
- **THEN** the checkpoint SHALL preserve the current goal, completed work, decisions and supporting evidence, assumptions, unresolved issues, and next action that were supplied
- **AND** the system SHALL associate that state with the checkpoint rather than an unrelated later run state

#### Scenario: Structured state is incomplete
- **WHEN** a required automatic checkpoint cannot obtain one or more decision-state fields
- **THEN** the system SHALL still create the recoverable checkpoint
- **AND** it SHALL mark unavailable fields explicitly rather than infer private reasoning or fabricate content

#### Scenario: Decision state contains a secret
- **WHEN** model-visible state or runtime evidence contains configured credentials or recognized secret patterns
- **THEN** the system SHALL redact the secret before persistence and browser serialization
- **AND** the redacted record SHALL retain enough non-secret context to identify the affected operation

### Requirement: Execution evidence at checkpoints
The system SHALL summarize the commands, tool activity, validation outcomes,
errors, timing, and available model usage associated with each checkpoint
transition.

#### Scenario: Validation succeeds before a checkpoint
- **WHEN** trace evidence records successful tests or validation in a checkpoint interval
- **THEN** the checkpoint SHALL be eligible for a verified status
- **AND** the evidence view SHALL identify the validating operation and result

#### Scenario: Validation fails after a verified checkpoint
- **WHEN** a run records a failed validation or runtime operation after a verified checkpoint
- **THEN** the system SHALL identify that checkpoint as the last known verified recovery point
- **AND** it SHALL identify the subsequent transition interval associated with the failure
- **AND** it SHALL NOT present the association as a proven root cause without supporting evidence

### Requirement: Recoverable and auditable branching
The system SHALL support rewind, fork, and resume operations from causal
checkpoints while preserving the original history and recording each recovery
operation as new trace evidence.

#### Scenario: User rewinds to a checkpoint
- **WHEN** a user rolls an idle Agent back to a causal checkpoint
- **THEN** the system SHALL restore the checkpoint workspace state
- **AND** it SHALL restore an aligned continuation context
- **AND** it SHALL append a recovery event and checkpoint without deleting later history

#### Scenario: Historical thread has advanced
- **WHEN** the original model thread contains activity later than the selected checkpoint
- **THEN** the system SHALL start an aligned continuation from the checkpoint's model-visible context instead of exposing later thread state to the recovered branch

#### Scenario: User forks a checkpoint
- **WHEN** a user forks from a causal checkpoint
- **THEN** the new branch SHALL reference the selected checkpoint as its origin
- **AND** the original and new branch histories SHALL remain independently inspectable

### Requirement: Unified execution timeline
The browser SHALL present trace evidence and causal checkpoints in one execution
timeline rather than requiring users to correlate separate trace and snapshot
views.

#### Scenario: User inspects a checkpoint transition
- **WHEN** a user selects a checkpoint in the execution timeline
- **THEN** the browser SHALL show why the state was created, what files changed, the model-visible decision state, commands and validation evidence, errors, timing, and available usage
- **AND** the browser SHALL show applicable inspect, rewind, fork, resume, and compare actions

#### Scenario: User inspects a failed run
- **WHEN** a selected run failed after at least one checkpoint
- **THEN** the browser SHALL emphasize the failing event and associated transition
- **AND** it SHALL offer the last verified checkpoint as a recovery point when one exists

#### Scenario: User compares branches
- **WHEN** a user compares checkpoints on different branches
- **THEN** the browser SHALL show their workspace differences, validation outcomes, status, duration, and available usage
- **AND** the comparison SHALL identify their common checkpoint ancestor when one exists

### Requirement: Backward-compatible execution history
The system SHALL continue to load existing Agents, runs, messages, snapshots,
and snapshot events created before causal execution history was introduced.

#### Scenario: Existing persisted data is loaded
- **WHEN** the system opens a supported older database without causal trace records or decision-state fields
- **THEN** it SHALL initialize the missing collections and fields safely
- **AND** existing snapshot listing, diff, rollback, and fork operations SHALL remain available
- **AND** unavailable historical evidence SHALL be represented as unavailable rather than synthesized

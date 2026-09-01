# subtask-checkpoint-orchestration Specification

## Purpose

Provide a stage-first execution experience where an Agent run is decomposed
into sequential subtasks, each ending in an inspectable and recoverable
checkpoint.

## Requirements

### Requirement: Planned subtask decomposition
The system SHALL represent an Agent run as an ordered set of subtasks derived
from the user's initial task whenever a plan can be safely obtained.

#### Scenario: Run begins with a subtask plan
- **WHEN** a user starts an Agent run and the Agent or runtime provides a
  model-visible task plan
- **THEN** the execution history SHALL include ordered subtasks with stable
  identifiers, titles, goals, status, and planned checkpoint intent
- **AND** the subtasks SHALL be associated with the run, Agent, trace, and
  branch being executed

#### Scenario: Plan is unavailable
- **WHEN** the system cannot obtain a safe model-visible subtask plan for a run
- **THEN** the run SHALL still execute and preserve causal checkpoint behavior
- **AND** the execution history SHALL mark the subtask plan as unavailable
  rather than fabricating stages

### Requirement: Sequential stage execution
The system SHALL execute planned subtasks as sequential stages whose boundaries
can be inspected independently.

#### Scenario: Stage starts and completes
- **WHEN** a planned subtask starts, records evidence, and reaches its boundary
- **THEN** the system SHALL record the stage status and the trace interval
  associated with that stage
- **AND** the next planned stage SHALL NOT be presented as completed before the
  current stage reaches a terminal status

#### Scenario: Stage fails
- **WHEN** runtime or validation evidence indicates that a stage failed
- **THEN** the system SHALL mark that stage as failed
- **AND** later planned stages SHALL remain pending, skipped, or unavailable
  unless they actually executed

### Requirement: Stage checkpoint boundaries
The system SHALL create or associate a recoverable checkpoint with each
completed planned stage boundary.

#### Scenario: Stage creates a checkpoint
- **WHEN** a planned stage reaches its checkpoint boundary
- **THEN** the resulting checkpoint SHALL reference the stage it closes
- **AND** the stage SHALL reference the checkpoint, workspace diff, verification
  status, decision state, and evidence summary for that boundary

#### Scenario: Stage has no file changes
- **WHEN** a planned stage records execution evidence but produces no workspace
  file changes
- **THEN** the system SHALL retain the stage checkpoint
- **AND** the timeline SHALL present it as a completed stage with no file
  changes rather than discard it

### Requirement: Stage-first execution timeline
The browser SHALL present planned subtasks and their checkpoints as the primary
timeline structure, with runtime events shown as expandable evidence inside the
relevant stage.

#### Scenario: User views a run timeline
- **WHEN** a run has planned stages and execution evidence
- **THEN** the browser SHALL show the ordered stages as the main timeline nodes
- **AND** each stage node SHALL show status, checkpoint status, changed file
  count, verification state, and available recovery actions
- **AND** raw runtime events SHALL be grouped under the stage whose trace
  interval contains them

#### Scenario: User expands stage evidence
- **WHEN** a user expands a stage in the execution timeline
- **THEN** the browser SHALL show the commands, model activity, validation
  evidence, errors, timing, usage, and unavailable evidence markers associated
  with that stage

### Requirement: Recovery from subtask checkpoints
The system SHALL allow users to inspect, compare, rollback, fork, and resume
from checkpoints that close planned stages without deleting later history.

#### Scenario: User rolls back to a stage checkpoint
- **WHEN** a user rolls an idle Agent back to a planned stage checkpoint
- **THEN** the system SHALL restore the workspace and continuation context for
  that checkpoint
- **AND** the execution history SHALL preserve the original later stages and
  append auditable recovery evidence

#### Scenario: User compares stage checkpoints
- **WHEN** a user compares two stage checkpoints
- **THEN** the browser SHALL show their common checkpoint ancestor when one
  exists
- **AND** it SHALL show workspace differences, stage status, verification
  status, duration, and available usage for both sides

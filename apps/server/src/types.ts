export type AgentStatus = "ready" | "busy" | "stopped" | "error";
export type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type MessageRole = "user" | "assistant";

export interface Agent {
  id: string;
  name: string;
  description: string;
  instructions: string;
  status: AgentStatus;
  workspacePath: string;
  codexThreadId: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Message {
  id: string;
  agentId: string;
  runId: string;
  role: MessageRole;
  content: string;
  createdAt: string;
}

export interface RunUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
}

export type StagePlanStatus = "pending" | "planned" | "unavailable";
export type ExecutionStageStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped"
  | "unavailable";

export interface AgentRun {
  id: string;
  agentId: string;
  traceId: string;
  status: RunStatus;
  stagePlanStatus: StagePlanStatus;
  prompt: string;
  output: string | null;
  error: string | null;
  usage: RunUsage | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export type SnapshotKind = "pre_run" | "checkpoint" | "final" | "rollback" | "fork";
export type VerificationStatus = "verified" | "unverified" | "failed";
export type ExecutionEventType =
  | "orchestration"
  | "model_activity"
  | "command_execution"
  | "file_change"
  | "validation"
  | "checkpoint"
  | "recovery"
  | "redaction";
export type ExecutionEventStatus =
  | "started"
  | "completed"
  | "failed"
  | "cancelled"
  | "unavailable";

export interface SnapshotDiffSummary {
  changedFiles: number;
  additions: number;
  deletions: number;
  noFileChanges: boolean;
}

export interface SnapshotDiffFile {
  path: string;
  status: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
}

export interface SnapshotDiff {
  fromSnapshotId: string | null;
  toSnapshotId: string;
  files: SnapshotDiffFile[];
  summary: SnapshotDiffSummary;
}

export interface DecisionState {
  goal: string | null;
  completed: string[];
  decisions: string[];
  evidence: string[];
  assumptions: string[];
  unresolved: string[];
  nextAction: string | null;
  unavailable: string[];
}

export interface ContinuationState {
  mode: "aligned_thread" | "fresh_seeded_thread" | "unavailable";
  threadId: string | null;
  resumePrompt: string | null;
  reason: string;
}

export interface AgentSnapshot {
  id: string;
  agentId: string;
  runId: string | null;
  parentSnapshotId: string | null;
  branchId: string;
  kind: SnapshotKind;
  label: string;
  reason: string | null;
  workspaceRef: string;
  codexThreadId: string | null;
  prompt: string | null;
  modelVisibleSummary: string | null;
  traceSpanId: string | null;
  traceId: string | null;
  traceFromSequenceExclusive: number | null;
  traceToSequenceInclusive: number | null;
  triggerEventId: string | null;
  stageId: string | null;
  verificationStatus: VerificationStatus;
  decisionState: DecisionState | null;
  continuation: ContinuationState;
  diffSummary: SnapshotDiffSummary;
  createdAt: string;
}

export interface SnapshotEvent {
  id: string;
  agentId: string;
  runId: string | null;
  snapshotId: string | null;
  type: "checkpoint_created" | "checkpoint_rejected" | "rollback" | "fork";
  message: string;
  createdAt: string;
}

export interface ExecutionEvent {
  id: string;
  agentId: string;
  runId: string | null;
  traceId: string | null;
  sequence: number;
  parentEventId: string | null;
  type: ExecutionEventType;
  status: ExecutionEventStatus;
  startedAt: string;
  completedAt: string | null;
  metadata: Record<string, unknown>;
  error: string | null;
  usage: RunUsage | null;
  checkpointId: string | null;
  stageId: string | null;
}

export interface RunnerRuntimeEvent {
  type: ExecutionEventType;
  status?: ExecutionEventStatus | undefined;
  parentEventId?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
  error?: string | null | undefined;
  usage?: RunUsage | null | undefined;
  stageId?: string | null | undefined;
}

export interface RunPlanStageInput {
  title: string;
  goal: string;
  checkpointIntent: string;
}

export interface RunnerPlanRequest {
  agentId: string;
  workspacePath: string;
  prompt: string;
  instructions: string;
  maxStages: number;
}

export interface RunnerPlanResult {
  stages: RunPlanStageInput[];
}

export interface ExecutionStage {
  id: string;
  agentId: string;
  runId: string;
  traceId: string;
  branchId: string;
  order: number;
  title: string;
  goal: string;
  checkpointIntent: string;
  status: ExecutionStageStatus;
  startedAt: string | null;
  completedAt: string | null;
  checkpointId: string | null;
  traceFromSequenceExclusive: number | null;
  traceToSequenceInclusive: number | null;
  evidenceEventIds: string[];
  evidenceSummary: string[];
  verificationStatus: VerificationStatus;
  unavailable: string[];
  createdAt: string;
}

export interface RecoveryRecommendation {
  lastVerifiedCheckpointId: string | null;
  failingEventId: string | null;
  failingSnapshotId: string | null;
  message: string | null;
}

export interface ExecutionTimelineEntry {
  id: string;
  kind: "event" | "checkpoint";
  sequence: number;
  createdAt: string;
  event: ExecutionEvent | null;
  checkpoint: AgentSnapshot | null;
}

export interface ExecutionHistory {
  agentId: string;
  runId: string | null;
  traceId: string | null;
  entries: ExecutionTimelineEntry[];
  events: ExecutionEvent[];
  checkpoints: AgentSnapshot[];
  stages: ExecutionStage[];
  stagePlanStatus: StagePlanStatus;
  recoveryRecommendation: RecoveryRecommendation;
}

export interface SnapshotComparison {
  leftSnapshotId: string;
  rightSnapshotId: string;
  commonAncestorSnapshotId: string | null;
  diff: SnapshotDiff;
  leftVerificationStatus: VerificationStatus;
  rightVerificationStatus: VerificationStatus;
  leftBranchId: string;
  rightBranchId: string;
  usage: {
    left: RunUsage | null;
    right: RunUsage | null;
  };
  stageComparison: {
    leftStageId: string | null;
    rightStageId: string | null;
    leftStageStatus: ExecutionStageStatus | null;
    rightStageStatus: ExecutionStageStatus | null;
    leftDurationMs: number | null;
    rightDurationMs: number | null;
  };
}

export interface Database {
  version: 3;
  agents: Agent[];
  messages: Message[];
  runs: AgentRun[];
  snapshots: AgentSnapshot[];
  snapshotEvents: SnapshotEvent[];
  executionEvents: ExecutionEvent[];
  runStages: ExecutionStage[];
}

export interface CreateAgentInput {
  name: string;
  description?: string | undefined;
  instructions?: string | undefined;
}

export interface UpdateAgentInput {
  name?: string | undefined;
  description?: string | undefined;
  instructions?: string | undefined;
}

export interface RunnerResult {
  output: string;
  threadId: string | null;
  usage: RunUsage | null;
}

export interface RunnerRequest {
  agentId: string;
  workspacePath: string;
  prompt: string;
  threadId: string | null;
  checkpointFilePath?: string | undefined;
  onEvent?: ((event: RunnerRuntimeEvent) => Promise<void>) | undefined;
  onThreadId?: ((threadId: string) => Promise<void>) | undefined;
}

export interface AgentRunner {
  plan?(request: RunnerPlanRequest): Promise<RunnerPlanResult>;
  run(request: RunnerRequest): Promise<RunnerResult>;
  cancel(agentId: string): Promise<boolean>;
  isAvailable(): Promise<boolean>;
}

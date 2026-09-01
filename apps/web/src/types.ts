export type AgentStatus = "ready" | "busy" | "stopped" | "error";
export type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type StagePlanStatus = "pending" | "planned" | "unavailable";
export type ExecutionStageStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped"
  | "unavailable";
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
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export interface AgentRun {
  id: string;
  agentId: string;
  traceId: string;
  status: RunStatus;
  stagePlanStatus: StagePlanStatus;
  prompt: string;
  output: string | null;
  error: string | null;
  usage: {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
  } | null;
  createdAt: string;
}

export interface SnapshotDiffSummary {
  changedFiles: number;
  additions: number;
  deletions: number;
  noFileChanges: boolean;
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

export interface SystemInfo {
  arkConfigured: boolean;
  arkBaseUrl: string;
  arkModel: string | null;
  codexAvailable: boolean;
  codexSandboxMode: string;
  runtimeProvider: "local-process" | "container";
  containerEngine: string | null;
  runtime: string;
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
  usage: AgentRun["usage"];
  checkpointId: string | null;
  stageId: string | null;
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
  recoveryRecommendation: {
    lastVerifiedCheckpointId: string | null;
    failingEventId: string | null;
    failingSnapshotId: string | null;
    message: string | null;
  };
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
    left: AgentRun["usage"];
    right: AgentRun["usage"];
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

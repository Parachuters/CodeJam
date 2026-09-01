import { createHash, randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { HttpError } from "./errors.js";
import { redactString, redactValue } from "./redaction.js";
import { JsonStore } from "./store.js";
import type {
  Agent,
  AgentSnapshot,
  ContinuationState,
  DecisionState,
  ExecutionStage,
  ExecutionStageStatus,
  ExecutionEvent,
  ExecutionEventStatus,
  ExecutionEventType,
  RunPlanStageInput,
  RunUsage,
  SnapshotDiff,
  SnapshotDiffFile,
  SnapshotDiffSummary,
  SnapshotComparison,
  SnapshotEvent,
  SnapshotKind,
} from "./types.js";

const now = () => new Date().toISOString();
const maxCheckpointLabelLength = 100;
const maxCheckpointReasonLength = 500;
const maxCheckpointsPerRun = 12;
const maxStagesPerRun = 8;

interface FileRecord {
  hash: string;
  content: string;
}

interface SnapshotInput {
  agentId: string;
  runId: string | null;
  workspacePath: string;
  kind: SnapshotKind;
  label: string;
  reason?: string | null;
  codexThreadId: string | null;
  prompt: string | null;
  modelVisibleSummary?: string | null;
  traceSpanId?: string | null;
  traceId?: string | null;
  decisionState?: DecisionState | null;
  usage?: RunUsage | null;
  parentSnapshotId?: string | null;
  branchId?: string | null;
  continuation?: ContinuationState | null;
  stageId?: string | null;
}

interface CheckpointWatcherInput {
  agentId: string;
  runId: string;
  workspacePath: string;
  checkpointFilePath: string;
  getCodexThreadId: () => string | null;
  prompt: string;
  getStageId?: (() => string | null) | undefined;
}

interface ExecutionEventInput {
  agentId: string;
  runId: string | null;
  traceId: string | null;
  type: ExecutionEventType;
  status?: ExecutionEventStatus | undefined;
  parentEventId?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
  error?: string | null | undefined;
  usage?: RunUsage | null | undefined;
  checkpointId?: string | null | undefined;
  stageId?: string | null | undefined;
}

export class SnapshotManager {
  constructor(
    private readonly snapshotRoot: string,
    private readonly store: JsonStore,
    private readonly secrets: string[] = [],
  ) {}

  async initialize(): Promise<void> {
    await mkdir(this.snapshotRoot, { recursive: true });
  }

  async prepareCheckpointChannel(workspacePath: string): Promise<string> {
    const harnessDirectory = path.join(workspacePath, ".harness");
    await mkdir(harnessDirectory, { recursive: true });
    const checkpointFilePath = path.join(harnessDirectory, "checkpoints.jsonl");
    await writeFile(checkpointFilePath, "", { encoding: "utf8", mode: 0o600 });
    return checkpointFilePath;
  }

  listAgentSnapshots(agentId: string): AgentSnapshot[] {
    return this.store
      .snapshot()
      .snapshots.filter((snapshot) => snapshot.agentId === agentId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  getSnapshot(snapshotId: string): AgentSnapshot {
    const snapshot = this.store
      .snapshot()
      .snapshots.find((item) => item.id === snapshotId);
    if (!snapshot) throw new HttpError(404, "Snapshot not found");
    return snapshot;
  }

  async recordExecutionEvent(input: ExecutionEventInput): Promise<ExecutionEvent> {
    const timestamp = now();
    const event: Omit<ExecutionEvent, "sequence"> = {
      id: randomUUID(),
      agentId: input.agentId,
      runId: input.runId,
      traceId: input.traceId,
      parentEventId: input.parentEventId ?? null,
      type: input.type,
      status: input.status ?? "completed",
      startedAt: timestamp,
      completedAt: input.status === "started" ? null : timestamp,
      metadata: this.redactRecord(input.metadata ?? {}),
      error: input.error ? this.redact(input.error) : null,
      usage: input.usage ?? null,
      checkpointId: input.checkpointId ?? null,
      stageId: input.stageId ?? null,
    };
    return this.store.mutate((database) => {
      const sequence = nextSequence(
        database.executionEvents,
        input.agentId,
        input.runId,
      );
      const stored = { ...event, sequence };
      database.executionEvents.push(stored);
      return structuredClone(stored);
    });
  }

  async beginRun(input: {
    agent: Agent;
    runId: string;
    prompt: string;
  }): Promise<AgentSnapshot> {
    return this.createSnapshot({
      agentId: input.agent.id,
      runId: input.runId,
      workspacePath: input.agent.workspacePath,
      kind: "pre_run",
      label: "Run start",
      reason: "Snapshot before the Agent run started.",
      codexThreadId: input.agent.codexThreadId,
      prompt: input.prompt,
      traceId: "trace-" + input.runId,
      decisionState: {
        goal: input.prompt,
        completed: [],
        decisions: [],
        evidence: [],
        assumptions: [],
        unresolved: [],
        nextAction: "Run the requested task.",
        unavailable: ["completed", "decisions", "evidence", "assumptions", "unresolved"],
      },
    });
  }

  async createCheckpoint(input: {
    agentId: string;
    runId: string;
    workspacePath: string;
    label: string;
    reason?: string | null;
    codexThreadId: string | null;
    prompt: string;
    traceId?: string | null | undefined;
    decisionState?: DecisionState | null | undefined;
    stageId?: string | null | undefined;
  }): Promise<AgentSnapshot> {
    const validation = this.validateCheckpoint(input.label, input.reason ?? null);
    if (!validation.valid) {
      await this.recordEvent({
        agentId: input.agentId,
        runId: input.runId,
        snapshotId: null,
        type: "checkpoint_rejected",
        message: validation.message,
      });
      throw new HttpError(400, validation.message);
    }

    const existingForRun = this.store
      .snapshot()
      .snapshots.filter(
        (snapshot) =>
          snapshot.runId === input.runId && snapshot.kind === "checkpoint",
      );
    if (existingForRun.length >= maxCheckpointsPerRun) {
      const message = "Checkpoint limit reached for this run";
      await this.recordEvent({
        agentId: input.agentId,
        runId: input.runId,
        snapshotId: null,
        type: "checkpoint_rejected",
        message,
      });
      throw new HttpError(429, message);
    }

    const snapshot = await this.createSnapshot({
      ...input,
      kind: "checkpoint",
      label: this.redact(input.label.trim()),
      reason: input.reason ? this.redact(input.reason.trim()) : null,
      traceId: input.traceId ?? "trace-" + input.runId,
      decisionState: input.decisionState ?? null,
      stageId: input.stageId ?? null,
    });
    await this.recordEvent({
      agentId: input.agentId,
      runId: input.runId,
      snapshotId: snapshot.id,
      type: "checkpoint_created",
      message: "Checkpoint created: " + snapshot.label,
    });
    return snapshot;
  }

  async createRunStages(input: {
    agentId: string;
    runId: string;
    traceId: string;
    branchId: string;
    stages: RunPlanStageInput[];
  }): Promise<ExecutionStage[]> {
    if (!Array.isArray(input.stages) || input.stages.length > maxStagesPerRun) {
      throw new HttpError(400, "Stage plan must contain between 1 and " + maxStagesPerRun + " stages");
    }
    const normalized = normalizePlanStages(input.stages, this.secrets);
    if (normalized.length === 0) {
      throw new HttpError(400, "Stage plan must contain at least one valid stage");
    }
    const timestamp = now();
    const stages: ExecutionStage[] = normalized.map((stage, index) => ({
      id: randomUUID(),
      agentId: input.agentId,
      runId: input.runId,
      traceId: input.traceId,
      branchId: input.branchId,
      order: index + 1,
      title: stage.title,
      goal: stage.goal,
      checkpointIntent: stage.checkpointIntent,
      status: "pending",
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      traceFromSequenceExclusive: null,
      traceToSequenceInclusive: null,
      evidenceEventIds: [],
      evidenceSummary: [],
      verificationStatus: "unverified",
      unavailable: [],
      createdAt: timestamp,
    }));
    await this.store.mutate((database) => {
      database.runStages.push(...stages);
      const run = database.runs.find((item) => item.id === input.runId);
      if (run) run.stagePlanStatus = "planned";
    });
    return structuredClone(stages);
  }

  async markStagePlanUnavailable(runId: string): Promise<void> {
    await this.store.mutate((database) => {
      const run = database.runs.find((item) => item.id === runId);
      if (run) run.stagePlanStatus = "unavailable";
    });
  }

  async startStage(stageId: string): Promise<ExecutionStage> {
    return this.store.mutate((database) => {
      const stage = database.runStages.find((item) => item.id === stageId);
      if (!stage) throw new HttpError(404, "Execution stage not found");
      const latestSequence = latestEventSequence(
        database.executionEvents,
        stage.agentId,
        stage.runId,
      );
      stage.status = "running";
      stage.startedAt = now();
      stage.traceFromSequenceExclusive = latestSequence;
      return structuredClone(stage);
    });
  }

  async completeStage(input: {
    stageId: string;
    status: Exclude<ExecutionStageStatus, "pending" | "running" | "unavailable">;
    checkpointId?: string | null | undefined;
  }): Promise<ExecutionStage> {
    return this.store.mutate((database) => {
      const stage = database.runStages.find((item) => item.id === input.stageId);
      if (!stage) throw new HttpError(404, "Execution stage not found");
      const checkpoint = input.checkpointId
        ? database.snapshots.find((snapshot) => snapshot.id === input.checkpointId) ?? null
        : null;
      const toInclusive =
        checkpoint?.traceToSequenceInclusive ??
        latestEventSequence(database.executionEvents, stage.agentId, stage.runId);
      const fromExclusive = stage.traceFromSequenceExclusive ?? 0;
      const events = database.executionEvents.filter(
        (event) =>
          event.agentId === stage.agentId &&
          event.runId === stage.runId &&
          event.sequence > fromExclusive &&
          event.sequence <= toInclusive,
      );
      stage.status = input.status;
      stage.completedAt = now();
      stage.checkpointId = checkpoint?.id ?? input.checkpointId ?? null;
      stage.traceToSequenceInclusive = toInclusive;
      stage.evidenceEventIds = events.map((event) => event.id);
      stage.evidenceSummary = summarizeStageEvidence(events);
      stage.verificationStatus =
        checkpoint?.verificationStatus ??
        deriveVerificationStatus(events, stage.runId, fromExclusive, toInclusive);
      return structuredClone(stage);
    });
  }

  latestCheckpointForStage(stageId: string): AgentSnapshot | null {
    return (
      this.store
        .snapshot()
        .snapshots.filter((snapshot) => snapshot.stageId === stageId)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ??
      null
    );
  }

  async finalizeRun(input: {
    agentId: string;
    runId: string;
    workspacePath: string;
    label: string;
    reason?: string | null;
    codexThreadId: string | null;
    prompt: string;
    modelVisibleSummary?: string | null;
    usage?: RunUsage | null;
    traceId?: string | null | undefined;
    stageId?: string | null | undefined;
  }): Promise<AgentSnapshot> {
    return this.createSnapshot({
      ...input,
      kind: "final",
      reason: input.reason ? this.redact(input.reason) : null,
      traceId: input.traceId ?? "trace-" + input.runId,
      stageId: input.stageId ?? null,
      decisionState: {
        goal: input.prompt,
        completed: input.modelVisibleSummary ? [input.modelVisibleSummary] : [],
        decisions: [],
        evidence: input.usage ? ["Model usage was recorded for this run."] : [],
        assumptions: [],
        unresolved: [],
        nextAction: null,
        unavailable: ["decisions", "assumptions", "unresolved"],
      },
    });
  }

  async rollbackTo(snapshotId: string, agent: Agent): Promise<AgentSnapshot> {
    const target = this.getSnapshot(snapshotId);
    if (target.agentId !== agent.id) {
      throw new HttpError(404, "Snapshot not found for this Agent");
    }
    await this.restoreWorkspace(agent.workspacePath, this.snapshotPath(target));
    const continuation = continuationForRecovery(target, agent.codexThreadId);
    const rollback = await this.createSnapshot({
      agentId: agent.id,
      runId: null,
      workspacePath: agent.workspacePath,
      kind: "rollback",
      label: "Rolled back to " + target.label,
      reason: "User restored snapshot " + target.id,
      codexThreadId: continuation.threadId,
      prompt: target.prompt,
      modelVisibleSummary: target.modelVisibleSummary,
      parentSnapshotId: target.id,
      branchId: target.branchId,
      traceId: target.traceId,
      stageId: target.stageId,
      decisionState: target.decisionState,
      continuation,
    });
    await this.recordEvent({
      agentId: agent.id,
      runId: null,
      snapshotId: rollback.id,
      type: "rollback",
      message: "Rolled back to snapshot " + target.id,
    });
    return rollback;
  }

  async forkFrom(snapshotId: string, agent: Agent): Promise<AgentSnapshot> {
    const target = this.getSnapshot(snapshotId);
    if (target.agentId !== agent.id) {
      throw new HttpError(404, "Snapshot not found for this Agent");
    }
    await this.restoreWorkspace(agent.workspacePath, this.snapshotPath(target));
    const continuation = continuationForRecovery(target, agent.codexThreadId);
    const fork = await this.createSnapshot({
      agentId: agent.id,
      runId: null,
      workspacePath: agent.workspacePath,
      kind: "fork",
      label: "Fork from " + target.label,
      reason: "User forked snapshot " + target.id,
      codexThreadId: continuation.threadId,
      prompt: target.prompt,
      modelVisibleSummary: target.modelVisibleSummary,
      parentSnapshotId: target.id,
      branchId: randomUUID(),
      traceId: target.traceId,
      stageId: target.stageId,
      decisionState: target.decisionState,
      continuation,
    });
    await this.recordEvent({
      agentId: agent.id,
      runId: null,
      snapshotId: fork.id,
      type: "fork",
      message: "Forked from snapshot " + target.id,
    });
    return fork;
  }

  executionHistory(input: {
    agentId: string;
    runId?: string | null | undefined;
  }): {
    events: ExecutionEvent[];
    checkpoints: AgentSnapshot[];
    stages: ExecutionStage[];
  } {
    const database = this.store.snapshot();
    const events = database.executionEvents
      .filter(
        (event) =>
          event.agentId === input.agentId &&
          (input.runId === undefined || event.runId === input.runId),
      )
      .sort((left, right) => left.sequence - right.sequence);
    const checkpoints = database.snapshots
      .filter(
        (snapshot) =>
          snapshot.agentId === input.agentId &&
          (input.runId === undefined || snapshot.runId === input.runId),
      )
      .sort((left, right) => {
        const bySequence =
          (left.traceToSequenceInclusive ?? 0) -
          (right.traceToSequenceInclusive ?? 0);
        return bySequence !== 0 ? bySequence : left.createdAt.localeCompare(right.createdAt);
      });
    const stages = database.runStages
      .filter(
        (stage) =>
          stage.agentId === input.agentId &&
          (input.runId === undefined || stage.runId === input.runId),
      )
      .sort((left, right) => {
        const byRun = left.runId.localeCompare(right.runId);
        return byRun !== 0 ? byRun : left.order - right.order;
      });
    return { events, checkpoints, stages };
  }

  async compareSnapshots(
    leftSnapshotId: string,
    rightSnapshotId: string,
  ): Promise<SnapshotComparison> {
    const left = this.getSnapshot(leftSnapshotId);
    const right = this.getSnapshot(rightSnapshotId);
    if (left.agentId !== right.agentId) {
      throw new HttpError(404, "Snapshots do not belong to the same Agent");
    }
    const diffFiles = await this.diffDirectories(
      this.snapshotPath(left),
      this.snapshotPath(right),
    );
    const database = this.store.snapshot();
    const leftStage = left.stageId
      ? database.runStages.find((stage) => stage.id === left.stageId) ?? null
      : null;
    const rightStage = right.stageId
      ? database.runStages.find((stage) => stage.id === right.stageId) ?? null
      : null;
    return {
      leftSnapshotId,
      rightSnapshotId,
      commonAncestorSnapshotId: this.commonAncestor(left, right),
      diff: {
        fromSnapshotId: leftSnapshotId,
        toSnapshotId: rightSnapshotId,
        files: diffFiles,
        summary: summarizeDiff(diffFiles),
      },
      leftVerificationStatus: left.verificationStatus,
      rightVerificationStatus: right.verificationStatus,
      leftBranchId: left.branchId,
      rightBranchId: right.branchId,
      usage: {
        left: usageForSnapshot(left, database.executionEvents),
        right: usageForSnapshot(right, database.executionEvents),
      },
      stageComparison: {
        leftStageId: leftStage?.id ?? null,
        rightStageId: rightStage?.id ?? null,
        leftStageStatus: leftStage?.status ?? null,
        rightStageStatus: rightStage?.status ?? null,
        leftDurationMs: durationMs(leftStage),
        rightDurationMs: durationMs(rightStage),
      },
    };
  }

  async diff(snapshotId: string): Promise<SnapshotDiff> {
    const snapshot = this.getSnapshot(snapshotId);
    const parent = snapshot.parentSnapshotId
      ? this.getSnapshot(snapshot.parentSnapshotId)
      : null;
    const files = await this.diffDirectories(
      parent ? this.snapshotPath(parent) : null,
      this.snapshotPath(snapshot),
    );
    return {
      fromSnapshotId: parent?.id ?? null,
      toSnapshotId: snapshot.id,
      files,
      summary: summarizeDiff(files),
    };
  }

  watchCheckpointFile(input: CheckpointWatcherInput): { stop: () => Promise<void> } {
    let stopped = false;
    let offset = 0;
    let processing = Promise.resolve();

    const tick = () => {
      processing = processing
        .then(async () => {
          if (stopped) return;
          let raw = "";
          try {
            raw = await readFile(input.checkpointFilePath, "utf8");
          } catch {
            return;
          }
          if (raw.length <= offset) return;
          const nextChunk = raw.slice(offset);
          offset = raw.length;
          for (const line of nextChunk.split(/\r?\n/)) {
            if (!line.trim()) continue;
            await this.handleCheckpointLine(input, line);
          }
        })
        .catch(() => undefined);
    };

    const interval = setInterval(tick, 500);
    interval.unref();
    tick();

    return {
      stop: async () => {
        stopped = true;
        clearInterval(interval);
        tick();
        await processing;
      },
    };
  }

  private async handleCheckpointLine(
    input: CheckpointWatcherInput,
    line: string,
  ): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      await this.recordEvent({
        agentId: input.agentId,
        runId: input.runId,
        snapshotId: null,
        type: "checkpoint_rejected",
        message: "Checkpoint request was not valid JSON",
      });
      return;
    }
    if (!parsed || typeof parsed !== "object") {
      await this.recordEvent({
        agentId: input.agentId,
        runId: input.runId,
        snapshotId: null,
        type: "checkpoint_rejected",
        message: "Checkpoint request must be an object",
      });
      return;
    }
    const request = parsed as Record<string, unknown>;
    try {
      await this.createCheckpoint({
        agentId: input.agentId,
        runId: input.runId,
        workspacePath: input.workspacePath,
        label: typeof request.label === "string" ? request.label : "",
        reason: typeof request.reason === "string" ? request.reason : null,
        codexThreadId: input.getCodexThreadId(),
        prompt: input.prompt,
        traceId: "trace-" + input.runId,
        stageId: input.getStageId?.() ?? null,
        decisionState: normalizeDecisionState(request.state, this.secrets),
      });
    } catch {
      return;
    }
  }

  private async createSnapshot(input: SnapshotInput): Promise<AgentSnapshot> {
    const id = randomUUID();
    const snapshotPath = path.join(this.snapshotRoot, id);
    const latest = input.parentSnapshotId
      ? this.getSnapshot(input.parentSnapshotId)
      : this.latestSnapshot(input.agentId);
    const files = await this.diffDirectories(
      latest ? this.snapshotPath(latest) : null,
      input.workspacePath,
    );
    await copyDirectory(input.workspacePath, snapshotPath);
    const parentSequence =
      latest?.runId === input.runId ? latest.traceToSequenceInclusive : null;
    const continuation =
      input.continuation ??
      continuationFromSnapshotInput(input.codexThreadId, input.modelVisibleSummary);
    const eventType: ExecutionEventType =
      input.kind === "rollback" || input.kind === "fork" ? "recovery" : "checkpoint";
    const checkpointEvent = {
      id: randomUUID(),
      agentId: input.agentId,
      runId: input.runId,
      traceId: input.traceId ?? null,
      parentEventId: null,
      type: eventType,
      status: "completed" as const,
      startedAt: now(),
      completedAt: now(),
      metadata: this.redactRecord({
        kind: input.kind,
        label: input.label,
        reason: input.reason ?? null,
        stageId: input.stageId ?? null,
      }),
      error: null,
      usage: input.usage ?? null,
      checkpointId: id,
      stageId: input.stageId ?? null,
    };
    const snapshot: AgentSnapshot = {
      id,
      agentId: input.agentId,
      runId: input.runId,
      parentSnapshotId: latest?.id ?? input.parentSnapshotId ?? null,
      branchId: input.branchId ?? latest?.branchId ?? randomUUID(),
      kind: input.kind,
      label: this.redact(input.label),
      reason: input.reason ? this.redact(input.reason) : null,
      workspaceRef: id,
      codexThreadId: input.codexThreadId,
      prompt: input.prompt ? this.redact(input.prompt) : null,
      modelVisibleSummary: input.modelVisibleSummary
        ? this.redact(input.modelVisibleSummary)
        : null,
      traceSpanId: input.traceSpanId ?? null,
      traceId: input.traceId ?? null,
      traceFromSequenceExclusive: parentSequence,
      traceToSequenceInclusive: null,
      triggerEventId: checkpointEvent.id,
      stageId: input.stageId ?? null,
      verificationStatus: "unverified",
      decisionState: input.decisionState
        ? normalizeDecisionState(input.decisionState, this.secrets)
        : unavailableDecisionState(input.prompt),
      continuation,
      diffSummary: summarizeDiff(files),
      createdAt: now(),
    };
    await this.store.mutate((database) => {
      const sequence = nextSequence(
        database.executionEvents,
        input.agentId,
        input.runId,
      );
      const storedEvent: ExecutionEvent = { ...checkpointEvent, sequence };
      snapshot.traceToSequenceInclusive = sequence;
      snapshot.verificationStatus = deriveVerificationStatus(
        database.executionEvents,
        input.runId,
        parentSequence,
        sequence,
      );
      database.executionEvents.push(storedEvent);
      database.snapshots.push(snapshot);
    });
    return snapshot;
  }

  private latestSnapshot(agentId: string): AgentSnapshot | null {
    return (
      this.store
        .snapshot()
        .snapshots.filter((snapshot) => snapshot.agentId === agentId)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ??
      null
    );
  }

  private snapshotPath(snapshot: AgentSnapshot): string {
    return path.join(this.snapshotRoot, snapshot.workspaceRef);
  }

  private async restoreWorkspace(
    workspacePath: string,
    snapshotPath: string,
  ): Promise<void> {
    await mkdir(workspacePath, { recursive: true });
    for (const entry of await readdir(workspacePath, { withFileTypes: true })) {
      if (shouldExclude(entry.name)) continue;
      await rm(path.join(workspacePath, entry.name), {
        recursive: true,
        force: true,
      });
    }
    await copyDirectory(snapshotPath, workspacePath);
  }

  private async diffDirectories(
    fromPath: string | null,
    toPath: string,
  ): Promise<SnapshotDiffFile[]> {
    const [fromFiles, toFiles] = await Promise.all([
      fromPath ? readFileRecords(fromPath) : Promise.resolve(new Map<string, FileRecord>()),
      readFileRecords(toPath),
    ]);
    const paths = new Set([...fromFiles.keys(), ...toFiles.keys()]);
    const files: SnapshotDiffFile[] = [];
    for (const filePath of [...paths].sort()) {
      const before = fromFiles.get(filePath);
      const after = toFiles.get(filePath);
      if (before?.hash === after?.hash) continue;
      const counts = lineCounts(before?.content ?? "", after?.content ?? "");
      files.push({
        path: filePath,
        status: before ? (after ? "modified" : "deleted") : "added",
        additions: counts.additions,
        deletions: counts.deletions,
      });
    }
    return files;
  }

  private validateCheckpoint(
    label: string,
    reason: string | null,
  ): { valid: true } | { valid: false; message: string } {
    if (!label.trim()) return { valid: false, message: "Checkpoint label is required" };
    if (label.length > maxCheckpointLabelLength) {
      return { valid: false, message: "Checkpoint label is too long" };
    }
    if (reason && reason.length > maxCheckpointReasonLength) {
      return { valid: false, message: "Checkpoint reason is too long" };
    }
    return { valid: true };
  }

  private redact(value: string): string {
    return redactString(value, this.secrets);
  }

  private redactRecord(value: Record<string, unknown>): Record<string, unknown> {
    return redactValue(value, this.secrets) as Record<string, unknown>;
  }

  private async recordEvent(
    input: Omit<SnapshotEvent, "id" | "createdAt">,
  ): Promise<void> {
    const event: SnapshotEvent = {
      ...input,
      message: this.redact(input.message),
      id: randomUUID(),
      createdAt: now(),
    };
    await this.store.mutate((database) => {
      database.snapshotEvents.push(event);
    });
  }

  private commonAncestor(
    left: AgentSnapshot,
    right: AgentSnapshot,
  ): string | null {
    const database = this.store.snapshot();
    const ancestors = new Set<string>();
    let current: AgentSnapshot | undefined = left;
    while (current) {
      ancestors.add(current.id);
      current = current.parentSnapshotId
        ? database.snapshots.find((item) => item.id === current?.parentSnapshotId)
        : undefined;
    }
    current = right;
    while (current) {
      if (ancestors.has(current.id)) return current.id;
      current = current.parentSnapshotId
        ? database.snapshots.find((item) => item.id === current?.parentSnapshotId)
        : undefined;
    }
    return null;
  }
}

function nextSequence(
  events: ExecutionEvent[],
  agentId: string,
  runId: string | null,
): number {
  return latestEventSequence(events, agentId, runId) + 1;
}

function latestEventSequence(
  events: ExecutionEvent[],
  agentId: string,
  runId: string | null,
): number {
  const related = events.filter(
    (event) => event.agentId === agentId && event.runId === runId,
  );
  return related.reduce((max, event) => Math.max(max, event.sequence), 0);
}

function deriveVerificationStatus(
  events: ExecutionEvent[],
  runId: string | null,
  fromExclusive: number | null,
  toInclusive: number,
): "verified" | "unverified" | "failed" {
  const interval = events.filter(
    (event) =>
      event.runId === runId &&
      event.sequence > (fromExclusive ?? 0) &&
      event.sequence <= toInclusive,
  );
  if (
    interval.some(
      (event) =>
        event.status === "failed" &&
        (event.type === "validation" ||
          event.type === "command_execution" ||
          event.type === "orchestration"),
    )
  ) {
    return "failed";
  }
  if (
    interval.some(
      (event) => event.type === "validation" && event.status === "completed",
    )
  ) {
    return "verified";
  }
  return "unverified";
}

function unavailableDecisionState(prompt: string | null): DecisionState {
  return {
    goal: prompt,
    completed: [],
    decisions: [],
    evidence: [],
    assumptions: [],
    unresolved: [],
    nextAction: null,
    unavailable: [
      "completed",
      "decisions",
      "evidence",
      "assumptions",
      "unresolved",
      "nextAction",
    ],
  };
}

function normalizeDecisionState(value: unknown, secrets: string[]): DecisionState {
  if (!value || typeof value !== "object") return unavailableDecisionState(null);
  const record = redactValue(value, secrets) as Record<string, unknown>;
  return {
    goal: stringOrNull(record.goal),
    completed: stringArray(record.completed),
    decisions: stringArray(record.decisions),
    evidence: stringArray(record.evidence),
    assumptions: stringArray(record.assumptions),
    unresolved: stringArray(record.unresolved),
    nextAction: stringOrNull(record.nextAction),
    unavailable: stringArray(record.unavailable),
  };
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function normalizePlanStages(
  stages: RunPlanStageInput[],
  secrets: string[],
): RunPlanStageInput[] {
  if (!Array.isArray(stages)) return [];
  const seenTitles = new Map<string, number>();
  return stages
    .slice(0, maxStagesPerRun)
    .map((stage, index) => {
      const redacted = redactValue(stage, secrets) as Record<string, unknown>;
      const fallbackTitle = "Stage " + (index + 1);
      const rawTitle = stringOrNull(redacted.title) ?? fallbackTitle;
      const titleCount = seenTitles.get(rawTitle) ?? 0;
      seenTitles.set(rawTitle, titleCount + 1);
      const title = titleCount === 0 ? rawTitle : rawTitle + " " + (titleCount + 1);
      const goal = stringOrNull(redacted.goal) ?? title;
      return {
        title: title.slice(0, 100),
        goal: goal.slice(0, 500),
        checkpointIntent: (
          stringOrNull(redacted.checkpointIntent) ??
          "Checkpoint after completing " + title
        ).slice(0, 500),
      };
    })
    .filter((stage) => stage.title.trim() && stage.goal.trim());
}

function summarizeStageEvidence(events: ExecutionEvent[]): string[] {
  return events
    .filter(
      (event) =>
        event.type === "command_execution" ||
        event.type === "validation" ||
        event.status === "failed",
    )
    .slice(-8)
    .map((event) => {
      const command =
        typeof event.metadata.command === "string"
          ? " " + event.metadata.command
          : "";
      return event.type + command + " " + event.status;
    });
}

function durationMs(stage: ExecutionStage | null): number | null {
  if (!stage?.startedAt || !stage.completedAt) return null;
  const started = new Date(stage.startedAt).getTime();
  const completed = new Date(stage.completedAt).getTime();
  return Number.isFinite(started) && Number.isFinite(completed)
    ? Math.max(0, completed - started)
    : null;
}

function continuationFromSnapshotInput(
  threadId: string | null,
  summary: string | null | undefined,
): ContinuationState {
  return {
    mode: threadId ? "aligned_thread" : "unavailable",
    threadId,
    resumePrompt: null,
    reason: threadId
      ? "Checkpoint is aligned to the active Codex thread."
      : summary
        ? "No reusable thread was available; continue from the checkpoint summary."
        : "No reusable thread or summary was available.",
  };
}

function continuationForRecovery(
  target: AgentSnapshot,
  activeThreadId: string | null,
): ContinuationState {
  if (target.codexThreadId && target.codexThreadId === activeThreadId) {
    return {
      mode: "aligned_thread",
      threadId: target.codexThreadId,
      resumePrompt: null,
      reason: "The selected checkpoint is aligned with the current thread.",
    };
  }
  return {
    mode: "fresh_seeded_thread",
    threadId: null,
    resumePrompt: [
      "Resume from checkpoint " + target.id + ".",
      target.decisionState?.goal ? "Goal: " + target.decisionState.goal : "",
      target.decisionState?.nextAction
        ? "Next action: " + target.decisionState.nextAction
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
    reason:
      "The original thread has advanced beyond this checkpoint, so recovery starts from a redacted resume bundle.",
  };
}

function usageForSnapshot(
  snapshot: AgentSnapshot,
  events: ExecutionEvent[],
): RunUsage | null {
  const usage = events
    .filter(
      (event) =>
        event.runId === snapshot.runId &&
        event.sequence > (snapshot.traceFromSequenceExclusive ?? 0) &&
        event.sequence <= (snapshot.traceToSequenceInclusive ?? 0) &&
        event.usage,
    )
    .map((event) => event.usage)
    .at(-1);
  return usage ?? null;
}

async function copyDirectory(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (shouldExclude(entry.name)) continue;
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyDirectory(sourcePath, destinationPath);
    } else if (entry.isFile()) {
      await mkdir(path.dirname(destinationPath), { recursive: true });
      await copyFile(sourcePath, destinationPath);
    }
  }
}

async function readFileRecords(root: string): Promise<Map<string, FileRecord>> {
  const records = new Map<string, FileRecord>();
  await collectFileRecords(root, root, records);
  return records;
}

async function collectFileRecords(
  root: string,
  current: string,
  records: Map<string, FileRecord>,
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(current, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (shouldExclude(entry.name)) continue;
    const fullPath = path.join(current, entry.name);
    if (entry.isDirectory()) {
      await collectFileRecords(root, fullPath, records);
      continue;
    }
    if (!entry.isFile()) continue;
    const info = await stat(fullPath);
    if (info.size > 512_000) continue;
    const content = await readFile(fullPath, "utf8").catch(() => "");
    const relative = path.relative(root, fullPath).replace(/\\/g, "/");
    records.set(relative, {
      content,
      hash: createHash("sha256").update(content).digest("hex"),
    });
  }
}

function summarizeDiff(files: SnapshotDiffFile[]): SnapshotDiffSummary {
  return {
    changedFiles: files.length,
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
    noFileChanges: files.length === 0,
  };
}

function lineCounts(before: string, after: string): { additions: number; deletions: number } {
  const beforeLines = before ? before.split(/\r?\n/) : [];
  const afterLines = after ? after.split(/\r?\n/) : [];
  if (!before) return { additions: afterLines.filter(Boolean).length, deletions: 0 };
  if (!after) return { additions: 0, deletions: beforeLines.filter(Boolean).length };
  if (before !== after && beforeLines.length === afterLines.length) {
    return { additions: 1, deletions: 1 };
  }
  return {
    additions: Math.max(0, afterLines.length - beforeLines.length),
    deletions: Math.max(0, beforeLines.length - afterLines.length),
  };
}

function shouldExclude(name: string): boolean {
  return (
    name === ".codex" ||
    name === ".git" ||
    name === ".harness" ||
    name === "node_modules" ||
    name === "dist" ||
    name === ".env" ||
    name.endsWith(".log")
  );
}

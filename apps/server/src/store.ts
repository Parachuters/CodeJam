import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  AgentSnapshot,
  ContinuationState,
  Database,
  DecisionState,
  ExecutionEvent,
  ExecutionStage,
  ExecutionStageStatus,
  StagePlanStatus,
} from "./types.js";

const emptyDatabase = (): Database => ({
  version: 3,
  agents: [],
  messages: [],
  runs: [],
  snapshots: [],
  snapshotEvents: [],
  executionEvents: [],
  runStages: [],
});

const unavailableDecisionState = (): DecisionState => ({
  goal: null,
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
});

const continuationFromThread = (threadId: string | null): ContinuationState => ({
  mode: threadId ? "aligned_thread" : "unavailable",
  threadId,
  resumePrompt: null,
  reason: threadId
    ? "Legacy checkpoint retained its stored thread pointer."
    : "Legacy checkpoint has no resumable thread pointer.",
});

export class JsonStore {
  private data: Database = emptyDatabase();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (
        (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3) ||
        !Array.isArray(parsed.agents)
      ) {
        throw new Error("Unsupported database format");
      }
      if (parsed.version !== 3) {
        await copyFile(this.filePath, this.filePath + ".v" + parsed.version + ".backup").catch((error) => {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        });
      }
      this.data = migrateDatabase(parsed);
      if (parsed.version !== this.data.version) await this.persist();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      await this.persist();
    }
  }

  snapshot(): Database {
    return structuredClone(this.data);
  }

  async mutate<T>(mutation: (database: Database) => T | Promise<T>): Promise<T> {
    let result!: T;
    const operation = this.queue.then(async () => {
      const next = structuredClone(this.data);
      result = await mutation(next);
      await this.persist(next);
      this.data = next;
    });
    this.queue = operation.catch(() => undefined);
    await operation;
    return result;
  }

  private async persist(data: Database = this.data): Promise<void> {
    const temporaryPath = this.filePath + ".tmp";
    await writeFile(temporaryPath, JSON.stringify(data, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    await renameWithRetry(temporaryPath, this.filePath);
  }
}

async function renameWithRetry(source: string, destination: string): Promise<void> {
  const retryableCodes = new Set(["EACCES", "EBUSY", "EPERM"]);
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(source, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt >= 4 || !retryableCodes.has(code)) throw error;
      await delay(10 * 2 ** attempt);
    }
  }
}

function migrateDatabase(
  parsed: Record<string, unknown>,
): Database {
  const runs = (Array.isArray(parsed.runs) ? parsed.runs : []).map((run) => ({
    ...(run as Record<string, unknown>),
    traceId:
      typeof (run as { traceId?: unknown }).traceId === "string"
        ? (run as { traceId: string }).traceId
        : "trace-" + String((run as { id?: unknown }).id),
    stagePlanStatus: stagePlanStatus(
      (run as { stagePlanStatus?: unknown }).stagePlanStatus,
    ),
  }));
  const snapshots = (Array.isArray(parsed.snapshots) ? parsed.snapshots : []).map(
    (snapshot) => migrateSnapshot(snapshot),
  );
  const executionEvents = (
    Array.isArray(parsed.executionEvents) ? parsed.executionEvents : []
  ).map((event) => migrateExecutionEvent(event));
  const runStages = (
    Array.isArray(parsed.runStages) ? parsed.runStages : []
  ).map((stage) => migrateRunStage(stage));
  return {
    version: 3,
    agents: Array.isArray(parsed.agents) ? parsed.agents : [],
    messages: Array.isArray(parsed.messages) ? parsed.messages : [],
    runs: runs as Database["runs"],
    snapshots,
    snapshotEvents: Array.isArray(parsed.snapshotEvents)
      ? parsed.snapshotEvents
      : [],
    executionEvents,
    runStages,
  };
}

function migrateSnapshot(snapshot: unknown): AgentSnapshot {
  const record = snapshot as AgentSnapshot & { stageId?: unknown };
  return {
    ...record,
    traceId:
      typeof record.traceId === "string"
        ? record.traceId
        : null,
    traceFromSequenceExclusive:
      typeof record.traceFromSequenceExclusive === "number"
        ? record.traceFromSequenceExclusive
        : null,
    traceToSequenceInclusive:
      typeof record.traceToSequenceInclusive === "number"
        ? record.traceToSequenceInclusive
        : null,
    triggerEventId:
      typeof record.triggerEventId === "string"
        ? record.triggerEventId
        : null,
    stageId: typeof record.stageId === "string" ? record.stageId : null,
    verificationStatus:
      record.verificationStatus === "verified" ||
      record.verificationStatus === "failed"
        ? record.verificationStatus
        : "unverified",
    decisionState:
      record.decisionState &&
      typeof record.decisionState === "object"
        ? record.decisionState
        : unavailableDecisionState(),
    continuation:
      record.continuation &&
      typeof record.continuation === "object"
        ? record.continuation
        : continuationFromThread(record.codexThreadId),
  };
}

function migrateExecutionEvent(event: unknown): ExecutionEvent {
  const record = event as ExecutionEvent & { stageId?: unknown };
  return {
    ...record,
    stageId: typeof record.stageId === "string" ? record.stageId : null,
  };
}

function migrateRunStage(stage: unknown): ExecutionStage {
  const record = stage as ExecutionStage;
  return {
    ...record,
    checkpointId:
      typeof record.checkpointId === "string" ? record.checkpointId : null,
    traceFromSequenceExclusive:
      typeof record.traceFromSequenceExclusive === "number"
        ? record.traceFromSequenceExclusive
        : null,
    traceToSequenceInclusive:
      typeof record.traceToSequenceInclusive === "number"
        ? record.traceToSequenceInclusive
        : null,
    evidenceEventIds: Array.isArray(record.evidenceEventIds)
      ? record.evidenceEventIds.filter((item): item is string => typeof item === "string")
      : [],
    evidenceSummary: Array.isArray(record.evidenceSummary)
      ? record.evidenceSummary.filter((item): item is string => typeof item === "string")
      : [],
    status: stageStatus(record.status),
    verificationStatus:
      record.verificationStatus === "verified" || record.verificationStatus === "failed"
        ? record.verificationStatus
        : "unverified",
    unavailable: Array.isArray(record.unavailable)
      ? record.unavailable.filter((item): item is string => typeof item === "string")
      : [],
  };
}

function stagePlanStatus(value: unknown): StagePlanStatus {
  return value === "planned" || value === "unavailable" ? value : "pending";
}

function stageStatus(value: unknown): ExecutionStageStatus {
  return value === "pending" ||
    value === "running" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled" ||
    value === "skipped" ||
    value === "unavailable"
    ? value
    : "unavailable";
}

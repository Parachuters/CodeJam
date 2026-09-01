import { randomUUID } from "node:crypto";
import type { AppConfig } from "./config.js";
import { isArkConfigured } from "./config.js";
import { HttpError, RunCancelledError } from "./errors.js";
import { SnapshotManager } from "./snapshot-manager.js";
import { JsonStore } from "./store.js";
import type {
  Agent,
  AgentRun,
  AgentRunner,
  AgentSnapshot,
  ExecutionStage,
  CreateAgentInput,
  ExecutionHistory,
  ExecutionTimelineEntry,
  Message,
  RunUsage,
  RunnerRuntimeEvent,
  RunnerResult,
  SnapshotDiff,
  SnapshotComparison,
  UpdateAgentInput,
} from "./types.js";
import { WorkspaceManager } from "./workspace.js";

const now = () => new Date().toISOString();

export class AgentService {
  private readonly activeExecutions = new Map<string, Promise<void>>();
  private readonly cancellationRequests = new Set<string>();

  constructor(
    private readonly config: AppConfig,
    private readonly store: JsonStore,
    private readonly workspaces: WorkspaceManager,
    private readonly runner: AgentRunner,
    private readonly snapshots: SnapshotManager,
  ) {}

  async initialize(): Promise<void> {
    await this.store.initialize();
    await this.workspaces.initialize();
    await this.snapshots.initialize();
    await this.store.mutate((database) => {
      for (const run of database.runs) {
        if (run.status === "queued" || run.status === "running") {
          run.status = "cancelled";
          run.error = "Server restarted while this run was active";
          run.completedAt = now();
        }
      }
      for (const agent of database.agents) {
        if (agent.status === "busy") {
          agent.status = "ready";
          agent.updatedAt = now();
        }
      }
    });
  }

  listAgents(): Agent[] {
    return this.store
      .snapshot()
      .agents.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  getAgent(id: string): Agent {
    const agent = this.store.snapshot().agents.find((item) => item.id === id);
    if (!agent) {
      throw new HttpError(404, "Agent not found");
    }
    return agent;
  }

  async createAgent(input: CreateAgentInput): Promise<Agent> {
    const timestamp = now();
    const id = randomUUID();
    const agent: Agent = {
      id,
      name: input.name.trim(),
      description: input.description?.trim() ?? "",
      instructions: input.instructions?.trim() ?? "",
      status: "ready",
      workspacePath: this.workspaces.workspacePath(id),
      codexThreadId: null,
      lastError: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.workspaces.create(agent);
    await this.store.mutate((database) => database.agents.push(agent));
    return agent;
  }

  async updateAgent(id: string, input: UpdateAgentInput): Promise<Agent> {
    const current = this.getAgent(id);
    if (current.status === "busy") {
      throw new HttpError(409, "Stop the active run before editing this Agent");
    }
    const updated = await this.store.mutate((database) => {
      const agent = database.agents.find((item) => item.id === id);
      if (!agent) {
        throw new HttpError(404, "Agent not found");
      }
      if (agent.status === "busy") {
        throw new HttpError(409, "Stop the active run before editing this Agent");
      }
      if (input.name !== undefined) agent.name = input.name.trim();
      if (input.description !== undefined) agent.description = input.description.trim();
      if (input.instructions !== undefined) agent.instructions = input.instructions.trim();
      agent.lastError = null;
      agent.updatedAt = now();
      return structuredClone(agent);
    });
    await this.workspaces.writeInstructions(updated);
    return updated;
  }

  async deleteAgent(id: string): Promise<{ archivedWorkspace: string }> {
    const agent = this.getAgent(id);
    await this.cancelExecution(id);
    const archivedWorkspace = await this.workspaces.archive(agent);
    await this.store.mutate((database) => {
      database.agents = database.agents.filter((item) => item.id !== id);
      database.messages = database.messages.filter((item) => item.agentId !== id);
      database.runs = database.runs.filter((item) => item.agentId !== id);
    });
    return { archivedWorkspace };
  }

  async startAgent(id: string): Promise<Agent> {
    return this.setStatus(id, "ready");
  }

  async stopAgent(id: string): Promise<Agent> {
    this.getAgent(id);
    await this.cancelExecution(id);
    return this.setStatus(id, "stopped");
  }

  getMessages(agentId: string): Message[] {
    this.getAgent(agentId);
    return this.store
      .snapshot()
      .messages.filter((message) => message.agentId === agentId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  getRun(runId: string): AgentRun {
    const run = this.store.snapshot().runs.find((item) => item.id === runId);
    if (!run) {
      throw new HttpError(404, "Run not found");
    }
    return run;
  }

  getRuns(agentId: string): AgentRun[] {
    this.getAgent(agentId);
    return this.store
      .snapshot()
      .runs.filter((run) => run.agentId === agentId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  getSnapshots(agentId: string): AgentSnapshot[] {
    this.getAgent(agentId);
    return this.snapshots.listAgentSnapshots(agentId).map(publicSnapshot);
  }

  getExecutionHistory(agentId: string, runId?: string | null): ExecutionHistory {
    this.getAgent(agentId);
    const database = this.store.snapshot();
    const { events, checkpoints, stages } = this.snapshots.executionHistory({
      agentId,
      ...(runId !== undefined ? { runId } : {}),
    });
    const selectedRun = runId
      ? database.runs.find((run) => run.id === runId) ?? null
      : database.runs
          .filter((run) => run.agentId === agentId)
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ??
        null;
    const entries: ExecutionTimelineEntry[] = [
      ...events
        .filter((event) => !event.checkpointId)
        .map((event) => ({
          id: event.id,
          kind: "event" as const,
          sequence: event.sequence,
          createdAt: event.startedAt,
          event,
          checkpoint: null,
        })),
      ...checkpoints.map((checkpoint) => ({
        id: checkpoint.id,
        kind: "checkpoint" as const,
        sequence: checkpoint.traceToSequenceInclusive ?? 0,
        createdAt: checkpoint.createdAt,
        event: null,
        checkpoint: publicSnapshot(checkpoint),
      })),
    ].sort((left, right) => {
      const bySequence = left.sequence - right.sequence;
      return bySequence !== 0 ? bySequence : left.createdAt.localeCompare(right.createdAt);
    });
    const failingEvent =
      events.find(
        (event) =>
          event.status === "failed" &&
          ["validation", "command_execution", "orchestration"].includes(event.type),
      ) ?? null;
    const lastVerified =
      failingEvent === null
        ? null
        : checkpoints
            .filter(
              (checkpoint) =>
                checkpoint.verificationStatus === "verified" &&
                (checkpoint.traceToSequenceInclusive ?? 0) < failingEvent.sequence,
            )
            .at(-1) ?? null;
    const failingSnapshot =
      failingEvent === null
        ? null
        : checkpoints.find(
            (checkpoint) =>
              checkpoint.runId === failingEvent.runId &&
              (checkpoint.traceFromSequenceExclusive ?? 0) < failingEvent.sequence &&
              (checkpoint.traceToSequenceInclusive ?? 0) >= failingEvent.sequence,
          ) ?? null;
    return {
      agentId,
      runId: runId ?? null,
      traceId: runId ? "trace-" + runId : null,
      entries,
      events,
      checkpoints: checkpoints.map(publicSnapshot),
      stages,
      stagePlanStatus: selectedRun?.stagePlanStatus ?? "unavailable",
      recoveryRecommendation: {
        lastVerifiedCheckpointId: lastVerified?.id ?? null,
        failingEventId: failingEvent?.id ?? null,
        failingSnapshotId: failingSnapshot?.id ?? null,
        message:
          failingEvent && lastVerified
            ? "Recover from the last verified checkpoint; the failure occurred in or after the next transition."
            : failingEvent
              ? "Failure evidence is available, but no verified checkpoint was recorded before it."
              : null,
      },
    };
  }

  async getSnapshotDiff(snapshotId: string): Promise<SnapshotDiff> {
    return this.snapshots.diff(snapshotId);
  }

  async compareSnapshots(
    leftSnapshotId: string,
    rightSnapshotId: string,
  ): Promise<SnapshotComparison> {
    const comparison = await this.snapshots.compareSnapshots(
      leftSnapshotId,
      rightSnapshotId,
    );
    return {
      ...comparison,
      diff: {
        ...comparison.diff,
        files: comparison.diff.files,
      },
    };
  }

  async rollbackToSnapshot(snapshotId: string): Promise<{ snapshot: AgentSnapshot }> {
    const target = this.snapshots.getSnapshot(snapshotId);
    const agent = this.getAgent(target.agentId);
    if (agent.status === "busy") {
      throw new HttpError(409, "Stop the active run before rolling back");
    }
    const snapshot = await this.snapshots.rollbackTo(snapshotId, agent);
    await this.store.mutate((database) => {
      const storedAgent = database.agents.find((item) => item.id === agent.id);
      if (!storedAgent) return;
      storedAgent.codexThreadId = snapshot.codexThreadId;
      storedAgent.lastError = null;
      storedAgent.status = "ready";
      storedAgent.updatedAt = now();
    });
    return { snapshot: publicSnapshot(snapshot) };
  }

  async forkFromSnapshot(snapshotId: string): Promise<{ snapshot: AgentSnapshot }> {
    const target = this.snapshots.getSnapshot(snapshotId);
    const agent = this.getAgent(target.agentId);
    if (agent.status === "busy") {
      throw new HttpError(409, "Stop the active run before forking");
    }
    const snapshot = await this.snapshots.forkFrom(snapshotId, agent);
    await this.store.mutate((database) => {
      const storedAgent = database.agents.find((item) => item.id === agent.id);
      if (!storedAgent) return;
      storedAgent.codexThreadId = snapshot.codexThreadId;
      storedAgent.lastError = null;
      storedAgent.status = "ready";
      storedAgent.updatedAt = now();
    });
    return { snapshot: publicSnapshot(snapshot) };
  }

  async sendMessage(
    agentId: string,
    prompt: string,
  ): Promise<{ run: AgentRun; message: Message }> {
    if (!isArkConfigured(this.config)) {
      throw new HttpError(
        503,
        "Ark is not configured. Set ARK_API_KEY and ARK_MODEL, then restart.",
      );
    }
    const timestamp = now();
    const runId = randomUUID();
    const run: AgentRun = {
      id: runId,
      agentId,
      traceId: "trace-" + runId,
      status: "queued",
      stagePlanStatus: "pending",
      prompt,
      output: null,
      error: null,
      usage: null,
      startedAt: null,
      completedAt: null,
      createdAt: timestamp,
    };
    const message: Message = {
      id: randomUUID(),
      agentId,
      runId,
      role: "user",
      content: prompt,
      createdAt: timestamp,
    };
    const agentAtStart = await this.store.mutate((database) => {
      const storedAgent = database.agents.find((item) => item.id === agentId);
      if (!storedAgent) {
        throw new HttpError(404, "Agent not found");
      }
      if (storedAgent.status === "stopped") {
        throw new HttpError(409, "Start the Agent before sending a message");
      }
      if (storedAgent.status === "busy") {
        throw new HttpError(409, "This Agent is already running");
      }
      database.runs.push(run);
      database.messages.push(message);
      const snapshot = structuredClone(storedAgent);
      storedAgent.status = "busy";
      storedAgent.lastError = null;
      storedAgent.updatedAt = timestamp;
      return snapshot;
    });
    const execution = this.executeRun(agentAtStart, run);
    this.activeExecutions.set(agentId, execution);
    void execution
      .finally(() => {
        if (this.activeExecutions.get(agentId) === execution) {
          this.activeExecutions.delete(agentId);
        }
      })
      .catch(() => undefined);
    return { run, message };
  }

  async systemInfo(): Promise<Record<string, unknown>> {
    return {
      arkConfigured: isArkConfigured(this.config),
      arkBaseUrl: this.config.arkBaseUrl,
      arkModel: this.config.arkModel || null,
      codexAvailable: await this.runner.isAvailable(),
      codexSandboxMode: this.config.codexSandboxMode,
      runtimeProvider: this.config.runtimeProvider,
      containerEngine:
        this.config.runtimeProvider === "container"
          ? this.config.containerEngine
          : null,
      runtime:
        this.config.runtimeProvider === "container"
          ? "Codex CLI in " + this.config.containerEngine + " Runtime"
          : "Codex CLI in application container",
    };
  }

  private async executeRun(agentAtStart: Agent, run: AgentRun): Promise<void> {
    let publicThreadId = agentAtStart.codexThreadId;
    let currentStageId: string | null = null;
    let failedStageId: string | null = null;
    const recordRunEvent = async (event: RunnerRuntimeEvent): Promise<void> => {
      await this.snapshots.recordExecutionEvent({
        agentId: agentAtStart.id,
        runId: run.id,
        traceId: run.traceId,
        type: event.type,
        status: event.status,
        parentEventId: event.parentEventId,
        metadata: event.metadata,
        error: event.error,
        usage: event.usage,
        stageId: event.stageId ?? currentStageId,
      });
    };
    const checkpointFilePath = await this.snapshots.prepareCheckpointChannel(
      agentAtStart.workspacePath,
    );
    const preRunCheckpoint = await this.snapshots.beginRun({
      agent: agentAtStart,
      runId: run.id,
      prompt: run.prompt,
    });
    await recordRunEvent({
      type: "orchestration",
      status: "started",
      metadata: { phase: "run.started" },
    });
    await this.store.mutate((database) => {
      const storedRun = database.runs.find((item) => item.id === run.id);
      if (storedRun) {
        storedRun.status = "running";
        storedRun.startedAt = now();
      }
    });
    const stages = await this.prepareStages(agentAtStart, run, preRunCheckpoint.branchId, recordRunEvent);
    const checkpointWatcher = this.snapshots.watchCheckpointFile({
      agentId: agentAtStart.id,
      runId: run.id,
      workspacePath: agentAtStart.workspacePath,
      checkpointFilePath,
      getCodexThreadId: () => publicThreadId,
      getStageId: () => currentStageId,
      prompt: run.prompt,
    });
    try {
      if (this.cancellationRequests.has(agentAtStart.id)) {
        throw new RunCancelledError();
      }
      const result =
        stages.length > 0
          ? await this.executeStages({
              agent: agentAtStart,
              run,
              stages,
              checkpointFilePath,
              recordRunEvent,
              getThreadId: () => publicThreadId,
              setThreadId: (threadId) => {
                publicThreadId = threadId;
              },
              setCurrentStageId: (stageId) => {
                currentStageId = stageId;
              },
              setFailedStageId: (stageId) => {
                failedStageId = stageId;
              },
            })
          : await this.runner.run({
              agentId: agentAtStart.id,
              workspacePath: agentAtStart.workspacePath,
              prompt: run.prompt,
              threadId: agentAtStart.codexThreadId,
              checkpointFilePath,
              onEvent: recordRunEvent,
              onThreadId: async (threadId) => {
                publicThreadId = threadId;
              },
            });
      await checkpointWatcher.stop();
      await recordRunEvent({
        type: "orchestration",
        status: "completed",
        metadata: { phase: "run.completed" },
        usage: result.usage,
      });
      const failedCheckpoint = await this.snapshots.finalizeRun({
        agentId: agentAtStart.id,
        runId: run.id,
        workspacePath: agentAtStart.workspacePath,
        label: "Run completed",
        reason: "Agent run completed successfully.",
        codexThreadId: result.threadId,
        prompt: run.prompt,
        modelVisibleSummary: result.output,
        usage: result.usage,
        traceId: run.traceId,
      });
      const completedAt = now();
      await this.store.mutate((database) => {
        const storedRun = database.runs.find((item) => item.id === run.id);
        const agent = database.agents.find((item) => item.id === agentAtStart.id);
        if (!storedRun || !agent) return;
        storedRun.status = "completed";
        storedRun.output = result.output;
        storedRun.usage = result.usage;
        storedRun.completedAt = completedAt;
        database.messages.push({
          id: randomUUID(),
          agentId: agent.id,
          runId: run.id,
          role: "assistant",
          content: result.output,
          createdAt: completedAt,
        });
        agent.status = "ready";
        agent.codexThreadId = result.threadId;
        agent.lastError = null;
        agent.updatedAt = completedAt;
      });
    } catch (error) {
      await checkpointWatcher.stop();
      const completedAt = now();
      const cancelled = error instanceof RunCancelledError;
      const message = error instanceof Error ? error.message : String(error);
      await recordRunEvent({
        type: "orchestration",
        status: cancelled ? "cancelled" : "failed",
        metadata: { phase: cancelled ? "run.cancelled" : "run.failed" },
        error: message,
      });
      const failedCheckpoint = await this.snapshots.finalizeRun({
        agentId: agentAtStart.id,
        runId: run.id,
        workspacePath: agentAtStart.workspacePath,
        label: cancelled ? "Run cancelled" : "Run failed",
        reason: message,
        codexThreadId: agentAtStart.codexThreadId,
        prompt: run.prompt,
        modelVisibleSummary: message,
        usage: null,
        traceId: run.traceId,
        stageId: failedStageId,
      });
      if (failedStageId) {
        await this.snapshots.completeStage({
          stageId: failedStageId,
          status: cancelled ? "cancelled" : "failed",
          checkpointId: failedCheckpoint.id,
        });
      }
      await this.store.mutate((database) => {
        const storedRun = database.runs.find((item) => item.id === run.id);
        const agent = database.agents.find((item) => item.id === agentAtStart.id);
        if (storedRun) {
          storedRun.status = cancelled ? "cancelled" : "failed";
          storedRun.error = message;
          storedRun.completedAt = completedAt;
        }
        if (agent) {
          if (agent.status !== "stopped") {
            agent.status = cancelled ? "ready" : "error";
          }
          agent.lastError = cancelled ? null : message;
          agent.updatedAt = completedAt;
        }
      });
    }
  }

  private async prepareStages(
    agent: Agent,
    run: AgentRun,
    branchId: string,
    recordRunEvent: (event: RunnerRuntimeEvent) => Promise<void>,
  ): Promise<ExecutionStage[]> {
    if (!this.runner.plan) {
      await this.snapshots.markStagePlanUnavailable(run.id);
      await recordRunEvent({
        type: "model_activity",
        status: "unavailable",
        metadata: { phase: "stage_plan.unavailable", reason: "runner does not expose planning" },
      });
      return [];
    }
    try {
      const plan = await this.runner.plan({
        agentId: agent.id,
        workspacePath: agent.workspacePath,
        prompt: run.prompt,
        instructions: agent.instructions,
        maxStages: 8,
      });
      const stages = await this.snapshots.createRunStages({
        agentId: agent.id,
        runId: run.id,
        traceId: run.traceId,
        branchId,
        stages: plan.stages,
      });
      await recordRunEvent({
        type: "model_activity",
        status: "completed",
        metadata: {
          phase: "stage_plan.created",
          stageCount: stages.length,
        },
      });
      return stages;
    } catch (error) {
      await this.snapshots.markStagePlanUnavailable(run.id);
      await recordRunEvent({
        type: "model_activity",
        status: "unavailable",
        metadata: {
          phase: "stage_plan.unavailable",
          reason: error instanceof Error ? error.message : String(error),
        },
      });
      return [];
    }
  }

  private async executeStages(input: {
    agent: Agent;
    run: AgentRun;
    stages: ExecutionStage[];
    checkpointFilePath: string;
    recordRunEvent: (event: RunnerRuntimeEvent) => Promise<void>;
    getThreadId: () => string | null;
    setThreadId: (threadId: string) => void;
    setCurrentStageId: (stageId: string | null) => void;
    setFailedStageId: (stageId: string | null) => void;
  }): Promise<RunnerResult> {
    const outputs: string[] = [];
    let usage: RunUsage | null = null;
    for (const stage of input.stages) {
      if (this.cancellationRequests.has(input.agent.id)) {
        await this.snapshots.completeStage({
          stageId: stage.id,
          status: "cancelled",
          checkpointId: null,
        });
        input.setFailedStageId(stage.id);
        throw new RunCancelledError();
      }
      await this.snapshots.startStage(stage.id);
      input.setCurrentStageId(stage.id);
      await input.recordRunEvent({
        type: "orchestration",
        status: "started",
        metadata: {
          phase: "stage.started",
          stageId: stage.id,
          order: stage.order,
          title: stage.title,
        },
      });
      try {
        const result = await this.runner.run({
          agentId: input.agent.id,
          workspacePath: input.agent.workspacePath,
          prompt: buildStagePrompt(input.run.prompt, stage, outputs),
          threadId: input.getThreadId(),
          checkpointFilePath: input.checkpointFilePath,
          onEvent: input.recordRunEvent,
          onThreadId: async (threadId) => {
            input.setThreadId(threadId);
          },
        });
        if (result.threadId) input.setThreadId(result.threadId);
        usage = mergeUsage(usage, result.usage);
        outputs.push("Stage " + stage.order + " - " + stage.title + "\n" + result.output);
        let checkpoint = this.snapshots.latestCheckpointForStage(stage.id);
        if (!checkpoint) {
          checkpoint = await this.snapshots.createCheckpoint({
            agentId: input.agent.id,
            runId: input.run.id,
            workspacePath: input.agent.workspacePath,
            label: stage.title,
            reason: stage.checkpointIntent,
            codexThreadId: result.threadId,
            prompt: input.run.prompt,
            traceId: input.run.traceId,
            stageId: stage.id,
            decisionState: {
              goal: stage.goal,
              completed: [stage.title],
              decisions: [],
              evidence: ["Stage completed; middleware created the checkpoint boundary."],
              assumptions: [],
              unresolved: [],
              nextAction: nextStageTitle(input.stages, stage),
              unavailable: ["decisions", "assumptions", "unresolved"],
            },
          });
        }
        await this.snapshots.completeStage({
          stageId: stage.id,
          status: "completed",
          checkpointId: checkpoint.id,
        });
        await input.recordRunEvent({
          type: "orchestration",
          status: "completed",
          metadata: {
            phase: "stage.completed",
            stageId: stage.id,
            checkpointId: checkpoint.id,
          },
        });
      } catch (error) {
        const cancelled = error instanceof RunCancelledError;
        input.setFailedStageId(stage.id);
        await this.snapshots.completeStage({
          stageId: stage.id,
          status: cancelled ? "cancelled" : "failed",
          checkpointId: this.snapshots.latestCheckpointForStage(stage.id)?.id ?? null,
        });
        await input.recordRunEvent({
          type: "orchestration",
          status: cancelled ? "cancelled" : "failed",
          metadata: {
            phase: cancelled ? "stage.cancelled" : "stage.failed",
            stageId: stage.id,
            order: stage.order,
            title: stage.title,
          },
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        input.setCurrentStageId(null);
      }
    }
    return {
      output: outputs.join("\n\n"),
      threadId: input.getThreadId(),
      usage,
    };
  }

  private async setStatus(id: string, status: Agent["status"]): Promise<Agent> {
    return this.store.mutate((database) => {
      const agent = database.agents.find((item) => item.id === id);
      if (!agent) {
        throw new HttpError(404, "Agent not found");
      }
      if (status === "ready" && agent.status === "busy") {
        throw new HttpError(409, "Stop the active run before starting this Agent");
      }
      agent.status = status;
      if (status === "ready") agent.lastError = null;
      agent.updatedAt = now();
      return structuredClone(agent);
    });
  }

  private async cancelExecution(agentId: string): Promise<void> {
    this.cancellationRequests.add(agentId);
    try {
      await this.runner.cancel(agentId);
      const execution = this.activeExecutions.get(agentId);
      if (execution) {
        await execution;
      }
    } finally {
      this.cancellationRequests.delete(agentId);
    }
  }
}

function publicSnapshot(snapshot: AgentSnapshot): AgentSnapshot {
  return {
    ...snapshot,
    workspaceRef: "",
  };
}

function buildStagePrompt(
  originalPrompt: string,
  stage: ExecutionStage,
  previousOutputs: string[],
): string {
  return [
    "Original user task:",
    originalPrompt,
    "",
    "Current planned stage " + stage.order + ": " + stage.title,
    "Goal: " + stage.goal,
    "Checkpoint intent: " + stage.checkpointIntent,
    "",
    previousOutputs.length > 0
      ? "Previous stage summaries:\n" + previousOutputs.slice(-3).join("\n\n")
      : "",
    "",
    "Complete only this stage, run relevant validation when practical, and stop at this checkpoint boundary.",
    "Do not continue into later planned stages.",
    "Checkpoint state must contain only model-visible task context, never private reasoning.",
  ]
    .filter(Boolean)
    .join("\n");
}

function mergeUsage(left: RunUsage | null, right: RunUsage | null): RunUsage | null {
  if (!left && !right) return null;
  return {
    inputTokens: (left?.inputTokens ?? 0) + (right?.inputTokens ?? 0),
    cachedInputTokens:
      (left?.cachedInputTokens ?? 0) + (right?.cachedInputTokens ?? 0),
    outputTokens: (left?.outputTokens ?? 0) + (right?.outputTokens ?? 0),
  };
}

function nextStageTitle(stages: ExecutionStage[], current: ExecutionStage): string | null {
  return stages.find((stage) => stage.order === current.order + 1)?.title ?? null;
}

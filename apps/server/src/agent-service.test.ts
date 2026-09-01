import { appendFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { AgentService } from "./agent-service.js";
import { loadConfig } from "./config.js";
import { SnapshotManager } from "./snapshot-manager.js";
import { JsonStore } from "./store.js";
import type {
  AgentRunner,
  RunnerPlanRequest,
  RunnerPlanResult,
  RunnerRequest,
  RunnerResult,
} from "./types.js";
import { WorkspaceManager } from "./workspace.js";

class FakeRunner implements AgentRunner {
  async run(request: RunnerRequest): Promise<RunnerResult> {
    await request.onThreadId?.(request.threadId ?? "fake-thread");
    return {
      output: "Completed: " + request.prompt,
      threadId: request.threadId ?? "fake-thread",
      usage: { inputTokens: 12, outputTokens: 5 },
    };
  }
  async cancel(): Promise<boolean> {
    return false;
  }
  async isAvailable(): Promise<boolean> {
    return true;
  }
}

class PlanningRunner implements AgentRunner {
  readonly prompts: string[] = [];
  activeRuns = 0;
  maxConcurrentRuns = 0;

  constructor(
    private readonly planResult: RunnerPlanResult,
    private readonly runHandler?: (request: RunnerRequest, index: number) => Promise<RunnerResult>,
  ) {}

  async plan(request: RunnerPlanRequest): Promise<RunnerPlanResult> {
    expect(request.maxStages).toBe(8);
    return this.planResult;
  }

  async run(request: RunnerRequest): Promise<RunnerResult> {
    this.activeRuns += 1;
    this.maxConcurrentRuns = Math.max(this.maxConcurrentRuns, this.activeRuns);
    const index = this.prompts.push(request.prompt);
    try {
      if (this.runHandler) return await this.runHandler(request, index);
      await writeFile(
        path.join(request.workspacePath, "stage-" + index + ".txt"),
        "stage " + index + "\n",
      );
      await request.onEvent?.({
        type: "validation",
        status: "completed",
        metadata: { command: "npm test stage-" + index, result: "pass" },
      });
      await request.onThreadId?.("thread-stage-" + index);
      return {
        output: "stage " + index + " done",
        threadId: "thread-stage-" + index,
        usage: { inputTokens: index, outputTokens: index + 1 },
      };
    } finally {
      this.activeRuns -= 1;
    }
  }

  async cancel(): Promise<boolean> {
    return false;
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function makeService(runner: AgentRunner = new FakeRunner()): Promise<AgentService> {
  const root = await mkdtemp(path.join(tmpdir(), "launchpad-test-"));
  temporaryDirectories.push(root);
  const config = loadConfig({
    NODE_ENV: "test",
    APP_DATA_DIR: path.join(root, "data"),
    AGENT_WORKSPACE_ROOT: path.join(root, "workspaces"),
    CODEX_HOME: path.join(root, "codex"),
    ARK_API_KEY: "test-key",
    ARK_MODEL: "ep-test",
  });
  const store = new JsonStore(path.join(root, "data", "db.json"));
  const service = new AgentService(
    config,
    store,
    new WorkspaceManager(path.join(root, "workspaces")),
    runner,
    new SnapshotManager(
      path.join(root, "data", "snapshots"),
      store,
      [config.arkApiKey, config.authToken],
    ),
  );
  await service.initialize();
  return service;
}

describe("Agent lifecycle", () => {
  it("creates, updates, stops, starts and deletes an Agent", async () => {
    const service = await makeService();
    const agent = await service.createAgent({ name: "Builder" });
    expect(service.listAgents()).toHaveLength(1);
    expect((await service.updateAgent(agent.id, { description: "Builds apps" })).description)
      .toBe("Builds apps");
    expect((await service.stopAgent(agent.id)).status).toBe("stopped");
    expect((await service.startAgent(agent.id)).status).toBe("ready");
    await service.deleteAgent(agent.id);
    expect(service.listAgents()).toHaveLength(0);
  });

  it("persists a playground conversation", async () => {
    const service = await makeService();
    const agent = await service.createAgent({ name: "Coder" });
    const { run } = await service.sendMessage(agent.id, "write hello world");
    await expect.poll(() => service.getRun(run.id).status).toBe("completed");
    const messages = service.getMessages(agent.id);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(messages[1]?.content).toContain("write hello world");
    expect(service.getAgent(agent.id).codexThreadId).toBe("fake-thread");
  });

  it("atomically accepts only one concurrent run per Agent", async () => {
    let finish!: (result: RunnerResult) => void;
    const pending = new Promise<RunnerResult>((resolve) => {
      finish = resolve;
    });
    const runner: AgentRunner = {
      run: () => pending,
      cancel: async () => false,
      isAvailable: async () => true,
    };
    const service = await makeService(runner);
    const agent = await service.createAgent({ name: "Concurrent" });
    const attempts = await Promise.allSettled([
      service.sendMessage(agent.id, "first"),
      service.sendMessage(agent.id, "second"),
    ]);

    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    const rejected = attempts.find((attempt) => attempt.status === "rejected");
    expect(rejected).toMatchObject({ reason: { statusCode: 409 } });
    expect(service.getMessages(agent.id)).toHaveLength(1);

    finish({ output: "done", threadId: "thread", usage: null });
    const accepted = attempts.find((attempt) => attempt.status === "fulfilled");
    if (accepted?.status === "fulfilled") {
      await expect.poll(() => service.getRun(accepted.value.run.id).status).toBe("completed");
    }
  });

  it("does not let start reset a busy Agent and admit a second run", async () => {
    let finish!: (result: RunnerResult) => void;
    const pending = new Promise<RunnerResult>((resolve) => {
      finish = resolve;
    });
    const service = await makeService({
      run: () => pending,
      cancel: async () => false,
      isAvailable: async () => true,
    });
    const agent = await service.createAgent({ name: "Busy" });
    const { run } = await service.sendMessage(agent.id, "first");

    await expect(service.startAgent(agent.id)).rejects.toMatchObject({ statusCode: 409 });
    await expect(service.sendMessage(agent.id, "second")).rejects.toMatchObject({
      statusCode: 409,
    });

    finish({ output: "done", threadId: "thread", usage: null });
    await expect.poll(() => service.getRun(run.id).status).toBe("completed");
  });

  it("creates pre-run and final snapshots around a run", async () => {
    const service = await makeService({
      run: async (request) => {
        await writeFile(path.join(request.workspacePath, "result.txt"), "done\n");
        return { output: "created result", threadId: "thread-1", usage: null };
      },
      cancel: async () => false,
      isAvailable: async () => true,
    });
    const agent = await service.createAgent({ name: "Snapshots" });
    const { run } = await service.sendMessage(agent.id, "create a result");

    await expect.poll(() => service.getRun(run.id).status).toBe("completed");
    const snapshots = service.getSnapshots(agent.id);
    expect(snapshots.map((snapshot) => snapshot.kind)).toEqual(["pre_run", "final"]);
    expect(snapshots[1]?.diffSummary.changedFiles).toBeGreaterThan(0);
    expect(snapshots[1]?.codexThreadId).toBe("thread-1");
  });

  it("accepts agent-requested mid-run checkpoints through the harness channel", async () => {
    const service = await makeService({
      run: async (request) => {
        await writeFile(path.join(request.workspacePath, "api.ts"), "export const ok = true;\n");
        await appendFile(
          request.checkpointFilePath ?? "",
          JSON.stringify({
            label: "backend complete",
            reason: "API route and service wiring finished",
            state: {
              goal: "make a checkpoint",
              completed: ["API route and service wiring finished"],
              decisions: ["Use the harness JSONL channel"],
              evidence: ["api.ts was written"],
              assumptions: [],
              unresolved: [],
              nextAction: "finish the run",
            },
          }) + "\n",
        );
        await new Promise((resolve) => setTimeout(resolve, 700));
        return { output: "checkpointed", threadId: "thread-2", usage: null };
      },
      cancel: async () => false,
      isAvailable: async () => true,
    });
    const agent = await service.createAgent({ name: "Checkpoint" });
    const { run } = await service.sendMessage(agent.id, "make a checkpoint");

    await expect.poll(() => service.getRun(run.id).status).toBe("completed");
    const snapshots = service.getSnapshots(agent.id);
    expect(snapshots.map((snapshot) => snapshot.kind)).toContain("checkpoint");
    expect(snapshots.find((snapshot) => snapshot.kind === "checkpoint")?.label).toBe(
      "backend complete",
    );
    expect(
      snapshots.find((snapshot) => snapshot.kind === "checkpoint")?.decisionState
        ?.nextAction,
    ).toBe("finish the run");
  });

  it("correlates validation evidence, failure recovery, and branch comparison", async () => {
    const service = await makeService({
      run: async (request) => {
        await request.onThreadId?.("thread-before-failure");
        await writeFile(path.join(request.workspacePath, "app.test.ts"), "pass\n");
        await request.onEvent?.({
          type: "validation",
          status: "completed",
          metadata: { command: "npm test", result: "pass" },
        });
        await appendFile(
          request.checkpointFilePath ?? "",
          JSON.stringify({
            label: "tests green",
            reason: "Known-good implementation with passing validation",
            state: {
              goal: "create failing transition",
              completed: ["Wrote a passing test fixture"],
              decisions: ["Checkpoint after tests pass"],
              evidence: ["npm test passed"],
              assumptions: [],
              unresolved: [],
              nextAction: "introduce the failure",
            },
          }) + "\n",
        );
        await new Promise((resolve) => setTimeout(resolve, 700));
        await writeFile(path.join(request.workspacePath, "app.test.ts"), "fail\n");
        await request.onEvent?.({
          type: "validation",
          status: "failed",
          metadata: { command: "npm test", result: "fail" },
          error: "expected true to be false",
        });
        throw new Error("tests failed");
      },
      cancel: async () => false,
      isAvailable: async () => true,
    });
    const agent = await service.createAgent({ name: "Causal" });
    const { run } = await service.sendMessage(agent.id, "create failing transition");

    await expect.poll(() => service.getRun(run.id).status).toBe("failed");
    const history = service.getExecutionHistory(agent.id);
    const verified = history.checkpoints.find(
      (snapshot) => snapshot.label === "tests green",
    );
    const failed = history.checkpoints.at(-1);

    expect(history.events.map((event) => event.traceId)).toContain("trace-" + run.id);
    expect(verified?.verificationStatus).toBe("verified");
    expect(failed?.verificationStatus).toBe("failed");
    expect(history.recoveryRecommendation.lastVerifiedCheckpointId).toBe(verified?.id);
    expect(history.recoveryRecommendation.failingEventId).toBeTruthy();

    const rollback = await service.rollbackToSnapshot(verified!.id);
    expect(rollback.snapshot.continuation.mode).toBe("fresh_seeded_thread");
    expect(service.getSnapshots(agent.id).at(-1)?.kind).toBe("rollback");

    const fork = await service.forkFromSnapshot(verified!.id);
    const comparison = await service.compareSnapshots(verified!.id, fork.snapshot.id);
    expect(comparison.commonAncestorSnapshotId).toBe(verified?.id);
    expect(comparison.diff.summary.noFileChanges).toBe(true);
  });

  it("falls back to the existing run flow when a safe stage plan is unavailable", async () => {
    const runner = new PlanningRunner({ stages: [] });
    const service = await makeService(runner);
    const agent = await service.createAgent({ name: "Fallback" });
    const { run } = await service.sendMessage(agent.id, "single pass");

    await expect.poll(() => service.getRun(run.id).status).toBe("completed");
    const history = service.getExecutionHistory(agent.id, run.id);
    expect(service.getRun(run.id).stagePlanStatus).toBe("unavailable");
    expect(history.stagePlanStatus).toBe("unavailable");
    expect(history.stages).toEqual([]);
    expect(runner.prompts).toEqual(["single pass"]);
  });

  it("normalizes, redacts, caps, and de-duplicates stage plans", async () => {
    const service = await makeService(
      new PlanningRunner({
        stages: [
          {
            title: "Build API token=test-key",
            goal: "Create endpoint with Bearer abc123",
            checkpointIntent: "API checkpoint",
          },
          {
            title: "Build API token=test-key",
            goal: "Wire client",
            checkpointIntent: "Client checkpoint",
          },
        ],
      }),
    );
    const agent = await service.createAgent({ name: "Planner" });
    const { run } = await service.sendMessage(agent.id, "make stages");

    await expect.poll(() => service.getRun(run.id).status).toBe("completed");
    const stages = service.getExecutionHistory(agent.id, run.id).stages;
    expect(stages.map((stage) => stage.title)).toEqual([
      "Build API token=[REDACTED]",
      "Build API token=[REDACTED] 2",
    ]);
    expect(stages[0]?.goal).toBe("Create endpoint with Bearer [REDACTED]");
  });

  it("executes planned stages sequentially and checkpoints each boundary", async () => {
    const runner = new PlanningRunner({
      stages: [
        {
          title: "Scaffold",
          goal: "Create starter files",
          checkpointIntent: "Scaffold checkpoint",
        },
        {
          title: "Validate",
          goal: "Run validation",
          checkpointIntent: "Validation checkpoint",
        },
      ],
    });
    const service = await makeService(runner);
    const agent = await service.createAgent({ name: "Stages" });
    const { run } = await service.sendMessage(agent.id, "build in stages");

    await expect.poll(() => service.getRun(run.id).status).toBe("completed");
    const history = service.getExecutionHistory(agent.id, run.id);
    expect(runner.maxConcurrentRuns).toBe(1);
    expect(runner.prompts).toHaveLength(2);
    expect(runner.prompts[0]).toContain("Current planned stage 1: Scaffold");
    expect(runner.prompts[0]).toContain("Do not continue into later planned stages.");
    expect(runner.prompts[1]).toContain("Previous stage summaries:");
    expect(history.stagePlanStatus).toBe("planned");
    expect(history.stages.map((stage) => stage.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(history.stages.every((stage) => stage.checkpointId)).toBe(true);
    expect(history.stages[0]?.evidenceSummary.join(" ")).toContain("validation");
    expect(history.checkpoints.filter((snapshot) => snapshot.stageId)).toHaveLength(2);
    expect(service.getRun(run.id).usage).toEqual({
      inputTokens: 3,
      cachedInputTokens: 0,
      outputTokens: 5,
    });
  });

  it("stops automatic progression after a failed stage and leaves later stages pending", async () => {
    const runner = new PlanningRunner(
      {
        stages: [
          { title: "Good", goal: "pass", checkpointIntent: "good checkpoint" },
          { title: "Bad", goal: "fail", checkpointIntent: "bad checkpoint" },
          { title: "Later", goal: "must not run", checkpointIntent: "later checkpoint" },
        ],
      },
      async (request, index) => {
        if (index === 2) {
          await request.onEvent?.({
            type: "validation",
            status: "failed",
            metadata: { command: "npm test", result: "fail" },
            error: "stage failed",
          });
          throw new Error("stage failed");
        }
        await writeFile(path.join(request.workspacePath, "good.txt"), "ok\n");
        return { output: "good", threadId: "thread-good", usage: null };
      },
    );
    const service = await makeService(runner);
    const agent = await service.createAgent({ name: "Failure" });
    const { run } = await service.sendMessage(agent.id, "fail second stage");

    await expect.poll(() => service.getRun(run.id).status).toBe("failed");
    const history = service.getExecutionHistory(agent.id, run.id);
    expect(runner.prompts).toHaveLength(2);
    expect(history.stages.map((stage) => stage.status)).toEqual([
      "completed",
      "failed",
      "pending",
    ]);
    expect(history.recoveryRecommendation.failingEventId).toBeTruthy();
    expect(history.checkpoints.at(-1)?.stageId).toBe(history.stages[1]?.id);
  });

  it("preserves stage recovery metadata across fork and comparison", async () => {
    const service = await makeService(
      new PlanningRunner({
        stages: [
          { title: "Checkpointed", goal: "write file", checkpointIntent: "stage done" },
        ],
      }),
    );
    const agent = await service.createAgent({ name: "Stage recovery" });
    const { run } = await service.sendMessage(agent.id, "recoverable stage");

    await expect.poll(() => service.getRun(run.id).status).toBe("completed");
    const stage = service.getExecutionHistory(agent.id, run.id).stages[0];
    const fork = await service.forkFromSnapshot(stage!.checkpointId!);
    const comparison = await service.compareSnapshots(stage!.checkpointId!, fork.snapshot.id);

    expect(fork.snapshot.stageId).toBe(stage?.id);
    expect(comparison.stageComparison.leftStageStatus).toBe("completed");
    expect(comparison.stageComparison.rightStageStatus).toBe("completed");
    expect(comparison.stageComparison.leftDurationMs).toBeGreaterThanOrEqual(0);
  });

  it("runs a planned failure, recovers from the verified stage, reruns corrected work, and compares branches", async () => {
    const runner: AgentRunner = {
      plan: async (request) => ({
        stages: request.prompt.includes("fix")
          ? [
              {
                title: "Correct failure",
                goal: "Fix and validate the failed test",
                checkpointIntent: "Corrected checkpoint",
              },
            ]
          : [
              {
                title: "Known good",
                goal: "Create passing baseline",
                checkpointIntent: "Recoverable passing checkpoint",
              },
              {
                title: "Failing change",
                goal: "Introduce and detect failure",
                checkpointIntent: "Failed checkpoint",
              },
            ],
      }),
      run: async (request) => {
        if (request.prompt.includes("Current planned stage 2: Failing change")) {
          await writeFile(path.join(request.workspacePath, "app.test.ts"), "fail\n");
          await request.onEvent?.({
            type: "validation",
            status: "failed",
            metadata: { command: "npm test", result: "fail" },
            error: "test failed",
          });
          throw new Error("test failed");
        }
        if (request.prompt.includes("Current planned stage 1: Known good")) {
          await writeFile(path.join(request.workspacePath, "app.test.ts"), "pass\n");
          await request.onEvent?.({
            type: "validation",
            status: "completed",
            metadata: { command: "npm test", result: "pass" },
          });
          await request.onThreadId?.("thread-good");
          return { output: "known good", threadId: "thread-good", usage: null };
        }
        await writeFile(path.join(request.workspacePath, "app.test.ts"), "pass-fixed\n");
        await request.onEvent?.({
          type: "validation",
          status: "completed",
          metadata: { command: "npm test", result: "pass" },
        });
        await request.onThreadId?.("thread-fixed");
        return { output: "fixed", threadId: "thread-fixed", usage: null };
      },
      cancel: async () => false,
      isAvailable: async () => true,
    };
    const service = await makeService(runner);
    const agent = await service.createAgent({ name: "End to end stages" });
    const failedRun = await service.sendMessage(agent.id, "build then fail");

    await expect.poll(() => service.getRun(failedRun.run.id).status).toBe("failed");
    const failedHistory = service.getExecutionHistory(agent.id, failedRun.run.id);
    const verifiedStage = failedHistory.stages[0];
    const failedStage = failedHistory.stages[1];
    expect(verifiedStage?.verificationStatus).toBe("verified");
    expect(failedStage?.status).toBe("failed");
    expect(failedHistory.recoveryRecommendation.lastVerifiedCheckpointId).toBe(
      verifiedStage?.checkpointId,
    );

    const fork = await service.forkFromSnapshot(verifiedStage!.checkpointId!);
    expect(fork.snapshot.kind).toBe("fork");

    const fixedRun = await service.sendMessage(agent.id, "fix failure");
    await expect.poll(() => service.getRun(fixedRun.run.id).status).toBe("completed");
    const fixedStage = service.getExecutionHistory(agent.id, fixedRun.run.id).stages[0];
    expect(fixedStage?.status).toBe("completed");
    expect(fixedStage?.verificationStatus).toBe("verified");

    const comparison = await service.compareSnapshots(
      failedStage!.checkpointId!,
      fixedStage!.checkpointId!,
    );
    expect(comparison.commonAncestorSnapshotId).toBe(verifiedStage?.checkpointId);
    expect(comparison.stageComparison.leftStageStatus).toBe("failed");
    expect(comparison.stageComparison.rightStageStatus).toBe("completed");
    expect(comparison.diff.summary.changedFiles).toBeGreaterThan(0);
  });

  it("rolls back workspace files and restores the snapshot thread pointer", async () => {
    const service = await makeService({
      run: async (request) => {
        await writeFile(path.join(request.workspacePath, "bad.txt"), "bad change\n");
        return { output: "created bad file", threadId: "thread-after", usage: null };
      },
      cancel: async () => false,
      isAvailable: async () => true,
    });
    const agent = await service.createAgent({ name: "Rollback" });
    const { run } = await service.sendMessage(agent.id, "make a bad change");
    await expect.poll(() => service.getRun(run.id).status).toBe("completed");

    const preRun = service
      .getSnapshots(agent.id)
      .find((snapshot) => snapshot.kind === "pre_run");
    expect(preRun).toBeDefined();
    await service.rollbackToSnapshot(preRun!.id);

    await expect(readFile(path.join(agent.workspacePath, "bad.txt"), "utf8")).rejects.toThrow();
    expect(service.getAgent(agent.id).codexThreadId).toBeNull();
    expect(service.getSnapshots(agent.id).at(-1)?.kind).toBe("rollback");
  });

  it("rejects rollback while an Agent is busy", async () => {
    let finish!: (result: RunnerResult) => void;
    const pending = new Promise<RunnerResult>((resolve) => {
      finish = resolve;
    });
    const service = await makeService({
      run: () => pending,
      cancel: async () => false,
      isAvailable: async () => true,
    });
    const agent = await service.createAgent({ name: "Busy rollback" });
    const { run } = await service.sendMessage(agent.id, "wait");
    await expect.poll(() => service.getSnapshots(agent.id).length).toBeGreaterThan(0);

    const preRun = service.getSnapshots(agent.id)[0];
    await expect(service.rollbackToSnapshot(preRun!.id)).rejects.toMatchObject({
      statusCode: 409,
    });

    finish({ output: "done", threadId: "thread", usage: null });
    await expect.poll(() => service.getRun(run.id).status).toBe("completed");
  });

  it("redacts secrets from checkpoint metadata", async () => {
    const service = await makeService({
      run: async (request) => {
        await appendFile(
          request.checkpointFilePath ?? "",
          JSON.stringify({
            label: "ARK_API_KEY=test-key",
            reason: "Bearer abc123",
          }) + "\n",
        );
        await new Promise((resolve) => setTimeout(resolve, 700));
        return { output: "done", threadId: "thread", usage: null };
      },
      cancel: async () => false,
      isAvailable: async () => true,
    });
    const agent = await service.createAgent({ name: "Redaction" });
    const { run } = await service.sendMessage(agent.id, "redact");
    await expect.poll(() => service.getRun(run.id).status).toBe("completed");

    const checkpoint = service
      .getSnapshots(agent.id)
      .find((snapshot) => snapshot.kind === "checkpoint");
    expect(checkpoint?.label).toBe("ARK_API_KEY=[REDACTED]");
    expect(checkpoint?.reason).toBe("Bearer [REDACTED]");
  });
});

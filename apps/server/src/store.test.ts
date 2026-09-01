import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JsonStore } from "./store.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("JsonStore", () => {
  it("migrates legacy snapshots to causal checkpoints without inventing evidence", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "launchpad-store-test-"));
    temporaryDirectories.push(root);
    const databasePath = path.join(root, "db.json");
    await writeFile(
      databasePath,
      JSON.stringify({
        version: 1,
        agents: [],
        messages: [],
        runs: [
          {
            id: "run-1",
            agentId: "agent-1",
            status: "completed",
            prompt: "legacy",
            output: "done",
            error: null,
            usage: null,
            startedAt: null,
            completedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        snapshots: [
          {
            id: "snapshot-1",
            agentId: "agent-1",
            runId: "run-1",
            parentSnapshotId: null,
            branchId: "branch-1",
            kind: "final",
            label: "legacy final",
            reason: null,
            workspaceRef: "snapshot-1",
            codexThreadId: null,
            prompt: "legacy",
            modelVisibleSummary: "done",
            traceSpanId: null,
            diffSummary: {
              changedFiles: 0,
              additions: 0,
              deletions: 0,
              noFileChanges: true,
            },
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        snapshotEvents: [],
      }),
      "utf8",
    );
    const store = new JsonStore(databasePath);
    await store.initialize();

    const snapshot = store.snapshot();
    expect(snapshot.version).toBe(3);
    expect(snapshot.runs[0]?.traceId).toBe("trace-run-1");
    expect(snapshot.runs[0]?.stagePlanStatus).toBe("pending");
    expect(snapshot.snapshots[0]?.verificationStatus).toBe("unverified");
    expect(snapshot.snapshots[0]?.stageId).toBeNull();
    expect(snapshot.snapshots[0]?.decisionState?.unavailable).toContain("evidence");
    expect(snapshot.executionEvents).toEqual([]);
    expect(snapshot.runStages).toEqual([]);
    await expect(readFile(databasePath + ".v1.backup", "utf8")).resolves.toContain(
      '"version":1',
    );
  });

  it("migrates causal-history databases to stage-aware records", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "launchpad-store-test-"));
    temporaryDirectories.push(root);
    const databasePath = path.join(root, "db.json");
    await writeFile(
      databasePath,
      JSON.stringify({
        version: 2,
        agents: [],
        messages: [],
        runs: [
          {
            id: "run-2",
            agentId: "agent-1",
            traceId: "trace-run-2",
            status: "completed",
            prompt: "causal",
            output: "done",
            error: null,
            usage: null,
            startedAt: null,
            completedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        snapshots: [],
        snapshotEvents: [],
        executionEvents: [
          {
            id: "event-1",
            agentId: "agent-1",
            runId: "run-2",
            traceId: "trace-run-2",
            sequence: 1,
            parentEventId: null,
            type: "orchestration",
            status: "completed",
            startedAt: "2026-01-01T00:00:00.000Z",
            completedAt: "2026-01-01T00:00:00.000Z",
            metadata: {},
            error: null,
            usage: null,
            checkpointId: null,
          },
        ],
      }),
      "utf8",
    );

    const store = new JsonStore(databasePath);
    await store.initialize();

    const snapshot = store.snapshot();
    expect(snapshot.version).toBe(3);
    expect(snapshot.runs[0]?.stagePlanStatus).toBe("pending");
    expect(snapshot.executionEvents[0]?.stageId).toBeNull();
    expect(snapshot.runStages).toEqual([]);
    await expect(readFile(databasePath + ".v2.backup", "utf8")).resolves.toContain(
      '"version":2',
    );
  });

  it("does not publish a mutation in memory when persistence fails", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "launchpad-store-test-"));
    temporaryDirectories.push(root);
    const originalPath = path.join(root, "db.json");
    const store = new JsonStore(originalPath);
    await store.initialize();

    const mutableStore = store as unknown as { filePath: string };
    mutableStore.filePath = path.join(root, "missing-directory", "db.json");
    await expect(
      store.mutate((database) => {
        database.messages.push({
          id: "message-1",
          agentId: "agent-1",
          runId: "run-1",
          role: "user",
          content: "must not become visible",
          createdAt: new Date().toISOString(),
        });
      }),
    ).rejects.toThrow();
    expect(store.snapshot().messages).toEqual([]);

    mutableStore.filePath = originalPath;
    await store.mutate((database) => {
      database.messages.push({
        id: "message-2",
        agentId: "agent-1",
        runId: "run-2",
        role: "user",
        content: "queue recovered",
        createdAt: new Date().toISOString(),
      });
    });
    expect(store.snapshot().messages.map((message) => message.content)).toEqual([
      "queue recovered",
    ]);
  });
});

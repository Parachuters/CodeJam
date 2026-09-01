import { describe, expect, it } from "vitest";
import {
  buildCodexArgs,
  buildStagePlanPrompt,
  parseCodexEventLine,
  parseCodexRuntimeEvent,
  parseStagePlanOutput,
} from "./codex-runner.js";

describe("Codex runner protocol", () => {
  it("builds a new-session invocation", () => {
    const args = buildCodexArgs(
      {
        agentId: "agent",
        workspacePath: "/tmp/workspace",
        prompt: "build a calculator",
        threadId: null,
      },
      "workspace-write",
    );
    expect(args).toEqual([
      "exec",
      "--json",
      "--sandbox",
      "workspace-write",
      "--skip-git-repo-check",
      "-C",
      "/tmp/workspace",
      "build a calculator",
    ]);
  });

  it("resumes a stored Codex thread", () => {
    const args = buildCodexArgs(
      {
        agentId: "agent",
        workspacePath: "/tmp/workspace",
        prompt: "add tests",
        threadId: "thread-123",
      },
      "workspace-write",
    );
    expect(args.slice(-3)).toEqual(["resume", "thread-123", "add tests"]);
  });

  it("extracts the session, final message and usage", () => {
    const parsed = {
      messages: [] as string[],
      threadId: null as string | null,
      usage: null as {
        inputTokens?: number;
        cachedInputTokens?: number;
        outputTokens?: number;
      } | null,
      errors: [] as string[],
    };
    parseCodexEventLine(
      JSON.stringify({ type: "thread.started", thread_id: "thread-123" }),
      parsed,
    );
    parseCodexEventLine(
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "Done." },
      }),
      parsed,
    );
    parseCodexEventLine(
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 10, output_tokens: 4 },
      }),
      parsed,
    );
    expect(parsed.threadId).toBe("thread-123");
    expect(parsed.messages).toEqual(["Done."]);
    expect(parsed.usage).toEqual({ inputTokens: 10, outputTokens: 4 });
  });

  it("maps Codex JSON records to safe execution events", () => {
    expect(
      parseCodexRuntimeEvent(
        JSON.stringify({
          type: "item.completed",
          item: { type: "agent_message", text: "Done with token=secret" },
        }),
      ),
    ).toMatchObject({
      type: "model_activity",
      status: "completed",
      metadata: { summary: "Done with token=secret" },
    });
    expect(
      parseCodexRuntimeEvent(
        JSON.stringify({ type: "error", message: "validation failed" }),
      ),
    ).toMatchObject({ type: "orchestration", status: "failed" });
  });

  it("builds and parses bounded stage planning prompts", () => {
    const prompt = buildStagePlanPrompt({
      agentId: "agent",
      workspacePath: "/tmp/workspace",
      prompt: "Build a todo app",
      instructions: "Use tests",
      maxStages: 4,
    });
    expect(prompt).toContain("Return only JSON");
    expect(prompt).toContain("Use 1 to 4 stages");
    expect(prompt).toContain("Do not include private reasoning");

    expect(
      parseStagePlanOutput(
        '```json\n{"stages":[{"title":"Scaffold","goal":"Create files","checkpointIntent":"Recover starter files"}]}\n```',
        4,
      ),
    ).toEqual({
      stages: [
        {
          title: "Scaffold",
          goal: "Create files",
          checkpointIntent: "Recover starter files",
        },
      ],
    });
    expect(() =>
      parseStagePlanOutput('{"stages":[{"title":"","goal":"","checkpointIntent":""}]}', 4),
    ).toThrow("invalid stage plan");
  });
});

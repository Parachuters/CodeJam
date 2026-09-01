import { execFile } from "node:child_process";
import { spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import type { AppConfig } from "./config.js";
import { RunCancelledError } from "./errors.js";
import type {
  AgentRunner,
  RunnerRuntimeEvent,
  RunPlanStageInput,
  RunnerPlanRequest,
  RunnerPlanResult,
  RunUsage,
  RunnerRequest,
  RunnerResult,
} from "./types.js";

const execFileAsync = promisify(execFile);

export interface ParsedEvents {
  messages: string[];
  threadId: string | null;
  usage: RunUsage | null;
  errors: string[];
}

export function buildCodexArgs(
  request: RunnerRequest,
  sandboxMode: AppConfig["codexSandboxMode"],
  workspacePath = request.workspacePath,
): string[] {
  const args = [
    "exec",
    "--json",
    "--sandbox",
    sandboxMode,
    "--skip-git-repo-check",
    "-C",
    workspacePath,
  ];
  if (request.threadId) {
    args.push("resume", request.threadId, request.prompt);
  } else {
    args.push(request.prompt);
  }
  return args;
}

export function buildStagePlanPrompt(request: RunnerPlanRequest): string {
  return [
    "Create a concise model-visible execution plan for this coding task.",
    "Return only JSON with this exact shape:",
    '{"stages":[{"title":"short title","goal":"observable subtask goal","checkpointIntent":"why to snapshot here"}]}',
    "Rules:",
    "- Use 1 to " + request.maxStages + " stages.",
    "- Keep titles under 100 characters.",
    "- Keep goals and checkpointIntent under 500 characters.",
    "- Do not include private reasoning, hidden chain-of-thought, secrets, or markdown fences.",
    "- Do not edit files or run commands.",
    "",
    request.instructions ? "Agent instructions:\n" + request.instructions : "",
    "",
    "User task:\n" + request.prompt,
  ]
    .filter(Boolean)
    .join("\n");
}

export function parseStagePlanOutput(
  output: string,
  maxStages: number,
): RunnerPlanResult {
  const parsed = JSON.parse(extractJsonObject(output)) as Record<string, unknown>;
  const stages = Array.isArray(parsed.stages) ? parsed.stages : [];
  const normalized: RunPlanStageInput[] = stages
    .slice(0, maxStages)
    .map((stage) => (stage && typeof stage === "object" ? stage as Record<string, unknown> : null))
    .filter((stage): stage is Record<string, unknown> => Boolean(stage))
    .map((stage) => ({
      title: typeof stage.title === "string" ? stage.title.trim() : "",
      goal: typeof stage.goal === "string" ? stage.goal.trim() : "",
      checkpointIntent:
        typeof stage.checkpointIntent === "string"
          ? stage.checkpointIntent.trim()
          : "",
    }))
    .filter((stage) => stage.title && stage.goal && stage.checkpointIntent);
  if (normalized.length === 0 || stages.length > maxStages) {
    throw new Error("Codex returned an invalid stage plan");
  }
  return { stages: normalized };
}

function extractJsonObject(output: string): string {
  const fenced = output.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1] ?? output;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Stage plan output did not contain JSON");
  }
  return candidate.slice(start, end + 1);
}

export function parseCodexEventLine(line: string, parsed: ParsedEvents): void {
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }

  if (event.type === "thread.started" && typeof event.thread_id === "string") {
    parsed.threadId = event.thread_id;
  }

  if (event.type === "item.completed" && event.item && typeof event.item === "object") {
    const item = event.item as Record<string, unknown>;
    if (item.type === "agent_message" && typeof item.text === "string") {
      parsed.messages.push(item.text);
    }
  }

  if (event.type === "turn.completed" && event.usage && typeof event.usage === "object") {
    const usage = event.usage as Record<string, unknown>;
    parsed.usage = {
      ...(typeof usage.input_tokens === "number"
        ? { inputTokens: usage.input_tokens }
        : {}),
      ...(typeof usage.cached_input_tokens === "number"
        ? { cachedInputTokens: usage.cached_input_tokens }
        : {}),
      ...(typeof usage.output_tokens === "number"
        ? { outputTokens: usage.output_tokens }
        : {}),
    };
  }

  if (event.type === "error") {
    const message =
      typeof event.message === "string"
        ? event.message
        : typeof event.error === "string"
          ? event.error
          : "Codex reported an unknown error";
    parsed.errors.push(message);
  }
}

export function parseCodexRuntimeEvent(line: string): RunnerRuntimeEvent | null {
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (event.type === "thread.started" && typeof event.thread_id === "string") {
    return {
      type: "orchestration",
      status: "completed",
      metadata: { runtimeType: event.type, threadId: event.thread_id },
    };
  }

  if (event.type === "item.started" || event.type === "item.completed") {
    const item =
      event.item && typeof event.item === "object"
        ? (event.item as Record<string, unknown>)
        : {};
    const itemType = typeof item.type === "string" ? item.type : "unknown";
    const base = {
      runtimeType: event.type,
      itemType,
      id: typeof item.id === "string" ? item.id : null,
    };
    if (/command|tool|exec|shell/.test(itemType)) {
      return {
        type: "command_execution",
        status: event.type === "item.started" ? "started" : "completed",
        metadata: {
          ...base,
          command:
            typeof item.command === "string"
              ? item.command
              : typeof item.name === "string"
                ? item.name
                : null,
        },
      };
    }
    if (itemType === "agent_message") {
      return {
        type: "model_activity",
        status: "completed",
        metadata: {
          ...base,
          summary: typeof item.text === "string" ? item.text : null,
        },
      };
    }
    return {
      type: "model_activity",
      status: event.type === "item.started" ? "started" : "completed",
      metadata: base,
    };
  }

  if (event.type === "turn.completed" && event.usage && typeof event.usage === "object") {
    const usage = event.usage as Record<string, unknown>;
    return {
      type: "model_activity",
      status: "completed",
      metadata: { runtimeType: event.type },
      usage: {
        ...(typeof usage.input_tokens === "number"
          ? { inputTokens: usage.input_tokens }
          : {}),
        ...(typeof usage.cached_input_tokens === "number"
          ? { cachedInputTokens: usage.cached_input_tokens }
          : {}),
        ...(typeof usage.output_tokens === "number"
          ? { outputTokens: usage.output_tokens }
          : {}),
      },
    };
  }

  if (event.type === "error") {
    const message =
      typeof event.message === "string"
        ? event.message
        : typeof event.error === "string"
          ? event.error
          : "Codex reported an unknown error";
    return {
      type: "orchestration",
      status: "failed",
      metadata: { runtimeType: event.type },
      error: message,
    };
  }

  if (typeof event.type === "string") {
    return {
      type: "model_activity",
      status: "unavailable",
      metadata: { runtimeType: event.type },
    };
  }
  return null;
}

export class CodexRunner implements AgentRunner {
  private readonly active = new Map<
    string,
    {
      child: ChildProcess;
      cancelled: boolean;
      timedOut: boolean;
      outputExceeded: boolean;
      settled: Promise<void>;
      forceKillTimer: NodeJS.Timeout | null;
    }
  >();

  constructor(private readonly config: AppConfig) {}

  async isAvailable(): Promise<boolean> {
    try {
      await execFileAsync(this.config.codexBin, ["--version"], {
        timeout: 5_000,
        env: this.childEnvironment(),
      });
      return true;
    } catch {
      return false;
    }
  }

  async cancel(agentId: string): Promise<boolean> {
    const active = this.active.get(agentId);
    if (!active) {
      return false;
    }
    active.cancelled = true;
    this.terminate(active);
    await active.settled;
    return true;
  }

  async plan(request: RunnerPlanRequest): Promise<RunnerPlanResult> {
    const result = await this.run({
      agentId: request.agentId,
      workspacePath: request.workspacePath,
      prompt: buildStagePlanPrompt(request),
      threadId: null,
    });
    return parseStagePlanOutput(result.output, request.maxStages);
  }

  async run(request: RunnerRequest): Promise<RunnerResult> {
    if (this.active.has(request.agentId)) {
      throw new Error("Agent already has an active Codex process");
    }

    const args = buildCodexArgs(request, this.config.codexSandboxMode);
    const child = spawn(this.config.codexBin, args, {
      cwd: request.workspacePath,
      env: this.childEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const settled = new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.once("error", () => resolve());
    });
    const active = {
      child,
      cancelled: false,
      timedOut: false,
      outputExceeded: false,
      settled,
      forceKillTimer: null as NodeJS.Timeout | null,
    };
    this.active.set(request.agentId, active);

    const parsed: ParsedEvents = {
      messages: [],
      threadId: request.threadId,
      usage: null,
      errors: [],
    };
    let stdout = "";
    let stderr = "";
    let totalBytes = 0;
    let eventWrites = Promise.resolve();
    let notifiedThreadId = request.threadId;
    const publishEvent = (event: RunnerRuntimeEvent | null) => {
      if (!event || !request.onEvent) return;
      eventWrites = eventWrites
        .then(() => request.onEvent ? request.onEvent(event) : undefined)
        .catch(() => undefined);
    };

    const consume = (chunk: Buffer, target: "stdout" | "stderr") => {
      totalBytes += chunk.byteLength;
      if (totalBytes > this.config.codexMaxOutputBytes) {
        active.outputExceeded = true;
        this.terminate(active);
        return;
      }
      if (target === "stdout") {
        stdout += chunk.toString("utf8");
        const lines = stdout.split(/\r?\n/);
        stdout = lines.pop() ?? "";
        for (const line of lines) {
          parseCodexEventLine(line, parsed);
          publishEvent(parseCodexRuntimeEvent(line));
          if (parsed.threadId && parsed.threadId !== notifiedThreadId) {
            notifiedThreadId = parsed.threadId;
            void request.onThreadId?.(parsed.threadId);
          }
        }
      } else {
        stderr += chunk.toString("utf8");
        if (stderr.length > 16_384) {
          stderr = stderr.slice(-16_384);
        }
      }
    };

    child.stdout.on("data", (chunk: Buffer) => consume(chunk, "stdout"));
    child.stderr.on("data", (chunk: Buffer) => consume(chunk, "stderr"));

    const timeout = setTimeout(() => {
      active.timedOut = true;
      this.terminate(active);
    }, this.config.codexTimeoutMs);
    timeout.unref();

    try {
      const exitCode = await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? 1));
      });
      if (stdout.trim()) {
        parseCodexEventLine(stdout.trim(), parsed);
        publishEvent(parseCodexRuntimeEvent(stdout.trim()));
        if (parsed.threadId && parsed.threadId !== notifiedThreadId) {
          notifiedThreadId = parsed.threadId;
          await request.onThreadId?.(parsed.threadId);
        }
      }
      await eventWrites;
      if (active.cancelled) {
        throw new RunCancelledError();
      }
      if (active.timedOut) {
        throw new Error("Codex timed out after " + this.config.codexTimeoutMs + " ms");
      }
      if (active.outputExceeded) {
        throw new Error("Codex output exceeded CODEX_MAX_OUTPUT_BYTES");
      }
      if (exitCode !== 0) {
        const detail = parsed.errors.at(-1) ?? stderr.trim() ?? "No error detail";
        throw new Error("Codex exited with code " + exitCode + ": " + detail);
      }
      const output = parsed.messages.at(-1)?.trim();
      if (!output) {
        throw new Error("Codex completed without an agent message");
      }
      return {
        output,
        threadId: parsed.threadId,
        usage: parsed.usage,
      };
    } finally {
      clearTimeout(timeout);
      if (active.forceKillTimer) clearTimeout(active.forceKillTimer);
      this.active.delete(request.agentId);
    }
  }

  private terminate(active: {
    child: ChildProcess;
    forceKillTimer: NodeJS.Timeout | null;
  }): void {
    if (active.child.exitCode !== null || active.child.signalCode !== null) return;
    active.child.kill("SIGTERM");
    if (!active.forceKillTimer) {
      active.forceKillTimer = setTimeout(() => active.child.kill("SIGKILL"), 3_000);
      active.forceKillTimer.unref();
    }
  }

  private childEnvironment(): NodeJS.ProcessEnv {
    const inheritedNames = [
      "PATH",
      "HOME",
      "TMPDIR",
      "LANG",
      "LC_ALL",
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "NO_PROXY",
      "NODE_EXTRA_CA_CERTS",
      "TERM",
    ] as const;
    const environment: NodeJS.ProcessEnv = {
      CODEX_HOME: this.config.codexHome,
      ARK_API_KEY: this.config.arkApiKey,
      NO_COLOR: "1",
    };
    for (const name of inheritedNames) {
      if (process.env[name] !== undefined) environment[name] = process.env[name];
    }
    return environment;
  }
}

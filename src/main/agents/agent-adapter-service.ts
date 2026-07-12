import { spawn, type ChildProcess } from "node:child_process";
import type { AgentProfile } from "../../shared/types";
import type { JsonStore } from "../store/json-store";

export interface AgentRunInput {
  runId: string;
  nodeId: string;
  profile: AgentProfile;
  prompt: string;
  cwd: string;
  timeoutSec: number;
  env?: Record<string, string>;
  onEvent: (event: { type: "stdout" | "stderr" | "message"; chunk: string }) => void;
}

export interface AgentRunResult {
  exitCode: number | null;
  processStatus: "completed" | "failed" | "canceled" | "timed_out";
  outputText: string;
  errorText?: string;
  agentReportedOutcome: "success" | "partial" | "blocked" | "failed" | "unknown";
  summary?: string;
}

export class AgentAdapterService {
  private readonly sessions = new Map<string, { runId: string; nodeId: string; child?: ChildProcess; canceled: boolean }>();

  constructor(private readonly store: JsonStore) {}

  async listProfiles() {
    const data = await this.store.load();
    return data.agentProfiles;
  }

  async detectAgents() {
    const profiles = await this.listProfiles();
    return Promise.all(
      profiles.map(async (profile) => ({
        profile,
        installed: profile.type === "fake" ? true : await commandExists(profile.commandPath),
        modes: profile.supportedModes
      }))
    );
  }

  async runAgent(input: AgentRunInput): Promise<AgentRunResult> {
    const sessionId = `${input.runId}:${input.nodeId}:${Date.now()}`;
    this.sessions.set(sessionId, { runId: input.runId, nodeId: input.nodeId, canceled: false });
    if (input.profile.type === "fake") {
      try {
        return await this.runFakeAgent(input, sessionId);
      } finally {
        this.sessions.delete(sessionId);
      }
    }
    try {
      return await this.runExternalAgent(input, sessionId);
    } finally {
      this.sessions.delete(sessionId);
    }
  }

  async stopRun(runId: string, reason = "canceled") {
    await Promise.all(
      [...this.sessions.entries()]
        .filter(([, session]) => session.runId === runId)
        .map(async ([, session]) => {
          session.canceled = true;
          if (session.child?.pid) await killProcessTree(session.child.pid, reason);
        })
    );
  }

  private async runFakeAgent(input: AgentRunInput, sessionId: string): Promise<AgentRunResult> {
    const lines = [
      `Harness context: run=${input.runId} node=${input.nodeId}`,
      `Prompt received: ${input.prompt}`,
      "Thinking through the local workflow...",
      "Generated a prototype plan and handed off to verification."
    ];
    for (const line of lines) {
      if (this.sessions.get(sessionId)?.canceled) {
        return { exitCode: null, processStatus: "canceled", outputText: lines.join("\n"), agentReportedOutcome: "unknown" };
      }
      input.onEvent({ type: "stdout", chunk: `${line}\n` });
      await delay(180);
    }
    return {
      exitCode: 0,
      processStatus: "completed",
      outputText: lines.join("\n"),
      agentReportedOutcome: "success",
      summary: "Fake agent completed successfully and reported through the Harness protocol."
    };
  }

  private async runExternalAgent(input: AgentRunInput, sessionId: string): Promise<AgentRunResult> {
    const prompt = withHarnessInstructions(input.prompt, input.runId, input.nodeId);
    const args =
      input.profile.type === "codex"
        ? ["exec", prompt, ...input.profile.defaultArgs]
        : input.profile.type === "generic" && !input.prompt
          ? input.profile.defaultArgs
          : [...input.profile.defaultArgs, prompt];
    return runProcess(input.profile.commandPath, args, input.cwd, input.timeoutSec, withSafeEnv(input), input.onEvent, (child) => {
      const session = this.sessions.get(sessionId);
      if (session) session.child = child;
    });
  }
}

function withHarnessInstructions(prompt: string, runId: string, nodeId: string) {
  return `${prompt}

You are running inside Any Harness.
When finished, report your outcome with:
  harness done --outcome success|partial|blocked|failed --summary "..."
Run ID: ${runId}
Node ID: ${nodeId}`;
}

function runProcess(
  command: string,
  args: string[],
  cwd: string,
  timeoutSec: number,
  env: Record<string, string>,
  onEvent: AgentRunInput["onEvent"],
  onChild: (child: ChildProcess) => void
): Promise<AgentRunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let canceled = false;
    onEvent({ type: "message", chunk: `Starting ${command} ${args.map(redactValue).join(" ")}\n` });
    const child = spawn(command, args, { cwd, shell: false, env, detached: process.platform !== "win32" });
    onChild(child);
    const timeout = setTimeout(() => {
      timedOut = true;
      if (child.pid) void killProcessTree(child.pid, "timeout");
    }, timeoutSec * 1000);
    child.stdout.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      stdout += chunk;
      onEvent({ type: "stdout", chunk });
    });
    child.stderr.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      stderr += chunk;
      onEvent({ type: "stderr", chunk });
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      resolve({ exitCode: null, processStatus: "failed", outputText: stdout, errorText: error.message, agentReportedOutcome: "unknown" });
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      resolve({
        exitCode: code,
        processStatus: canceled ? "canceled" : timedOut ? "timed_out" : code === 0 ? "completed" : "failed",
        outputText: stdout,
        errorText: stderr,
        agentReportedOutcome: "unknown"
      });
    });
    child.on("exit", (_code, signal) => {
      if (signal) canceled = signal === "SIGTERM" || signal === "SIGKILL";
    });
  });
}

function commandExists(command: string) {
  return new Promise<boolean>((resolve) => {
    const probe = spawn(process.platform === "win32" ? "where" : "which", [command], { shell: false });
    probe.on("close", (code) => resolve(code === 0));
    probe.on("error", () => resolve(false));
  });
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withSafeEnv(input: AgentRunInput) {
  const allowedKeys = new Set(["PATH", "Path", "HOME", "USERPROFILE", "TEMP", "TMP", "SystemRoot", "ComSpec", "APPDATA", "LOCALAPPDATA"]);
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value && allowedKeys.has(key)) safe[key] = value;
  }
  for (const [key, value] of Object.entries(input.profile.defaultEnv ?? {})) safe[key] = value;
  for (const [key, value] of Object.entries(input.env ?? {})) safe[key] = value;
  return safe;
}

function redactValue(value: string) {
  if (/token|secret|password|key/i.test(value)) return "[REDACTED]";
  return value;
}

function killProcessTree(pid: number, reason: string) {
  return new Promise<void>((resolve) => {
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { shell: false });
      killer.on("close", () => resolve());
      killer.on("error", () => resolve());
      return;
    }
    try {
      process.kill(-pid, "SIGTERM");
      setTimeout(() => {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // Already gone.
        }
        resolve();
      }, 1200);
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Already gone.
      }
      resolve();
    }
    void reason;
  });
}

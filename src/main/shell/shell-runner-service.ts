import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type { ShellRunInput, ShellRunResult } from "./core/types";

export type { ShellRunEvent, ShellRunInput, ShellRunResult } from "./core/types";

export class ShellRunnerService {
  private readonly sessions = new Map<string, { runId: string; nodeId: string; executionId: string; child?: ChildProcess; canceled: boolean }>();

  async run(input: ShellRunInput): Promise<ShellRunResult> {
    const sessionId = `shell-${randomUUID()}`;
    this.sessions.set(sessionId, { runId: input.runId, nodeId: input.nodeId, executionId: input.executionId, canceled: false });
    try {
      return await runProcess(sessionId, input, (child) => {
        const session = this.sessions.get(sessionId);
        if (session) session.child = child;
      }, () => Boolean(this.sessions.get(sessionId)?.canceled));
    } finally {
      this.sessions.delete(sessionId);
    }
  }

  async stopExecution(executionId: string, reason = "canceled") {
    await this.stopSessions((session) => session.executionId === executionId, reason);
  }

  async stopRun(runId: string, reason = "canceled") {
    await this.stopSessions((session) => session.runId === runId, reason);
  }

  private async stopSessions(predicate: (session: { runId: string; nodeId: string; executionId: string }) => boolean, reason: string) {
    await Promise.all([...this.sessions.values()].filter(predicate).map(async (session) => {
      session.canceled = true;
      if (session.child?.pid) await killProcessTree(session.child.pid, reason);
    }));
  }
}

function runProcess(sessionId: string, input: ShellRunInput, onChild: (child: ChildProcess) => void, isCanceled: () => boolean): Promise<ShellRunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const maxOutputBytes = input.maxOutputBytes ?? 256_000;
    const successExitCodes = input.successExitCodes?.length ? input.successExitCodes : [0];
    const invocation = resolveShellInvocation(input);
    const child = spawn(invocation.command, invocation.args, { cwd: input.cwd, shell: false, env: buildEnv(input.env), detached: process.platform !== "win32" });
    onChild(child);
    input.onEvent({ type: "started", sessionId, pid: child.pid, command: input.command, args: input.args.map(redactValue), cwd: input.cwd });
    if (input.stdin !== undefined) {
      child.stdin.on("error", () => undefined);
      child.stdin.write(input.stdin);
      child.stdin.end();
    }
    const timeout = setTimeout(() => {
      timedOut = true;
      if (child.pid) void killProcessTree(child.pid, "timeout");
    }, input.timeoutSec * 1000);
    child.stdout.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      stdout = truncate(stdout + chunk, maxOutputBytes);
      input.onEvent({ type: "stdout", sessionId, chunk });
    });
    child.stderr.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      stderr = truncate(stderr + chunk, maxOutputBytes);
      input.onEvent({ type: "stderr", sessionId, chunk });
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      const result = { sessionId, exitCode: null, processStatus: "failed" as const, stdout, stderr: error.message };
      input.onEvent({ type: "exited", sessionId, exitCode: null, processStatus: result.processStatus });
      resolve(result);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      const processStatus = isCanceled() ? "canceled" : timedOut ? "timed_out" : code !== null && successExitCodes.includes(code) ? "completed" : "failed";
      input.onEvent({ type: "exited", sessionId, exitCode: code, processStatus });
      resolve({ sessionId, exitCode: code, processStatus, stdout, stderr });
    });
  });
}

export function resolveShellInvocation(input: Pick<ShellRunInput, "command" | "args" | "shell">): { command: string; args: string[] } {
  if (input.shell === "bash") {
    return { command: process.platform === "win32" ? "bash.exe" : "bash", args: ["-c", "exec \"$0\" \"$@\"", input.command, ...input.args] };
  }
  if (input.shell === "git-bash") {
    return { command: gitBashExecutable(), args: ["-c", "exec \"$0\" \"$@\"", input.command, ...input.args] };
  }
  if (input.shell === "cmd") {
    return { command: process.platform === "win32" ? "cmd.exe" : "cmd", args: ["/d", "/s", "/c", input.command, ...input.args] };
  }
  if (input.shell === "powershell") {
    const commandLine = [input.command, ...input.args].map(powerShellLiteral).join(" ");
    return {
      command: process.platform === "win32" ? "powershell.exe" : "pwsh",
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `& ${commandLine}`]
    };
  }
  return { command: input.command, args: input.args };
}

function gitBashExecutable() {
  if (process.platform !== "win32") return "bash";
  const roots = [process.env.ProgramW6432, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
    .filter((value): value is string => Boolean(value));
  const candidates = roots.flatMap((root) => root === process.env.LOCALAPPDATA
    ? [path.join(root, "Programs", "Git", "bin", "bash.exe")]
    : [path.join(root, "Git", "bin", "bash.exe")]);
  return candidates.find(existsSync) ?? "bash.exe";
}

function powerShellLiteral(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

function buildEnv(extraEnv: Record<string, string> | undefined) {
  const allowed = new Set(["PATH", "Path", "HOME", "USERPROFILE", "TEMP", "TMP", "SystemRoot", "ComSpec", "APPDATA", "LOCALAPPDATA"]);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value && allowed.has(key)) env[key] = value;
  }
  return { ...env, ...(extraEnv ?? {}) };
}

function truncate(value: string, maxBytes: number) {
  const buffer = Buffer.from(value, "utf8");
  if (buffer.length <= maxBytes) return value;
  const marker = Buffer.from("\n[output truncated]\n", "utf8");
  const available = Math.max(0, maxBytes - marker.length);
  const tail = buffer.subarray(buffer.length - available).toString("utf8").replace(/^\uFFFD+/, "");
  return `${tail}${marker.toString("utf8")}`;
}

function redactValue(value: string) {
  return /token|secret|password|key/i.test(value) ? "[REDACTED]" : value;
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

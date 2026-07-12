import { spawn, type ChildProcess } from "node:child_process";

export interface ShellRunInput {
  runId: string;
  nodeId: string;
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  timeoutSec: number;
  maxOutputBytes?: number;
  onEvent: (event: { type: "stdout" | "stderr" | "message"; chunk: string }) => void;
}

export interface ShellRunResult {
  exitCode: number | null;
  processStatus: "completed" | "failed" | "canceled" | "timed_out";
  stdout: string;
  stderr: string;
}

export class ShellRunnerService {
  private readonly sessions = new Map<string, { runId: string; nodeId: string; child?: ChildProcess; canceled: boolean }>();

  async run(input: ShellRunInput): Promise<ShellRunResult> {
    const sessionId = `${input.runId}:${input.nodeId}:${Date.now()}`;
    this.sessions.set(sessionId, { runId: input.runId, nodeId: input.nodeId, canceled: false });
    try {
      return await runProcess(input, (child) => {
        const session = this.sessions.get(sessionId);
        if (session) session.child = child;
      }, () => Boolean(this.sessions.get(sessionId)?.canceled));
    } finally {
      this.sessions.delete(sessionId);
    }
  }

  async stopRun(runId: string, reason = "canceled") {
    await Promise.all(
      [...this.sessions.values()]
        .filter((session) => session.runId === runId)
        .map(async (session) => {
          session.canceled = true;
          if (session.child?.pid) await killProcessTree(session.child.pid, reason);
        })
    );
  }
}

function runProcess(input: ShellRunInput, onChild: (child: ChildProcess) => void, isCanceled: () => boolean): Promise<ShellRunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const maxOutputBytes = input.maxOutputBytes ?? 256_000;
    input.onEvent({ type: "message", chunk: `Starting shell command: ${input.command} ${input.args.map(redactValue).join(" ")}\n` });
    const child = spawn(input.command, input.args, { cwd: input.cwd, shell: false, env: buildEnv(input.env), detached: process.platform !== "win32" });
    onChild(child);
    const timeout = setTimeout(() => {
      timedOut = true;
      if (child.pid) void killProcessTree(child.pid, "timeout");
    }, input.timeoutSec * 1000);
    child.stdout.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      stdout = truncate(stdout + chunk, maxOutputBytes);
      input.onEvent({ type: "stdout", chunk });
    });
    child.stderr.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      stderr = truncate(stderr + chunk, maxOutputBytes);
      input.onEvent({ type: "stderr", chunk });
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      resolve({ exitCode: null, processStatus: "failed", stdout, stderr: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      resolve({ exitCode: code, processStatus: isCanceled() ? "canceled" : timedOut ? "timed_out" : code === 0 ? "completed" : "failed", stdout, stderr });
    });
  });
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
  return Buffer.byteLength(value, "utf8") > maxBytes ? `${value.slice(-maxBytes)}\n[output truncated]\n` : value;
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

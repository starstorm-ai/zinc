import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type { AgentProfile } from "../../../../shared/types";

export interface CodexTransportStartOptions {
  profile: AgentProfile;
  cwd: string;
  env: Record<string, string>;
}

export interface CodexAppServerTransport {
  start(options: CodexTransportStartOptions): Promise<void>;
  send(message: unknown): void;
  close(): Promise<void>;
  onMessage(listener: (message: unknown) => void): () => void;
  onDiagnostic(listener: (message: string) => void): () => void;
  onExit(listener: (error?: Error) => void): () => void;
}

export class StdioCodexAppServerTransport implements CodexAppServerTransport {
  private child?: ChildProcessWithoutNullStreams;
  private lines?: readline.Interface;
  private readonly messageListeners = new Set<(message: unknown) => void>();
  private readonly diagnosticListeners = new Set<(message: string) => void>();
  private readonly exitListeners = new Set<(error?: Error) => void>();
  private closing = false;

  async start({ profile, cwd, env }: CodexTransportStartOptions) {
    if (this.child) throw new Error("Codex App Server transport is already started.");
    const child = spawn(profile.commandPath, ["app-server", "--listen", "stdio://", ...profile.appServerArgs], {
      cwd,
      env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.child = child;
    this.lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.lines.on("line", (line) => this.parseLine(line));
    child.stderr.on("data", (buffer: Buffer) => this.emitDiagnostic(buffer.toString()));
    child.on("error", (error) => this.emitExit(error));
    child.on("close", (code, signal) => {
      if (this.closing) this.emitExit();
      else this.emitExit(new Error(`Codex App Server exited unexpectedly (code=${String(code)}, signal=${String(signal)}).`));
    });
  }

  send(message: unknown) {
    if (!this.child?.stdin.writable) throw new Error("Codex App Server stdin is not writable.");
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async close() {
    const child = this.child;
    if (!child) return;
    this.closing = true;
    this.lines?.close();
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) await terminateProcess(child);
  }

  onMessage(listener: (message: unknown) => void) {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onDiagnostic(listener: (message: string) => void) {
    this.diagnosticListeners.add(listener);
    return () => this.diagnosticListeners.delete(listener);
  }

  onExit(listener: (error?: Error) => void) {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  private parseLine(line: string) {
    if (!line.trim()) return;
    try {
      const message = JSON.parse(line) as unknown;
      for (const listener of this.messageListeners) listener(message);
    } catch (error) {
      this.emitDiagnostic(`Invalid JSONL from Codex App Server: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private emitDiagnostic(message: string) {
    for (const listener of this.diagnosticListeners) listener(message);
  }

  private emitExit(error?: Error) {
    for (const listener of this.exitListeners) listener(error);
  }
}

function terminateProcess(child: ChildProcessWithoutNullStreams) {
  return new Promise<void>((resolve) => {
    const pid = child.pid;
    let settled = false;
    let forceTimer: NodeJS.Timeout;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceTimer);
      resolve();
    };
    child.once("close", finish);
    try {
      if (process.platform === "win32") child.kill("SIGTERM");
      else if (pid !== undefined) process.kill(-pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
    forceTimer = setTimeout(() => {
      try {
        if (process.platform === "win32") child.kill("SIGKILL");
        else if (pid !== undefined) process.kill(-pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      finish();
    }, 1000);
  });
}

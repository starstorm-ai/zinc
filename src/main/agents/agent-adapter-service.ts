import { spawn } from "node:child_process";
import type { AgentProfile } from "../../shared/types";
import type { JsonStore } from "../store/json-store";

export interface AgentRunInput {
  runId: string;
  nodeId: string;
  profile: AgentProfile;
  prompt: string;
  cwd: string;
  timeoutSec: number;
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
    if (input.profile.type === "fake") {
      return this.runFakeAgent(input);
    }
    return this.runExternalAgent(input);
  }

  private async runFakeAgent(input: AgentRunInput): Promise<AgentRunResult> {
    const lines = [
      `Harness context: run=${input.runId} node=${input.nodeId}`,
      `Prompt received: ${input.prompt}`,
      "Thinking through the local workflow...",
      "Generated a prototype plan and handed off to verification."
    ];
    for (const line of lines) {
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

  private async runExternalAgent(input: AgentRunInput): Promise<AgentRunResult> {
    const prompt = withHarnessInstructions(input.prompt, input.runId, input.nodeId);
    const args =
      input.profile.type === "codex"
        ? ["exec", prompt, ...input.profile.defaultArgs]
        : input.profile.type === "generic" && !input.prompt
          ? input.profile.defaultArgs
          : [...input.profile.defaultArgs, prompt];
    return runProcess(input.profile.commandPath, args, input.cwd, input.timeoutSec, input.onEvent);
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
  onEvent: AgentRunInput["onEvent"]
): Promise<AgentRunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn(command, args, { cwd, shell: false, env: process.env });
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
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
        processStatus: timedOut ? "timed_out" : code === 0 ? "completed" : "failed",
        outputText: stdout,
        errorText: stderr,
        agentReportedOutcome: "unknown"
      });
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

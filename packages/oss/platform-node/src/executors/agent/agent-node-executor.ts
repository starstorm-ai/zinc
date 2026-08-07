import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { JsonValue } from "@any-harness/core";
import { BUILTIN_NODE_KINDS } from "@any-harness/node-schema";
import type { NodeExecutionContext, NodeExecutor, NodeOutcome } from "@any-harness/execution-engine";
import type { AgentProfile, AgentResultContract } from "@any-harness/sdk/api";
import type { AgentSkillInput } from "../../agent/core/connector";
import type { AgentServicePort } from "../../ports";

interface AgentNodeInput {
  systemPrompt?: string;
  prompt?: string;
  cwd: string;
  skills?: string[];
  mcp?: Record<string, JsonValue>;
}

const runtimeMcpServerName = "any-harness-runtime";

export class AgentNodeExecutor implements NodeExecutor {
  readonly nodeKinds = [BUILTIN_NODE_KINDS.agent] as const;

  constructor(private readonly agents: AgentServicePort) {}

  async execute(context: NodeExecutionContext): Promise<NodeOutcome> {
    const input = context.input as unknown as AgentNodeInput;
    const profileId = String(context.node.config.agentProfileId ?? "");
    const storedProfile = (await this.agents.listProfiles()).find((item) => item.id === profileId);
    if (!storedProfile) return failure("AGENT_PROFILE_NOT_FOUND", `Agent profile not found: ${profileId}`, false);
    if (!input.prompt?.trim() && !input.systemPrompt?.trim()) {
      return failure("AGENT_PROMPT_REQUIRED", "Resolved Agent input.prompt or input.systemPrompt is required", false);
    }
    if (!input.cwd?.trim()) return failure("AGENT_CWD_REQUIRED", "Resolved Agent input.cwd is required", false);

    let profile: AgentProfile;
    let skills: AgentSkillInput[];
    let mcpServers: Record<string, JsonValue>;
    try {
      profile = profileWithNodeAccess(storedProfile, context.node.config.permissions);
      skills = await resolveSkills(input.cwd, input.skills ?? []);
      mcpServers = validateMcpServers(input.mcp ?? {});
    } catch (error) {
      if (error instanceof AgentInputError) return failure(error.code, error.message, false);
      throw error;
    }

    const executionMode = String(context.node.config.executionMode ?? "oneshot") as "oneshot" | "interactive";
    if (!profile.supportedModes.includes(executionMode)) return failure("AGENT_MODE_UNSUPPORTED", `Agent profile ${profile.id} does not support ${executionMode}`, false);

    const resultConfig = (context.node.config.result as Record<string, unknown> | undefined) ?? {};
    const mode = String(resultConfig.mode ?? "structuredRequired");
    const resultContract: AgentResultContract = {
      submission: mode === "textOnly" ? "disabled" : mode === "structuredOptional" ? "optional" : "required",
      resultSchema: context.node.io.outputSchema,
      maxBytes: 256_000,
      allowRevisions: true,
      evidence: { artifacts: true, metrics: true, issues: true }
    };
    let eventWrites = Promise.resolve();
    const runtime = await this.agents.runTurn({
      runId: context.runId,
      nodeId: context.node.id,
      executionId: context.attemptId,
      attempt: context.attempt,
      profile,
      systemPrompt: input.systemPrompt,
      prompt: input.prompt ?? "",
      threadId: context.snapshot.run.agentThreadIds?.[context.node.id]
        ?? (context.snapshot.run.startNodeId === context.node.id ? context.snapshot.run.agentThreadId : undefined),
      skills,
      mcpServers,
      cwd: input.cwd,
      timeoutSec: Math.max(1, Math.ceil((context.node.timeout?.durationMs ?? context.snapshot.workflow.settings.defaultTimeoutMs) / 1000)),
      env: undefined,
      resultContract,
      onEvent: (event) => { eventWrites = eventWrites.then(() => context.emit(agentEventName(event.type), toJson(event))); }
    });
    await eventWrites;

    if (runtime.processStatus === "canceled") {
      return {
        status: "canceled",
        outlets: [],
        agentReport: reportMetadata("failure", runtime.errorText || "Agent canceled", runtime.processStatus, false)
      };
    }
    if (runtime.processStatus !== "completed") {
      const code = runtime.processStatus === "timed_out" ? "AGENT_TIMEOUT" : "AGENT_PROCESS_FAILED";
      return failure(code, runtime.errorText || `Agent exited with ${runtime.processStatus}`, true, runtime);
    }
    if (resultContract.submission === "required" && !runtime.structuredResult) {
      const rejection = runtime.structuredResultDiagnostics?.lastRejection;
      return failure(rejection?.code ?? "AGENT_RESULT_MISSING", rejection?.message ?? "Agent completed without a valid Runtime MCP result.", true, runtime);
    }

    if (!runtime.structuredResult) {
      return {
        status: "succeeded",
        output: runtime.outputText,
        outlets: ["success"],
        agentReport: reportMetadata("unknown", runtime.outputText || "Agent completed.", runtime.processStatus, false)
      };
    }

    const report = runtime.structuredResult;
    const reportStatus = report.status;
    const output = report.result as JsonValue | undefined;
    const agentReport = reportMetadata(reportStatus, report.summary, runtime.processStatus, true);
    await context.emit("agent.reported", { status: reportStatus, summary: report.summary, submissionId: report.submissionId });
    if (reportStatus === "pass") {
      return { status: "succeeded", output: output ?? null, outlets: ["success"], agentReport };
    }
    if (reportStatus === "blocked") {
      return { status: "waiting", output, reason: "agent_blocked", details: toJson(report.blocking), outlets: [], agentReport };
    }
    return {
      status: "failed",
      output,
      error: { code: `AGENT_REPORTED_${reportStatus.toUpperCase()}`, message: report.summary },
      retryable: true,
      outlets: ["failure"],
      agentReport
    };
  }

  cancelAttempt(attemptId: string, reason?: string) { return this.agents.stopExecution(attemptId, reason); }
  cancelRun(runId: string, reason?: string) { return this.agents.stopRun(runId, reason); }
}

class AgentInputError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AgentInputError";
  }
}

async function resolveSkills(cwd: string, directories: string[]): Promise<AgentSkillInput[]> {
  const result: AgentSkillInput[] = [];
  for (const configured of directories) {
    const directory = path.resolve(cwd, configured.trim());
    const skillFile = path.join(directory, "SKILL.md");
    try {
      if (!(await stat(directory)).isDirectory()) throw new Error("not a directory");
      const source = await readFile(skillFile, "utf8");
      result.push({ name: skillName(source) ?? path.basename(directory), path: skillFile });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new AgentInputError("AGENT_SKILL_NOT_FOUND", `Skill folder must contain a readable SKILL.md: ${directory} (${detail})`);
    }
  }
  return result;
}

function skillName(source: string) {
  const frontmatter = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source)?.[1];
  const value = frontmatter ? /^name:\s*["']?([^\r\n"']+)["']?\s*$/m.exec(frontmatter)?.[1]?.trim() : undefined;
  return value || undefined;
}

function validateMcpServers(value: Record<string, JsonValue>) {
  if (Object.prototype.hasOwnProperty.call(value, runtimeMcpServerName)) {
    throw new AgentInputError("AGENT_MCP_SERVER_RESERVED", `MCP server name ${runtimeMcpServerName} is reserved by the Agent runtime.`);
  }
  for (const [name, config] of Object.entries(value)) {
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new AgentInputError("AGENT_MCP_INVALID", `MCP server ${name} configuration must be a JSON object.`);
    }
  }
  return value;
}

function profileWithNodeAccess(profile: AgentProfile, value: unknown): AgentProfile {
  const access = value && typeof value === "object" && !Array.isArray(value)
    ? (value as { access?: unknown }).access
    : undefined;
  if (access === "project") return { ...profile, sandboxMode: "workspace-write", networkAccess: false };
  if (access === "full") return { ...profile, sandboxMode: "danger-full-access", networkAccess: true };
  throw new AgentInputError("AGENT_PERMISSIONS_REQUIRED", "Agent permissions must be Project only or Full access.");
}

function failure(code: string, message: string, retryable: boolean, runtime?: unknown): NodeOutcome {
  const processStatus = runtime && typeof runtime === "object" && "processStatus" in runtime
    ? String((runtime as { processStatus: unknown }).processStatus) as "completed" | "failed" | "canceled" | "timed_out"
    : undefined;
  return {
    status: "failed",
    error: { code, message },
    retryable,
    outlets: ["failure"],
    agentReport: reportMetadata("failure", message, processStatus, false)
  };
}

function reportMetadata(status: "pass" | "failure" | "partial" | "blocked" | "unknown", summary: string, processStatus: "completed" | "failed" | "canceled" | "timed_out" | undefined, structured: boolean) {
  return { status, summary, processStatus, structured };
}

function agentEventName(type: string) {
  return `agent.${type.replaceAll("_", ".")}`;
}

function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}

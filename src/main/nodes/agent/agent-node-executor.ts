import type { AgentResultContract } from "../../../shared/types";
import type { AgentRuntimeEvent } from "../../agents/schemas";
import type { AgentServicePort } from "../../ports";
import type { NodeExecutionContext, NodeExecutionOutcome, NodeExecutor } from "../core/node-executor";
import { renderNodeTemplate } from "../core/template-renderer";

interface AgentPromptConfig {
  template?: string;
  system?: string;
}

const defaultResultContract: AgentResultContract = {
  submission: "optional",
  maxBytes: 256_000,
  allowRevisions: true,
  evidence: { artifacts: true, metrics: true, issues: true }
};

export class AgentNodeExecutor implements NodeExecutor {
  readonly nodeTypes = ["agent"] as const;

  constructor(private readonly agents: AgentServicePort) {}

  async execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome> {
    const { node, snapshot } = context;
    const profileId = String(node.config.agentProfileId ?? "");
    const profile = (await this.agents.listProfiles()).find((item) => item.id === profileId);
    if (!profile) return failed("AGENT_PROFILE_NOT_FOUND", `Agent profile not found: ${profileId}`);

    const executionMode = String(node.config.executionMode ?? "oneshot") as "oneshot" | "interactive";
    if (!profile.supportedModes.includes(executionMode)) {
      return failed("AGENT_MODE_UNSUPPORTED", `Agent profile ${profile.id} does not support ${executionMode} mode`);
    }

    const promptConfig = (node.config.prompt as AgentPromptConfig | undefined) ?? {};
    if (!promptConfig.template?.trim()) return failed("AGENT_PROMPT_REQUIRED", "Agent node prompt.template is required");
    const resultContract = readResultContract(node.config.result);
    const prompt = buildPrompt(promptConfig, snapshot);

    let eventWrites = Promise.resolve();
    const result = await this.agents.runTurn({
      runId: context.runId,
      nodeId: node.id,
      executionId: context.executionId,
      attempt: context.attempt,
      profile,
      prompt,
      cwd: snapshot.run.workspaceRoot,
      timeoutSec: readTimeoutSec(node, snapshot.workflow.settings.defaultTimeoutSec),
      env: readEnv(node.config.env),
      resultContract,
      onEvent: (event) => {
        eventWrites = eventWrites.then(() => context.emit(agentRuntimeEventName(event), event));
      }
    });
    await eventWrites;

    if (result.processStatus === "canceled") return { status: "canceled", reason: result.errorText, partialOutput: result };
    if (result.processStatus !== "completed") {
      const code = result.processStatus === "timed_out" ? "AGENT_TIMEOUT" : "AGENT_PROCESS_FAILED";
      return { status: "failed", error: { code, message: result.errorText || `Agent exited with ${result.processStatus}` }, retryable: true, partialOutput: result };
    }
    if (resultContract.submission === "required" && !result.structuredResult) {
      const rejection = result.structuredResultDiagnostics?.lastRejection;
      return {
        status: "failed",
        error: rejection ?? { code: "AGENT_RESULT_REQUIRED", message: "Agent completed without a valid structured result." },
        retryable: true,
        partialOutput: result
      };
    }

    const reported = result.structuredResult;
    const output = {
      runtime: result,
      processStatus: result.processStatus,
      agentReportedOutcome: reported?.outcome ?? "unknown",
      summary: reported?.summary,
      result: reported?.output,
      outputText: result.outputText,
      evidence: result.evidence
    };
    await context.emit("agent.reported", {
      processStatus: result.processStatus,
      agentReportedOutcome: output.agentReportedOutcome,
      summary: output.summary,
      submissionId: reported?.submissionId
    });
    return { status: "succeeded", output };
  }

  cancelExecution(executionId: string, reason?: string) {
    return this.agents.stopExecution(executionId, reason);
  }

  cancelRun(runId: string, reason?: string) {
    return this.agents.stopRun(runId, reason);
  }
}

function failed(code: string, message: string): NodeExecutionOutcome {
  return { status: "failed", error: { code, message }, retryable: false };
}

function buildPrompt(config: AgentPromptConfig, snapshot: NodeExecutionContext["snapshot"]) {
  return [config.system?.trim(), renderNodeTemplate(config.template ?? "", snapshot).trim()].filter(Boolean).join("\n\n");
}

function readResultContract(value: unknown): AgentResultContract {
  const input = value && typeof value === "object" ? value as Partial<AgentResultContract> : {};
  const evidence: Partial<AgentResultContract["evidence"]> = input.evidence && typeof input.evidence === "object" ? input.evidence : {};
  return {
    submission: input.submission ?? defaultResultContract.submission,
    outputSchema: input.outputSchema,
    maxBytes: Number(input.maxBytes ?? defaultResultContract.maxBytes),
    allowRevisions: input.allowRevisions ?? defaultResultContract.allowRevisions,
    evidence: {
      artifacts: evidence.artifacts ?? defaultResultContract.evidence.artifacts,
      metrics: evidence.metrics ?? defaultResultContract.evidence.metrics,
      issues: evidence.issues ?? defaultResultContract.evidence.issues
    }
  };
}

function readTimeoutSec(node: NodeExecutionContext["node"], defaultTimeoutSec: number) {
  const budget = node.config.budget as { timeoutSec?: number } | undefined;
  return Number(node.timeoutSec ?? budget?.timeoutSec ?? defaultTimeoutSec);
}

function readEnv(value: unknown) {
  const result: Record<string, string> = {};
  const entries = Array.isArray(value) ? value as Array<{ name?: string; value?: string; inherit?: boolean }> : [];
  for (const entry of entries) {
    if (!entry.name) continue;
    if (entry.inherit && process.env[entry.name]) result[entry.name] = String(process.env[entry.name]);
    else if (entry.value !== undefined) result[entry.name] = entry.value;
  }
  return result;
}

function agentRuntimeEventName(event: AgentRuntimeEvent) {
  if (event.type === "protocol") return `agent.protocol.${event.method.replaceAll("/", ".")}`;
  if (event.type === "result_metric") return "agent.metric.created";
  if (event.type === "result_issue") return "agent.issue.created";
  if (event.type === "result_artifact") return "artifact.created";
  if (event.type === "result_submission") return `agent.result.${event.status}`;
  return `agent.${event.type.replaceAll("_", ".")}`;
}

import type { AgentResultContract, JsonSchema, JsonValue } from "../../../shared/types";
import type { AgentServicePort } from "../../ports";
import type { NodeExecutionContext, NodeExecutionOutcome, NodeExecutor } from "../core/node-executor";

interface AgentNodeInput {
  prompt: string;
  data?: JsonValue;
  workspace?: { root?: string; mode?: "readOnly" | "workspaceWrite" };
  metadata?: Record<string, JsonValue>;
}

interface AgentActionOutput {
  status: "pass" | "failure" | "partial" | "blocked";
  summary: string;
  result?: JsonValue;
  error?: { code: string; message: string; retryable: boolean };
  blocking?: { reason: string; requiredAction?: string };
  artifacts?: JsonValue[];
  runtime?: unknown;
}

export class AgentNodeExecutor implements NodeExecutor {
  readonly nodeTypes = ["agent"] as const;

  constructor(private readonly agents: AgentServicePort) {}

  async execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome<AgentActionOutput>> {
    const input = context.input as unknown as AgentNodeInput;
    const profileId = String(context.node.config.agentProfileId ?? "");
    const profile = (await this.agents.listProfiles()).find((item) => item.id === profileId);
    if (!profile) return failure("AGENT_PROFILE_NOT_FOUND", `Agent profile not found: ${profileId}`, false);
    if (!input.prompt?.trim()) return failure("AGENT_PROMPT_REQUIRED", "Resolved Agent input.prompt is required", false);

    const executionMode = String(context.node.config.executionMode ?? "oneshot") as "oneshot" | "interactive";
    if (!profile.supportedModes.includes(executionMode)) return failure("AGENT_MODE_UNSUPPORTED", `Agent profile ${profile.id} does not support ${executionMode}`, false);

    const resultConfig = (context.node.config.result as Record<string, unknown> | undefined) ?? {};
    const mode = String(resultConfig.mode ?? "structuredRequired");
    const resultContract: AgentResultContract = {
      submission: mode === "textOnly" ? "disabled" : mode === "structuredOptional" ? "optional" : "required",
      outputSchema: resultConfig.dataSchema as JsonSchema | undefined,
      maxBytes: 256_000,
      allowRevisions: true,
      evidence: { artifacts: true, metrics: true, issues: true }
    };
    let eventWrites = Promise.resolve();
    const runtime = await this.agents.runTurn({
      runId: context.runId,
      nodeId: context.node.id,
      executionId: context.executionId,
      attempt: context.attempt,
      profile,
      prompt: input.prompt,
      cwd: input.workspace?.root || context.snapshot.run.workspaceRoot,
      timeoutSec: context.node.timeoutSec ?? context.snapshot.workflow.settings.defaultTimeoutSec,
      env: undefined,
      resultContract,
      onEvent: (event) => { eventWrites = eventWrites.then(() => context.emit(agentEventName(event.type), event)); }
    });
    await eventWrites;

    if (runtime.processStatus === "canceled") {
      return { status: "canceled", output: systemFailure("AGENT_CANCELED", runtime.errorText || "Agent canceled", false, runtime), selectedOutlets: [] };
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
        output: { status: "pass", summary: runtime.outputText || "Agent completed.", result: runtime.outputText, runtime },
        selectedOutlets: ["success"]
      };
    }

    const report = runtime.structuredResult;
    const reportStatus = report.status;
    const output: AgentActionOutput = {
      status: reportStatus,
      summary: report.summary,
      result: report.result as JsonValue | undefined,
      error: report.error,
      blocking: report.blocking,
      artifacts: runtime.evidence?.artifactIds as JsonValue[] | undefined,
      runtime
    };
    const policy = (resultConfig.statusPolicy as { partial?: "success" | "failure"; blocked?: "wait" | "failure" } | undefined) ?? {};
    await context.emit("agent.reported", { status: reportStatus, summary: output.summary, submissionId: report.submissionId });
    if (reportStatus === "pass" || (reportStatus === "partial" && policy.partial === "success")) {
      return { status: "succeeded", output, selectedOutlets: ["success"] };
    }
    if (reportStatus === "blocked" && policy.blocked !== "failure") {
      return { status: "waiting", output, reason: "agent_blocked", details: output.blocking, selectedOutlets: [] };
    }
    return {
      status: "failed",
      output: { ...output, error: { code: `AGENT_REPORTED_${reportStatus.toUpperCase()}`, message: report.summary, retryable: reportStatus !== "blocked" } },
      error: { code: `AGENT_REPORTED_${reportStatus.toUpperCase()}`, message: report.summary },
      retryable: reportStatus !== "blocked",
      selectedOutlets: ["failure"]
    };
  }

  cancelExecution(executionId: string, reason?: string) { return this.agents.stopExecution(executionId, reason); }
  cancelRun(runId: string, reason?: string) { return this.agents.stopRun(runId, reason); }
}

function systemFailure(code: string, message: string, retryable: boolean, runtime?: unknown): AgentActionOutput {
  return { status: "failure", summary: message, error: { code, message, retryable }, runtime };
}

function failure(code: string, message: string, retryable: boolean, runtime?: unknown): NodeExecutionOutcome<AgentActionOutput> {
  return { status: "failed", output: systemFailure(code, message, retryable, runtime), error: { code, message }, retryable, selectedOutlets: ["failure"] };
}

function agentEventName(type: string) {
  return `agent.${type.replaceAll("_", ".")}`;
}

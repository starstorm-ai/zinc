import type { AgentResultContract, JsonValue } from "../../../shared/types";
import type { AgentServicePort } from "../../ports";
import type { NodeExecutionContext, NodeExecutionOutcome, NodeExecutor } from "../core/node-executor";

interface AgentNodeInput {
  prompt: string;
  cwd: string;
  metadata?: Record<string, JsonValue>;
}

export class AgentNodeExecutor implements NodeExecutor {
  readonly nodeTypes = ["agent"] as const;

  constructor(private readonly agents: AgentServicePort) {}

  async execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome<JsonValue>> {
    const input = context.input as unknown as AgentNodeInput;
    const profileId = String(context.node.config.agentProfileId ?? "");
    const profile = (await this.agents.listProfiles()).find((item) => item.id === profileId);
    if (!profile) return failure("AGENT_PROFILE_NOT_FOUND", `Agent profile not found: ${profileId}`, false);
    if (!input.prompt?.trim()) return failure("AGENT_PROMPT_REQUIRED", "Resolved Agent input.prompt is required", false);
    if (!input.cwd?.trim()) return failure("AGENT_CWD_REQUIRED", "Resolved Agent input.cwd is required", false);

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
      executionId: context.executionId,
      attempt: context.attempt,
      profile,
      prompt: input.prompt,
      cwd: input.cwd,
      timeoutSec: context.node.timeoutSec ?? context.snapshot.workflow.settings.defaultTimeoutSec,
      env: undefined,
      resultContract,
      onEvent: (event) => { eventWrites = eventWrites.then(() => context.emit(agentEventName(event.type), event)); }
    });
    await eventWrites;

    if (runtime.processStatus === "canceled") {
      return {
        status: "canceled",
        selectedOutlets: [],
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
        selectedOutlets: ["success"],
        agentReport: reportMetadata("unknown", runtime.outputText || "Agent completed.", runtime.processStatus, false)
      };
    }

    const report = runtime.structuredResult;
    const reportStatus = report.status;
    const output = report.result as JsonValue | undefined;
    const agentReport = reportMetadata(reportStatus, report.summary, runtime.processStatus, true);
    await context.emit("agent.reported", { status: reportStatus, summary: report.summary, submissionId: report.submissionId });
    if (reportStatus === "pass") {
      return { status: "succeeded", output: output ?? null, selectedOutlets: ["success"], agentReport };
    }
    if (reportStatus === "blocked") {
      return { status: "waiting", output, reason: "agent_blocked", details: report.blocking, selectedOutlets: [], agentReport };
    }
    return {
      status: "failed",
      output,
      error: { code: `AGENT_REPORTED_${reportStatus.toUpperCase()}`, message: report.summary },
      retryable: true,
      selectedOutlets: ["failure"],
      agentReport
    };
  }

  cancelExecution(executionId: string, reason?: string) { return this.agents.stopExecution(executionId, reason); }
  cancelRun(runId: string, reason?: string) { return this.agents.stopRun(runId, reason); }
}

function failure(code: string, message: string, retryable: boolean, runtime?: unknown): NodeExecutionOutcome<JsonValue> {
  const processStatus = runtime && typeof runtime === "object" && "processStatus" in runtime
    ? String((runtime as { processStatus: unknown }).processStatus) as "completed" | "failed" | "canceled" | "timed_out"
    : undefined;
  return {
    status: "failed",
    error: { code, message },
    retryable,
    selectedOutlets: ["failure"],
    agentReport: reportMetadata("failure", message, processStatus, false)
  };
}

function reportMetadata(status: "pass" | "failure" | "partial" | "blocked" | "unknown", summary: string, processStatus: "completed" | "failed" | "canceled" | "timed_out" | undefined, structured: boolean) {
  return { status, summary, processStatus, structured };
}

function agentEventName(type: string) {
  return `agent.${type.replaceAll("_", ".")}`;
}

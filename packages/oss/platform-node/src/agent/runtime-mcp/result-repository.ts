import { createHash } from "node:crypto";
import type {
  AgentResultArtifactRecord,
  AgentResultDiagnostics,
  AgentResultIssueRecord,
  AgentResultMetricRecord,
  AgentResultSubmissionRecord,
  AgentRuntimeBindingRecord,
  AgentStructuredResult
} from "../types";
import type { AgentStateStore } from "../types";
import { createId, nowIso } from "../../environment/runtime/id";
import type { RegisterArtifactInput, ReportIssueInput, ReportMetricInput, SubmitResultInput } from "./schemas";

export interface ResultBindingContext {
  bindingId: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  attempt: number;
  expiresAt: string;
  capabilities: Record<string, boolean>;
}

export class RuntimeMcpResultError extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) {
    super(message);
    this.name = "RuntimeMcpResultError";
  }
}

export class AgentResultRepository {
  constructor(private readonly store: AgentStateStore) {}

  async hasAcceptedSubmission(bindingId: string) {
    const data = await this.store.load();
    return data.agentResultSubmissions.some((item) =>
      item.bindingId === bindingId && ["accepted", "finalized", "superseded"].includes(item.status)
    );
  }

  async createBinding(context: ResultBindingContext) {
    await this.store.mutate((data) => {
      const record: AgentRuntimeBindingRecord = {
        id: context.bindingId,
        sessionId: context.sessionId,
        runId: context.runId,
        nodeId: context.nodeId,
        executionId: context.executionId,
        attempt: context.attempt,
        status: "active",
        expiresAt: context.expiresAt,
        capabilitiesJson: context.capabilities,
        createdAt: nowIso()
      };
      data.agentRuntimeBindings.push(record);
    });
  }

  async acceptSubmission(context: ResultBindingContext, input: SubmitResultInput, allowRevisions: boolean) {
    return this.store.mutate((data) => {
      const binding = requireActiveBinding(data.agentRuntimeBindings, context.bindingId);
      const payloadHash = hashPayload(input);
      const existing = data.agentResultSubmissions.find((item) => item.bindingId === binding.id && item.idempotencyKey === input.idempotencyKey);
      if (existing) {
        if (existing.payloadHash !== payloadHash) throw new RuntimeMcpResultError("IDEMPOTENCY_CONFLICT", "The idempotency key was already used with a different payload.");
        if (existing.status === "rejected") throw new RuntimeMcpResultError("AGENT_RESULT_INVALID", String((existing.errorJson as { message?: string } | undefined)?.message ?? "The result was rejected."));
        return existing;
      }
      const accepted = data.agentResultSubmissions.filter((item) => item.bindingId === binding.id && item.status !== "rejected");
      if (!allowRevisions && accepted.length > 0) throw new RuntimeMcpResultError("RESULT_REVISION_DISABLED", "This execution accepts only one result submission.");
      const record: AgentResultSubmissionRecord = {
        id: createId("ars"), bindingId: binding.id, sessionId: context.sessionId, runId: context.runId, nodeId: context.nodeId,
        executionId: context.executionId, idempotencyKey: input.idempotencyKey, revision: nextRevision(data.agentResultSubmissions, binding.id),
        status: "accepted", resultStatus: input.status, summary: input.summary, resultJson: input.result,
        resultErrorJson: input.error, blockingJson: input.blocking, payloadHash, createdAt: nowIso()
      };
      data.agentResultSubmissions.push(record);
      return record;
    });
  }

  async rejectSubmission(context: ResultBindingContext, input: unknown, error: RuntimeMcpResultError) {
    return this.store.mutate((data) => {
      requireActiveBinding(data.agentRuntimeBindings, context.bindingId);
      const object = typeof input === "object" && input !== null ? input as Record<string, unknown> : {};
      const idempotencyKey = typeof object.idempotencyKey === "string" && object.idempotencyKey ? object.idempotencyKey : `rejected:${createId("key")}`;
      const payloadHash = hashPayload(input);
      const existing = data.agentResultSubmissions.find((item) => item.bindingId === context.bindingId && item.idempotencyKey === idempotencyKey);
      if (existing) return existing;
      const record: AgentResultSubmissionRecord = {
        id: createId("ars"), bindingId: context.bindingId, sessionId: context.sessionId, runId: context.runId, nodeId: context.nodeId,
        executionId: context.executionId, idempotencyKey, revision: nextRevision(data.agentResultSubmissions, context.bindingId), status: "rejected",
        payloadHash, errorJson: { code: error.code, message: error.message, details: error.details }, createdAt: nowIso()
      };
      data.agentResultSubmissions.push(record);
      return record;
    });
  }

  async addMetric(context: ResultBindingContext, input: ReportMetricInput) {
    return this.store.mutate((data) => {
      requireActiveBinding(data.agentRuntimeBindings, context.bindingId);
      const existing = data.agentResultMetrics.find((item) => item.bindingId === context.bindingId && item.idempotencyKey === input.idempotencyKey);
      if (existing) return ensureSame(existing, input);
      const record: AgentResultMetricRecord = {
        id: createId("arm"), bindingId: context.bindingId, sessionId: context.sessionId, runId: context.runId, nodeId: context.nodeId,
        executionId: context.executionId, idempotencyKey: input.idempotencyKey, name: input.name, value: input.value, unit: input.unit, createdAt: nowIso()
      };
      data.agentResultMetrics.push(record);
      return record;
    });
  }

  async addIssue(context: ResultBindingContext, input: ReportIssueInput) {
    return this.store.mutate((data) => {
      requireActiveBinding(data.agentRuntimeBindings, context.bindingId);
      const existing = data.agentResultIssues.find((item) => item.bindingId === context.bindingId && item.idempotencyKey === input.idempotencyKey);
      if (existing) return ensureSame(existing, { ...input, detailsJson: input.details });
      const record: AgentResultIssueRecord = {
        id: createId("ari"), bindingId: context.bindingId, sessionId: context.sessionId, runId: context.runId, nodeId: context.nodeId,
        executionId: context.executionId, idempotencyKey: input.idempotencyKey, severity: input.severity, code: input.code,
        message: input.message, detailsJson: input.details, createdAt: nowIso()
      };
      data.agentResultIssues.push(record);
      return record;
    });
  }

  async addArtifact(context: ResultBindingContext, input: RegisterArtifactInput, canonicalPath: string) {
    return this.store.mutate((data) => {
      requireActiveBinding(data.agentRuntimeBindings, context.bindingId);
      const existing = data.agentResultArtifacts.find((item) => item.bindingId === context.bindingId && item.idempotencyKey === input.idempotencyKey);
      if (existing) return ensureSame(existing, { ...input, path: canonicalPath });
      const record: AgentResultArtifactRecord = {
        id: createId("ara"), bindingId: context.bindingId, sessionId: context.sessionId, runId: context.runId, nodeId: context.nodeId,
        executionId: context.executionId, idempotencyKey: input.idempotencyKey, kind: input.kind, path: canonicalPath,
        label: input.label, mediaType: input.mediaType, createdAt: nowIso()
      };
      data.agentResultArtifacts.push(record);
      return record;
    });
  }

  async finalize(context: ResultBindingContext, processStatus: "completed" | "failed" | "canceled" | "timed_out") {
    return this.store.mutate((data) => {
      const binding = data.agentRuntimeBindings.find((item) => item.id === context.bindingId);
      if (!binding) throw new RuntimeMcpResultError("BINDING_NOT_FOUND", `Runtime MCP binding not found: ${context.bindingId}`);
      const submissions = data.agentResultSubmissions.filter((item) => item.bindingId === binding.id);
      const accepted = submissions.filter((item) => item.status === "accepted").sort((a, b) => a.revision - b.revision);
      const rejected = submissions.filter((item) => item.status === "rejected").sort((a, b) => a.revision - b.revision);
      let structuredResult: AgentStructuredResult | undefined;
      if (processStatus === "completed" && accepted.length > 0) {
        const final = accepted.at(-1)!;
        for (const item of accepted) item.status = item.id === final.id ? "finalized" : "superseded";
        final.finalizedAt = nowIso();
        binding.status = "finalized";
        structuredResult = {
          submissionId: final.id,
          revision: final.revision,
          status: final.resultStatus!,
          summary: final.summary!,
          result: final.resultJson,
          error: final.resultErrorJson as AgentStructuredResult["error"],
          blocking: final.blockingJson as AgentStructuredResult["blocking"],
          submittedAt: final.createdAt
        };
      } else {
        for (const item of accepted) item.status = "orphaned";
        binding.status = "closed";
      }
      const lastRejected = rejected.at(-1);
      const diagnostics: AgentResultDiagnostics = {
        acceptedCount: accepted.length,
        rejectedCount: rejected.length,
        lastRejection: lastRejected ? {
          code: String((lastRejected.errorJson as { code?: string } | undefined)?.code ?? "AGENT_RESULT_INVALID"),
          message: String((lastRejected.errorJson as { message?: string } | undefined)?.message ?? "Result rejected"),
          details: (lastRejected.errorJson as { details?: unknown } | undefined)?.details
        } : undefined
      };
      return {
        structuredResult,
        diagnostics,
        evidence: {
          artifactIds: data.agentResultArtifacts.filter((item) => item.bindingId === binding.id).map((item) => item.id),
          metricIds: data.agentResultMetrics.filter((item) => item.bindingId === binding.id).map((item) => item.id),
          issueIds: data.agentResultIssues.filter((item) => item.bindingId === binding.id).map((item) => item.id)
        }
      };
    });
  }

  async closeBinding(bindingId: string) {
    await this.store.mutate((data) => {
      const binding = data.agentRuntimeBindings.find((item) => item.id === bindingId);
      if (!binding) return;
      if (binding.status === "active" || binding.status === "created") binding.status = "closed";
      binding.closedAt = nowIso();
    });
  }
}

function requireActiveBinding(bindings: AgentRuntimeBindingRecord[], bindingId: string) {
  const binding = bindings.find((item) => item.id === bindingId);
  if (!binding) throw new RuntimeMcpResultError("BINDING_NOT_FOUND", `Runtime MCP binding not found: ${bindingId}`);
  if (binding.status !== "active") throw new RuntimeMcpResultError("BINDING_CLOSED", "This Runtime MCP binding is no longer active.");
  if (Date.parse(binding.expiresAt) <= Date.now()) throw new RuntimeMcpResultError("BINDING_EXPIRED", "This Runtime MCP binding has expired.");
  return binding;
}

function nextRevision(items: AgentResultSubmissionRecord[], bindingId: string) {
  return items.reduce((max, item) => item.bindingId === bindingId ? Math.max(max, item.revision) : max, 0) + 1;
}

function hashPayload(payload: unknown) {
  return createHash("sha256").update(stableJson(payload)).digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function ensureSame<T extends { idempotencyKey: string }>(existing: T, input: object): T {
  const comparable = Object.fromEntries(Object.entries(existing).filter(([key]) => !["id", "bindingId", "sessionId", "runId", "nodeId", "executionId", "createdAt"].includes(key)));
  if (hashPayload(comparable) !== hashPayload(input)) throw new RuntimeMcpResultError("IDEMPOTENCY_CONFLICT", "The idempotency key was already used with a different payload.");
  return existing;
}

import type { JsonValue } from "@any-harness/core";
import type { AgentProfile, AgentReportedOutcome } from "@any-harness/sdk/api";

export type AgentSessionStatus = "created" | "running" | "completed" | "failed" | "canceled" | "timed_out";
export type AgentCallStatus = "inProgress" | "completed" | "failed" | "declined" | "canceled";

export interface AgentSessionRecord {
  id: string; runId: string; nodeId: string; executionId: string; profileId: string; runtimeKind: string;
  protocolSessionId?: string; threadId?: string; turnId?: string; status: AgentSessionStatus;
  workspaceRoot: string; model?: string; metadataJson?: Record<string, unknown>;
  createdAt: string; startedAt?: string; endedAt?: string;
}

export interface AgentMessageRecord {
  id: string; sessionId: string; runId: string; nodeId: string; executionId: string; threadId?: string;
  turnId?: string; itemId?: string; role: "user" | "agent" | "system" | "tool"; content: string;
  phase?: "commentary" | "final_answer"; sequence: number; metadataJson?: Record<string, unknown>; createdAt: string;
}

export interface AgentToolCallRecord {
  id: string; sessionId: string; runId: string; nodeId: string; executionId: string; threadId: string;
  turnId: string; itemId: string; itemType: string; name: string; status: AgentCallStatus;
  inputJson?: unknown; outputJson?: unknown; errorJson?: unknown; sequence: number; createdAt: string; endedAt?: string;
}

export interface AgentMcpCallRecord {
  id: string; sessionId: string; runId: string; nodeId: string; executionId: string; threadId: string;
  turnId: string; itemId: string; serverName: string; toolName: string; status: AgentCallStatus;
  inputJson?: unknown; outputJson?: unknown; errorJson?: unknown; sequence: number; createdAt: string; endedAt?: string;
}

export interface AgentProtocolEventRecord {
  id: string; sessionId: string; runId: string; nodeId: string; executionId: string; threadId?: string;
  turnId?: string; direction: "client" | "server"; kind: "request" | "response" | "notification" | "diagnostic";
  method: string; paramsJson: unknown; sequence: number; createdAt: string;
}

export interface AgentServerRequestRecord {
  id: string; sessionId: string; runId: string; nodeId: string; executionId: string; threadId?: string;
  turnId?: string; rpcRequestId: string | number; method: string; paramsJson: unknown; responseJson?: unknown;
  errorJson?: unknown; status: "pending" | "resolved" | "rejected" | "canceled"; sequence: number;
  createdAt: string; resolvedAt?: string;
}

export interface AgentStructuredResult {
  submissionId: string; revision: number; status: Exclude<AgentReportedOutcome, "unknown">; summary: string;
  result?: unknown; error?: { code: string; message: string; retryable: boolean };
  blocking?: { reason: string; requiredAction?: string }; submittedAt: string;
}

export interface AgentResultDiagnostics {
  acceptedCount: number; rejectedCount: number; lastRejection?: { code: string; message: string; details?: unknown };
}

export interface AgentRuntimeBindingRecord {
  id: string; sessionId: string; runId: string; nodeId: string; executionId: string; attempt: number;
  status: "created" | "active" | "finalized" | "closed" | "expired"; expiresAt: string;
  capabilitiesJson: Record<string, boolean>; createdAt: string; closedAt?: string;
}

export interface AgentResultSubmissionRecord {
  id: string; bindingId: string; sessionId: string; runId: string; nodeId: string; executionId: string;
  idempotencyKey: string; revision: number; status: "accepted" | "rejected" | "superseded" | "finalized" | "orphaned";
  resultStatus?: Exclude<AgentReportedOutcome, "unknown">; summary?: string; resultJson?: unknown;
  resultErrorJson?: unknown; blockingJson?: unknown; payloadHash: string; errorJson?: unknown;
  createdAt: string; finalizedAt?: string;
}

export interface AgentResultMetricRecord {
  id: string; bindingId: string; sessionId: string; runId: string; nodeId: string; executionId: string;
  idempotencyKey: string; name: string; value: string | number | boolean; unit?: string; createdAt: string;
}

export interface AgentResultIssueRecord {
  id: string; bindingId: string; sessionId: string; runId: string; nodeId: string; executionId: string;
  idempotencyKey: string; severity: "info" | "warning" | "error"; code?: string; message: string;
  detailsJson?: unknown; createdAt: string;
}

export interface AgentResultArtifactRecord {
  id: string; bindingId: string; sessionId: string; runId: string; nodeId: string; executionId: string;
  idempotencyKey: string; kind: "patch" | "markdown" | "json" | "text" | "binary" | "other";
  path: string; label?: string; mediaType?: string; createdAt: string;
}

export interface AgentState {
  agentProfiles: AgentProfile[];
  agentSessions: AgentSessionRecord[];
  agentMessages: AgentMessageRecord[];
  agentToolCalls: AgentToolCallRecord[];
  agentMcpCalls: AgentMcpCallRecord[];
  agentProtocolEvents: AgentProtocolEventRecord[];
  agentServerRequests: AgentServerRequestRecord[];
  agentRuntimeBindings: AgentRuntimeBindingRecord[];
  agentResultSubmissions: AgentResultSubmissionRecord[];
  agentResultMetrics: AgentResultMetricRecord[];
  agentResultIssues: AgentResultIssueRecord[];
  agentResultArtifacts: AgentResultArtifactRecord[];
}

export interface AgentStateStore {
  load(): Promise<AgentState>;
  mutate<T>(fn: (state: AgentState) => T | Promise<T>): Promise<T>;
}

export interface RepositoryInfo {
  repoPath: string; gitRoot: string; currentBranch: string; headSha: string; isDirty: boolean;
}

export function createEmptyAgentState(profiles: AgentProfile[] = []): AgentState {
  return {
    agentProfiles: structuredClone(profiles), agentSessions: [], agentMessages: [], agentToolCalls: [],
    agentMcpCalls: [], agentProtocolEvents: [], agentServerRequests: [], agentRuntimeBindings: [],
    agentResultSubmissions: [], agentResultMetrics: [], agentResultIssues: [], agentResultArtifacts: [],
  };
}

export function jsonRecord(value: unknown): Record<string, JsonValue> {
  return JSON.parse(JSON.stringify(value ?? {})) as Record<string, JsonValue>;
}

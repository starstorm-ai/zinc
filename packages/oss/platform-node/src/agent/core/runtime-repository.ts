import type {
  AgentMessageRecord,
  AgentMcpCallRecord,
  AgentProtocolEventRecord,
  AgentServerRequestRecord,
  AgentSessionRecord,
  AgentToolCallRecord
} from "../types";
import type { AgentProfile } from "@any-harness/sdk/api";
import type { AgentStateStore } from "../types";
import { createId, nowIso } from "../../environment/runtime/id";
import type { AgentRuntimeEvent, AgentRuntimeResult } from "./events";

export interface RuntimePersistenceContext {
  runId: string;
  nodeId: string;
  executionId: string;
  profile: AgentProfile;
  prompt: string;
  cwd: string;
}

export class AgentRuntimeRepository {
  constructor(private readonly store: AgentStateStore) {}

  async createSession(sessionId: string, context: RuntimePersistenceContext) {
    await this.store.mutate((data) => {
      data.agentSessions.push({
        id: sessionId,
        runId: context.runId,
        nodeId: context.nodeId,
        executionId: context.executionId,
        profileId: context.profile.id,
        runtimeKind: context.profile.runtimeKind,
        status: "created",
        workspaceRoot: context.cwd,
        model: context.profile.defaultModel,
        createdAt: nowIso()
      });
      data.agentMessages.push({
        id: createId("amsg"),
        sessionId,
        runId: context.runId,
        nodeId: context.nodeId,
        executionId: context.executionId,
        role: "user",
        content: context.prompt,
        sequence: nextSequence(data.agentMessages, sessionId),
        createdAt: nowIso()
      });
    });
  }

  async markSessionStarted(sessionId: string, protocolSessionId: string) {
    await this.store.mutate((data) => {
      const session = data.agentSessions.find((item) => item.id === sessionId);
      if (!session) return;
      session.protocolSessionId = protocolSessionId;
      session.status = "running";
      session.startedAt = nowIso();
    });
  }

  async markSessionEnded(sessionId: string, status: AgentSessionRecord["status"], result: Partial<AgentRuntimeResult>) {
    await this.store.mutate((data) => {
      const session = data.agentSessions.find((item) => item.id === sessionId);
      if (!session) return;
      session.status = status;
      session.threadId = result.threadId;
      session.turnId = result.turnId;
      session.endedAt = nowIso();
      session.metadataJson = { ...(session.metadataJson ?? {}), ...(result.metadata ?? {}), errorText: result.errorText };
    });
  }

  async recordEvent(sessionId: string, context: RuntimePersistenceContext, event: AgentRuntimeEvent) {
    return this.store.mutate((data) => {
      if (event.type === "protocol") {
        const record: AgentProtocolEventRecord = {
          id: createId("ape"), sessionId, runId: context.runId, nodeId: context.nodeId, executionId: context.executionId,
          threadId: event.threadId, turnId: event.turnId, direction: event.direction, kind: event.kind,
          method: event.method, paramsJson: event.payload,
          sequence: nextSequence(data.agentProtocolEvents, sessionId), createdAt: event.ts
        };
        data.agentProtocolEvents.push(record);
        return undefined;
      }
      if (event.type === "message") {
        const existing = event.itemId ? data.agentMessages.find((item) => item.sessionId === sessionId && item.itemId === event.itemId) : undefined;
        if (existing) {
          Object.assign(existing, { content: event.content, phase: event.phase, metadataJson: event.metadata });
          return undefined;
        }
        const record: AgentMessageRecord = {
          id: createId("amsg"), sessionId, runId: context.runId, nodeId: context.nodeId, executionId: context.executionId,
          threadId: event.threadId, turnId: event.turnId, itemId: event.itemId,
          role: event.role, content: event.content, phase: event.phase,
          sequence: nextSequence(data.agentMessages, sessionId), metadataJson: event.metadata, createdAt: event.ts
        };
        data.agentMessages.push(record);
        return undefined;
      }
      if (event.type === "tool_call") {
        const existing = data.agentToolCalls.find((item) => item.sessionId === sessionId && item.itemId === event.itemId);
        if (existing) {
          Object.assign(existing, callUpdate(event));
          return undefined;
        }
        const record: AgentToolCallRecord = {
          id: createId("atool"), sessionId, runId: context.runId, nodeId: context.nodeId, executionId: context.executionId,
          threadId: event.threadId, turnId: event.turnId, itemId: event.itemId, itemType: event.itemType,
          name: event.name, status: event.status, inputJson: event.input, outputJson: event.output, errorJson: event.error,
          sequence: nextSequence(data.agentToolCalls, sessionId), createdAt: event.ts, endedAt: isTerminal(event.status) ? event.ts : undefined
        };
        data.agentToolCalls.push(record);
        return undefined;
      }
      if (event.type === "mcp_call") {
        const existing = data.agentMcpCalls.find((item) => item.sessionId === sessionId && item.itemId === event.itemId);
        if (existing) {
          Object.assign(existing, callUpdate(event));
          return undefined;
        }
        const record: AgentMcpCallRecord = {
          id: createId("amcp"), sessionId, runId: context.runId, nodeId: context.nodeId, executionId: context.executionId,
          threadId: event.threadId, turnId: event.turnId, itemId: event.itemId,
          serverName: event.serverName, toolName: event.toolName, status: event.status,
          inputJson: event.input, outputJson: event.output, errorJson: event.error,
          sequence: nextSequence(data.agentMcpCalls, sessionId), createdAt: event.ts, endedAt: isTerminal(event.status) ? event.ts : undefined
        };
        data.agentMcpCalls.push(record);
        return undefined;
      }
      if (event.type === "server_request") {
        const record: AgentServerRequestRecord = {
          id: event.requestId, sessionId, runId: context.runId, nodeId: context.nodeId, executionId: context.executionId,
          threadId: event.threadId, turnId: event.turnId, rpcRequestId: event.rpcRequestId,
          method: event.method, paramsJson: event.params, status: "pending",
          sequence: nextSequence(data.agentServerRequests, sessionId), createdAt: event.ts
        };
        data.agentServerRequests.push(record);
        return event.requestId;
      }
      return undefined;
    });
  }

  async resolveServerRequest(requestId: string, response: unknown) {
    await this.updateServerRequest(requestId, "resolved", { responseJson: response });
  }

  async rejectServerRequest(requestId: string, error: unknown) {
    await this.updateServerRequest(requestId, "rejected", { errorJson: { message: error instanceof Error ? error.message : String(error) } });
  }

  private async updateServerRequest(requestId: string, status: AgentServerRequestRecord["status"], patch: Partial<AgentServerRequestRecord>) {
    await this.store.mutate((data) => {
      const request = data.agentServerRequests.find((item) => item.id === requestId);
      if (!request) return;
      Object.assign(request, patch, { status, resolvedAt: nowIso() });
    });
  }
}

function callUpdate(event: Extract<AgentRuntimeEvent, { type: "tool_call" | "mcp_call" }>) {
  return {
    status: event.status,
    inputJson: event.input,
    outputJson: event.output,
    errorJson: event.error,
    endedAt: isTerminal(event.status) ? event.ts : undefined
  };
}

function nextSequence(items: Array<{ sessionId: string; sequence: number }>, sessionId: string) {
  return items.reduce((max, item) => item.sessionId === sessionId ? Math.max(max, item.sequence) : max, 0) + 1;
}

function isTerminal(status: string) {
  return status === "completed" || status === "failed" || status === "declined" || status === "canceled";
}

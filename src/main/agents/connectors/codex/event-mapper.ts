import type { AgentRuntimeEvent } from "../../core/events";
import { nowIso } from "../../core/connector";
import {
  agentMessageItemSchema,
  commandExecutionItemSchema,
  fileChangeItemSchema,
  itemLifecycleParamsSchema,
  mcpToolCallItemSchema,
  toolItemSchema,
  type RpcNotification
} from "./schema";

export function mapCodexNotification(notification: RpcNotification): AgentRuntimeEvent[] {
  const ts = nowIso();
  if (notification.method === "item/started" || notification.method === "item/completed") {
    const lifecycle = itemLifecycleParamsSchema.safeParse(notification.params);
    if (!lifecycle.success) return [];
    const { item, threadId, turnId } = lifecycle.data;
    const agentMessage = agentMessageItemSchema.safeParse(item);
    if (agentMessage.success) {
      return [{
        type: "message", itemId: agentMessage.data.id, role: "agent", content: agentMessage.data.text,
        phase: agentMessage.data.phase ?? undefined, threadId, turnId,
        metadata: { lifecycle: notification.method }, ts
      }];
    }
    const command = commandExecutionItemSchema.safeParse(item);
    if (command.success) {
      return [{
        type: "tool_call", itemId: command.data.id, itemType: command.data.type, name: command.data.command,
        status: command.data.status,
        input: { cwd: command.data.cwd, commandActions: command.data.commandActions },
        output: { aggregatedOutput: command.data.aggregatedOutput, exitCode: command.data.exitCode, durationMs: command.data.durationMs },
        threadId, turnId, ts
      }];
    }
    const fileChange = fileChangeItemSchema.safeParse(item);
    if (fileChange.success) {
      return [{ type: "tool_call", itemId: fileChange.data.id, itemType: fileChange.data.type, name: "fileChange", status: fileChange.data.status, input: fileChange.data.changes, threadId, turnId, ts }];
    }
    const mcp = mcpToolCallItemSchema.safeParse(item);
    if (mcp.success) {
      return [{
        type: "mcp_call", itemId: mcp.data.id, serverName: mcp.data.server, toolName: mcp.data.tool,
        status: mcp.data.status, input: mcp.data.arguments, output: mcp.data.result, error: mcp.data.error,
        threadId, turnId, ts
      }];
    }
    const tool = toolItemSchema.safeParse(item);
    if (tool.success) {
      return [{
        type: "tool_call", itemId: tool.data.id, itemType: tool.data.type, name: toolName(tool.data),
        status: tool.data.status ?? (notification.method === "item/started" ? "inProgress" : "completed"),
        input: tool.data, output: notification.method === "item/completed" ? tool.data : undefined,
        threadId, turnId, ts
      }];
    }
  }
  if (notification.method === "error") {
    const params = notification.params as { error?: { message?: string }; threadId?: string; turnId?: string };
    return [{ type: "error", message: params.error?.message ?? "Codex turn failed.", details: params.error, threadId: params.threadId, turnId: params.turnId, ts }];
  }
  return [];
}

export function mapCodexProtocolMessage(
  direction: "client" | "server",
  raw: unknown,
  threadId?: string,
  turnId?: string
): AgentRuntimeEvent | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const message = raw as Record<string, unknown>;
  const method = typeof message.method === "string" ? message.method : "rpc/response";
  const kind = typeof message.method === "string"
    ? Object.prototype.hasOwnProperty.call(message, "id") ? "request" as const : "notification" as const
    : "response" as const;
  const params = message.params as Record<string, unknown> | undefined;
  return {
    type: "protocol", direction, kind, method, payload: redactProtocolSecrets(raw),
    threadId: typeof params?.threadId === "string" ? params.threadId : threadId,
    turnId: typeof params?.turnId === "string" ? params.turnId : turnId,
    ts: nowIso()
  };
}

function redactProtocolSecrets(value: unknown, key = ""): unknown {
  if (["authorization", "token", "http_headers"].includes(key.toLowerCase())) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((item) => redactProtocolSecrets(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([entryKey, item]) => [entryKey, redactProtocolSecrets(item, entryKey)]));
  }
  return value;
}

function toolName(item: Record<string, unknown>) {
  if (typeof item.tool === "string") return typeof item.namespace === "string" ? `${item.namespace}/${item.tool}` : item.tool;
  if (typeof item.query === "string") return item.query;
  if (typeof item.path === "string") return item.path;
  return String(item.type);
}

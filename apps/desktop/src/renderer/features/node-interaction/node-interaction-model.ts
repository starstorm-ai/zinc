import type { ExecutionEvent, ExecutionSnapshot } from "@any-harness/execution-engine";

/** Provider-neutral dialogue consumed by the Desktop agent interaction feature. */
export type AgentDialogueRole = "assistant" | "system" | "user";
export type AgentDialogueTextItem = {
  type: "message";
  role: AgentDialogueRole;
  status: "completed";
  content: Array<{ type: "input_text" | "output_text"; text: string }>;
};
export type AgentDialogueCallItem = {
  id?: string;
  call_id?: string;
  type: "function_call" | "mcp_call";
  name: string;
  serverName?: string;
  toolName?: string;
  status?: unknown;
  arguments?: string;
  runtimeInput?: unknown;
  runtimeOutput?: unknown;
  runtimeError?: unknown;
};
export type AgentDialogueContentItem = AgentDialogueTextItem | AgentDialogueCallItem;
export type AgentDialogueMessage = {
  id: string;
  role: AgentDialogueRole;
  content: string | AgentDialogueContentItem[];
  status: "completed" | "failed";
  createdAt: number;
};

type OrderedAgentDialogueMessage = AgentDialogueMessage & { sequence: number };
type OrderedAgentDialogueGroup = Omit<OrderedAgentDialogueMessage, "content"> & {
  content: AgentDialogueContentItem[];
};

export function buildAgentDialogue(events: ExecutionEvent[], nodeId?: string): AgentDialogueMessage[] {
  const runtimeEvents = events.filter((event) => (!nodeId || event.nodeId === nodeId) && event.type.startsWith("agent."));
  const latestByItem = new Map<string, string>();
  for (const event of runtimeEvents) {
    const payload = asRecord(event.payload);
    const itemId = typeof payload.itemId === "string" ? payload.itemId : undefined;
    if (itemId && ["agent.message", "agent.tool.call", "agent.mcp.call"].includes(event.type)) {
      latestByItem.set(`${event.nodeId ?? "runtime"}:${event.type}:${itemId}`, event.id);
    }
  }

  const groups = new Map<string, OrderedAgentDialogueGroup>();
  const standalone: OrderedAgentDialogueMessage[] = [];
  const getGroup = (role: AgentDialogueRole, turnId: string | undefined, event: ExecutionEvent) => {
    const key = `${event.nodeId ?? "runtime"}:${role}:${turnId ?? event.id}`;
    const existing = groups.get(key);
    if (existing) return existing;
    const group: OrderedAgentDialogueGroup = {
      id: `dialogue-${key}`,
      role,
      content: [],
      status: "completed",
      createdAt: Date.parse(event.createdAt),
      sequence: event.sequence
    };
    groups.set(key, group);
    return group;
  };

  for (const event of runtimeEvents) {
    const payload = asRecord(event.payload);
    const itemId = typeof payload.itemId === "string" ? payload.itemId : undefined;
    if (itemId && latestByItem.get(`${event.nodeId ?? "runtime"}:${event.type}:${itemId}`) !== event.id) continue;
    const turnId = typeof payload.turnId === "string" ? payload.turnId : undefined;

    if (event.type === "agent.message") {
      const text = String(payload.content ?? "").trim();
      if (!text) continue;
      const role = payload.role === "user" ? "user" : payload.role === "system" ? "system" : "assistant";
      const group = getGroup(role, turnId, event);
      const textType: "input_text" | "output_text" = role === "user" ? "input_text" : "output_text";
      group.content.push({ type: "message", role, status: "completed", content: [{ type: textType, text }] });
      continue;
    }

    if (event.type === "agent.tool.call") {
      const group = getGroup("assistant", turnId, event);
      group.content.push({
        id: itemId,
        call_id: itemId,
        type: "function_call",
        name: String(payload.name ?? payload.itemType ?? "tool"),
        status: payload.status,
        arguments: payload.input === undefined ? undefined : formatRuntimeValue(payload.input),
        runtimeInput: payload.input,
        runtimeOutput: payload.output,
        runtimeError: payload.error
      });
      continue;
    }

    if (event.type === "agent.mcp.call") {
      const group = getGroup("assistant", turnId, event);
      const serverName = String(payload.serverName ?? "mcp");
      const toolName = String(payload.toolName ?? "tool");
      group.content.push({
        id: itemId,
        call_id: itemId,
        type: "mcp_call",
        name: `${serverName} / ${toolName}`,
        serverName,
        toolName,
        status: payload.status,
        arguments: payload.input === undefined ? undefined : formatRuntimeValue(payload.input),
        runtimeInput: payload.input,
        runtimeOutput: payload.output,
        runtimeError: payload.error
      });
      continue;
    }

    if (event.type === "agent.server.request") {
      const group = getGroup("assistant", turnId, event);
      group.content.push({
        id: String(payload.requestId ?? event.id),
        type: "function_call",
        name: String(payload.method ?? "server request"),
        status: "inProgress",
        arguments: payload.params === undefined ? undefined : formatRuntimeValue(payload.params),
        runtimeInput: payload.params
      });
      continue;
    }

    if (event.type === "agent.error" || event.type === "agent.diagnostic") {
      standalone.push({
        id: `dialogue-${event.id}`,
        role: "system",
        content: String(payload.message ?? event.type),
        status: event.type === "agent.error" || payload.level === "error" ? "failed" : "completed",
        createdAt: Date.parse(event.createdAt),
        sequence: event.sequence
      });
    }
  }

  return [...groups.values(), ...standalone]
    .filter((message) => typeof message.content === "string" || message.content.length > 0)
    .sort((a, b) => a.sequence - b.sequence)
    .map(({ sequence: _sequence, ...message }) => message);
}

export function buildAgentInputDialogue(graph: ExecutionSnapshot, nodeId: string): AgentDialogueMessage[] {
  const hasUserMessage = graph.events.some((event) => event.nodeId === nodeId && event.type === "agent.message" && asRecord(event.payload).role === "user");
  if (hasUserMessage) return [];
  const execution = [...graph.attempts].reverse().find((item) => item.workflowNodeId === nodeId);
  const packet = execution ? graph.packets.find((item) => item.id === execution.inputPacketId) : undefined;
  const prompt = asRecord(packet?.value).prompt;
  if (typeof prompt !== "string" || !prompt.trim()) return [];
  return [{
    id: `agent-input-${execution?.id ?? nodeId}`,
    role: "user",
    content: prompt,
    status: "completed",
    createdAt: Date.parse(execution?.createdAt ?? graph.run.createdAt)
  }];
}

export function collectShellTranscript(events: ExecutionEvent[], nodeId: string) {
  return events
    .filter((event) => event.nodeId === nodeId && (event.type === "node.stdout" || event.type === "node.stderr"))
    .map((event) => ({
      id: event.id,
      stream: event.type === "node.stderr" ? "stderr" as const : "stdout" as const,
      chunk: String(asRecord(event.payload).chunk ?? "")
    }))
    .filter((item) => item.chunk.length > 0);
}

export function formatRuntimeValue(value: unknown) {
  if (value === undefined) return "";
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

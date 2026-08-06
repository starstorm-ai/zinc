import type { ExecutionSnapshot } from "@any-harness/execution-engine";

export type AgentConversation = {
  graphs: ExecutionSnapshot[];
  threadId?: string;
  loading: boolean;
  loaded: boolean;
  resetAt?: number;
};

export function agentThreadId(graph: ExecutionSnapshot, nodeId: string) {
  for (const event of [...graph.events].reverse()) {
    if (event.nodeId !== nodeId || !event.type.startsWith("agent.")) continue;
    const payload = asRecord(event.payload);
    if (typeof payload.threadId === "string" && payload.threadId) return payload.threadId;
  }
  return graph.run.agentThreadId;
}

export function currentAgentConversation(graphs: ExecutionSnapshot[], nodeId: string): Pick<AgentConversation, "graphs" | "threadId"> {
  const ordered = [...graphs].sort((left, right) => left.run.createdAt.localeCompare(right.run.createdAt));
  const threadId = [...ordered].reverse().map((graph) => agentThreadId(graph, nodeId)).find(Boolean);
  if (!threadId) return { graphs: ordered.slice(-1), threadId: undefined };
  return {
    threadId,
    graphs: ordered.filter((graph) => agentThreadId(graph, nodeId) === threadId)
  };
}

export function upsertAgentConversationGraph(graphs: ExecutionSnapshot[], graph: ExecutionSnapshot) {
  const existing = graphs.findIndex((item) => item.run.id === graph.run.id);
  if (existing >= 0 && graphs[existing].run.revision > graph.run.revision) return graphs;
  const next = existing >= 0
    ? graphs.map((item, index) => index === existing ? graph : item)
    : [...graphs, graph];
  return next.sort((left, right) => left.run.createdAt.localeCompare(right.run.createdAt));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

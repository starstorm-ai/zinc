import type { ExecutionSnapshot } from "@any-harness/execution-engine";

export type AgentConversation = {
  snapshots: ExecutionSnapshot[];
  threadId?: string;
  loading: boolean;
  loaded: boolean;
  resetAt?: number;
};

export function agentThreadId(snapshot: ExecutionSnapshot, nodeId: string) {
  for (const event of [...snapshot.events].reverse()) {
    if (event.nodeId !== nodeId || !event.type.startsWith("agent.")) continue;
    const payload = asRecord(event.payload);
    if (typeof payload.threadId === "string" && payload.threadId) return payload.threadId;
  }
  return snapshot.run.agentThreadIds?.[nodeId]
    ?? (snapshot.run.startNodeId === nodeId ? snapshot.run.agentThreadId : undefined);
}

export function currentAgentConversation(snapshots: ExecutionSnapshot[], nodeId: string): Pick<AgentConversation, "snapshots" | "threadId"> {
  const ordered = [...snapshots].sort((left, right) => left.run.createdAt.localeCompare(right.run.createdAt));
  const participating = ordered.filter((snapshot) => agentNodeParticipated(snapshot, nodeId));
  if (!participating.length) return { snapshots: [], threadId: undefined };
  const threadId = [...participating].reverse().map((snapshot) => agentThreadId(snapshot, nodeId)).find(Boolean);
  if (!threadId) return { snapshots: participating.slice(-1), threadId: undefined };
  return {
    threadId,
    snapshots: ordered.filter((snapshot) => snapshotHasAgentThread(snapshot, nodeId, threadId))
  };
}

export function agentNodeParticipated(snapshot: ExecutionSnapshot, nodeId: string) {
  return snapshot.run.startNodeId === nodeId
    || snapshot.attempts?.some((attempt) => attempt.workflowNodeId === nodeId)
    || snapshot.events.some((event) => event.nodeId === nodeId && event.type.startsWith("agent."));
}

export function snapshotHasAgentThread(snapshot: ExecutionSnapshot, nodeId: string, threadId: string) {
  if (snapshot.run.agentThreadIds?.[nodeId] === threadId) return true;
  if (snapshot.run.startNodeId === nodeId && snapshot.run.agentThreadId === threadId) return true;
  return snapshot.events.some((event) => {
    if (event.nodeId !== nodeId || !event.type.startsWith("agent.")) return false;
    return asRecord(event.payload).threadId === threadId;
  });
}

export function upsertAgentConversationSnapshot(snapshots: ExecutionSnapshot[], snapshot: ExecutionSnapshot) {
  const existing = snapshots.findIndex((item) => item.run.id === snapshot.run.id);
  if (existing >= 0 && snapshots[existing].run.revision > snapshot.run.revision) return snapshots;
  const next = existing >= 0
    ? snapshots.map((item, index) => index === existing ? snapshot : item)
    : [...snapshots, snapshot];
  return next.sort((left, right) => left.run.createdAt.localeCompare(right.run.createdAt));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

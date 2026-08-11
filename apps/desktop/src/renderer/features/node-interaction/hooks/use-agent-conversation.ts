import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExecutionRun, ExecutionSnapshot } from "@any-harness/execution-engine";
import {
  agentNodeParticipated,
  currentAgentConversation,
  snapshotHasAgentThread,
  type AgentConversation,
  upsertAgentConversationSnapshot
} from "../agent-conversation";

export const agentConversationResetStoragePrefix = "any-harness.agent-conversation-reset.";
export const agentConversationClearedThreadStoragePrefix = "any-harness.agent-conversation-cleared-thread.";

export interface AgentConversationClient {
  getRunSnapshot(runId: string): Promise<unknown>;
}

export function useAgentConversation({
  client,
  workflowId,
  nodeId,
  runs,
  runsLoaded = true,
  resetStoragePrefix = agentConversationResetStoragePrefix,
  onError
}: {
  client: AgentConversationClient;
  workflowId: string;
  nodeId?: string;
  runs: ExecutionRun[];
  runsLoaded?: boolean;
  resetStoragePrefix?: string;
  onError?: (message: string) => void;
}) {
  const [conversations, setConversations] = useState<Record<string, AgentConversation>>({});
  const clientRef = useRef(client);
  const onErrorRef = useRef(onError);
  const key = workflowId && nodeId ? `${workflowId}:${nodeId}` : "";
  const conversation = key ? conversations[key] : undefined;
  const loading = Boolean(key && (!conversation?.loaded || conversation.loading));

  clientRef.current = client;
  onErrorRef.current = onError;

  useEffect(() => {
    if (!key || !nodeId || !runsLoaded) return;
    const existing = conversations[key];
    if (existing?.loaded || existing?.loading) return;
    const resetAt = readResetAt(resetStoragePrefix, key);
    setConversations((current) => ({
      ...current,
      [key]: { snapshots: [], loading: true, loaded: false, resetAt }
    }));
    const matchingRuns = runs.filter((run) => run.workflowId === workflowId && (!resetAt || Date.parse(run.createdAt) >= resetAt));
    void Promise.all(matchingRuns.map((run) =>
      clientRef.current.getRunSnapshot(run.id) as Promise<ExecutionSnapshot>
    ))
      .then((loadedSnapshots) => {
        setConversations((current) => {
          const existing = current[key];
          const mergedSnapshots = loadedSnapshots.reduce(
            (items, snapshot) => upsertAgentConversationSnapshot(items, snapshot),
            existing?.snapshots ?? []
          );
          const currentConversation = currentAgentConversation(mergedSnapshots, nodeId);
          return {
            ...current,
            [key]: { ...existing, ...currentConversation, loading: false, loaded: true, resetAt }
          };
        });
      })
      .catch((error: unknown) => {
        setConversations((current) => ({
          ...current,
          [key]: { ...current[key], snapshots: current[key]?.snapshots ?? [], loading: false, loaded: true, resetAt }
        }));
        onErrorRef.current?.(error instanceof Error ? error.message : String(error));
      });
  }, [conversations, key, nodeId, resetStoragePrefix, runs, runsLoaded, workflowId]);

  const acceptSnapshot = useCallback((snapshot: ExecutionSnapshot) => {
    setConversations((current) => {
      let next = current;
      for (const [conversationKey, currentConversation] of Object.entries(current)) {
        const prefix = `${snapshot.run.workflowId}:`;
        if (!conversationKey.startsWith(prefix)) continue;
        const conversationNodeId = conversationKey.slice(prefix.length);
        if (currentConversation.resetAt && Date.parse(snapshot.run.createdAt) < currentConversation.resetAt) continue;
        if (currentConversation.threadId) {
          if (!snapshotHasAgentThread(snapshot, conversationNodeId, currentConversation.threadId)) continue;
        } else if (!agentNodeParticipated(snapshot, conversationNodeId)) {
          continue;
        }
        const snapshots = upsertAgentConversationSnapshot(currentConversation.snapshots, snapshot);
        const updatedConversation = currentAgentConversation(snapshots, conversationNodeId);
        next = {
          ...next,
          [conversationKey]: {
            ...currentConversation,
            ...updatedConversation,
            loading: false,
            loaded: true
          }
        };
      }
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    if (!key) return;
    const resetAt = Date.now();
    window.localStorage.setItem(resetStorageKey(resetStoragePrefix, key), String(resetAt));
    if (conversation?.threadId) {
      window.localStorage.setItem(`${agentConversationClearedThreadStoragePrefix}${key}`, conversation.threadId);
    }
    setConversations((current) => ({
      ...current,
      [key]: { snapshots: [], loading: false, loaded: true, resetAt }
    }));
  }, [conversation?.threadId, key, resetStoragePrefix]);

  return useMemo(() => ({
    snapshots: conversation?.snapshots ?? [],
    threadId: conversation?.threadId,
    loaded: Boolean(conversation?.loaded),
    loading,
    acceptSnapshot,
    reset
  }), [acceptSnapshot, conversation, loading, reset]);
}

function resetStorageKey(prefix: string, key: string) {
  return `${prefix}${key}`;
}

function readResetAt(prefix: string, key: string) {
  const value = Number(window.localStorage.getItem(resetStorageKey(prefix, key)));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

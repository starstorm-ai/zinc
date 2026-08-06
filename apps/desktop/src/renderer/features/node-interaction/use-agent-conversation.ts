import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExecutionRun, ExecutionSnapshot } from "@any-harness/execution-engine";
import {
  agentThreadId,
  currentAgentConversation,
  type AgentConversation,
  upsertAgentConversationGraph
} from "./agent-conversation";

export interface AgentConversationClient {
  getRunGraph(runId: string): Promise<unknown>;
}

export function useAgentConversation({
  client,
  workflowId,
  nodeId,
  runs,
  runsLoaded = true,
  resetStoragePrefix = "any-harness.agent-conversation-reset.",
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
      [key]: { graphs: [], loading: true, loaded: false, resetAt }
    }));
    const matchingRuns = runs.filter((run) =>
      run.workflowId === workflowId
      && run.startNodeId === nodeId
      && (!resetAt || Date.parse(run.createdAt) >= resetAt)
    );
    void Promise.all(matchingRuns.map((run) =>
      clientRef.current.getRunGraph(run.id) as Promise<ExecutionSnapshot>
    ))
      .then((snapshots) => {
        const currentConversation = currentAgentConversation(snapshots, nodeId);
        setConversations((current) => {
          if (current[key]?.loaded) return current;
          return {
            ...current,
            [key]: { ...currentConversation, loading: false, loaded: true, resetAt }
          };
        });
      })
      .catch((error: unknown) => {
        setConversations((current) => ({
          ...current,
          [key]: { graphs: [], loading: false, loaded: true, resetAt }
        }));
        onErrorRef.current?.(error instanceof Error ? error.message : String(error));
      });
  }, [conversations, key, nodeId, resetStoragePrefix, runs, runsLoaded, workflowId]);

  const acceptSnapshot = useCallback((snapshot: ExecutionSnapshot) => {
    const snapshotNodeId = snapshot.run.startNodeId;
    const snapshotKey = `${snapshot.run.workflowId}:${snapshotNodeId}`;
    setConversations((current) => {
      const currentConversation = current[snapshotKey];
      if (!currentConversation) return current;
      if (currentConversation.resetAt && Date.parse(snapshot.run.createdAt) < currentConversation.resetAt) return current;
      const snapshotThreadId = agentThreadId(snapshot, snapshotNodeId);
      if (currentConversation.threadId && snapshotThreadId && currentConversation.threadId !== snapshotThreadId) return current;
      return {
        ...current,
        [snapshotKey]: {
          ...currentConversation,
          graphs: upsertAgentConversationGraph(currentConversation.graphs, snapshot),
          threadId: currentConversation.threadId ?? snapshotThreadId,
          loading: false,
          loaded: true
        }
      };
    });
  }, []);

  const reset = useCallback(() => {
    if (!key) return;
    const resetAt = Date.now();
    window.localStorage.setItem(resetStorageKey(resetStoragePrefix, key), String(resetAt));
    setConversations((current) => ({
      ...current,
      [key]: { graphs: [], loading: false, loaded: true, resetAt }
    }));
  }, [key, resetStoragePrefix]);

  return useMemo(() => ({
    graphs: conversation?.graphs ?? [],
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

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JsonValue } from "@any-harness/core";
import type { ExecutionEvent, ExecutionRun, ExecutionSnapshot } from "@any-harness/execution-engine";
import {
  createRunTrackerState,
  isActiveExecutionRun,
  reduceRunTracker,
  type RunTrackerAction
} from "../model/run-tracker";

export interface StartRunInput {
  workflowId: string;
  startNodeId: string;
  payload: JsonValue;
  agentThreadId?: string;
}

export interface RunTrackerClient {
  startRun(input: StartRunInput): Promise<unknown>;
  listRuns(): Promise<unknown>;
  getRunSnapshot(runId: string): Promise<unknown>;
  cancelRun(input: { runId: string; reason?: string }): Promise<unknown>;
  onExecutionEvent(callback: (event: ExecutionEvent) => void): () => void;
  onRunUpdated(callback: (runId: string) => void): () => void;
}

export function useRunTracker({
  client,
  workflowId,
  onError,
  refreshDelay = 32
}: {
  client: RunTrackerClient;
  workflowId: string;
  onError?: (message: string) => void;
  refreshDelay?: number;
}) {
  const [state, setState] = useState(() => createRunTrackerState(workflowId));
  const [starting, setStarting] = useState(false);
  const [stoppingRunId, setStoppingRunId] = useState("");
  const stateRef = useRef(state);
  const startingRef = useRef(false);
  const stoppingRunIdRef = useRef("");
  const clientRef = useRef(client);
  const onErrorRef = useRef(onError);
  const refreshDelayRef = useRef(refreshDelay);
  const refreshTimersRef = useRef(new Map<string, number>());

  clientRef.current = client;
  onErrorRef.current = onError;
  refreshDelayRef.current = refreshDelay;

  const transition = useCallback((action: RunTrackerAction) => {
    const next = reduceRunTracker(stateRef.current, action);
    stateRef.current = next;
    setState(next);
    return next;
  }, []);

  useLayoutEffect(() => {
    transition({ type: "workflow.selected", workflowId });
  }, [transition, workflowId]);

  const reloadRuns = useCallback(async () => {
    const runs = (await clientRef.current.listRuns()) as ExecutionRun[];
    transition({ type: "runs.loaded", runs });
    return runs;
  }, [transition]);

  const refreshRun = useCallback(async (requestedRunId?: string) => {
    const runId = requestedRunId ?? stateRef.current.selectedRunId;
    if (!runId) return undefined;
    try {
      const snapshot = (await clientRef.current.getRunSnapshot(runId)) as ExecutionSnapshot;
      transition({ type: "snapshot.received", snapshot });
      return snapshot;
    } catch (error) {
      const runs = await reloadRuns().catch(() => [] as ExecutionRun[]);
      if (!runs.some((run) => run.id === runId)) transition({ type: "run.removed", runId });
      throw error;
    }
  }, [reloadRuns, transition]);

  useEffect(() => {
    const reportError = (error: unknown) => {
      onErrorRef.current?.(error instanceof Error ? error.message : String(error));
    };
    const scheduleRefresh = (runId: string) => {
      const currentTimer = refreshTimersRef.current.get(runId);
      if (currentTimer !== undefined) window.clearTimeout(currentTimer);
      const timer = window.setTimeout(() => {
        refreshTimersRef.current.delete(runId);
        void refreshRun(runId).catch(reportError);
      }, refreshDelayRef.current);
      refreshTimersRef.current.set(runId, timer);
    };
    void reloadRuns().catch(reportError);
    const offEvent = clientRef.current.onExecutionEvent((event) => {
      const current = stateRef.current;
      if (event.runId !== current.selectedRunId && event.runId !== current.activeRunId) return;
      scheduleRefresh(event.runId);
    });
    const offUpdated = clientRef.current.onRunUpdated((runId) => {
      void reloadRuns()
        .then(() => {
          const current = stateRef.current;
          if (runId === current.selectedRunId || runId === current.activeRunId) scheduleRefresh(runId);
        })
        .catch(reportError);
    });
    return () => {
      offEvent();
      offUpdated();
      for (const timer of refreshTimersRef.current.values()) window.clearTimeout(timer);
      refreshTimersRef.current.clear();
    };
  }, [refreshRun, reloadRuns]);

  useEffect(() => {
    const runId = state.selectedRunId;
    if (!runId || state.runSnapshot?.run.id === runId) return;
    void refreshRun(runId).catch((error: unknown) => {
      onErrorRef.current?.(error instanceof Error ? error.message : String(error));
    });
  }, [refreshRun, state.runSnapshot?.run.id, state.selectedRunId]);

  const startRun = useCallback(async (
    input: StartRunInput,
    beforeStart?: () => Promise<void>
  ) => {
    if (startingRef.current || stateRef.current.activeRunId) return undefined;
    startingRef.current = true;
    setStarting(true);
    try {
      await beforeStart?.();
      const run = (await clientRef.current.startRun(input)) as ExecutionRun;
      transition({ type: "run.started", run });
      await reloadRuns();
      await refreshRun(run.id);
      return stateRef.current.runs.find((item) => item.id === run.id) ?? run;
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [refreshRun, reloadRuns, transition]);

  const stopRun = useCallback(async (reason = "User requested cancel") => {
    const current = stateRef.current;
    const selected = current.runs.find((run) => run.id === current.selectedRunId);
    const runId = current.activeRunId || (isActiveExecutionRun(selected) ? selected?.id : "");
    if (!runId || stoppingRunIdRef.current === runId) return;
    stoppingRunIdRef.current = runId;
    setStoppingRunId(runId);
    try {
      await clientRef.current.cancelRun({ runId, reason });
      const runs = await reloadRuns();
      if (runs.some((run) => run.id === runId)) await refreshRun(runId);
    } finally {
      if (stoppingRunIdRef.current === runId) stoppingRunIdRef.current = "";
      setStoppingRunId((value) => value === runId ? "" : value);
    }
  }, [refreshRun, reloadRuns]);

  const selectRun = useCallback(async (runId: string) => {
    transition({ type: "run.selected", runId });
    if (runId) await refreshRun(runId);
  }, [refreshRun, transition]);

  const clearSelection = useCallback(() => {
    transition({ type: "selection.cleared" });
  }, [transition]);

  const selectedRun = state.runs.find((run) => run.id === state.selectedRunId && run.workflowId === workflowId);
  const runSnapshot = state.runSnapshot?.run.workflowId === workflowId && state.runSnapshot.run.id === state.selectedRunId
    ? state.runSnapshot
    : null;
  const active = starting || Boolean(state.activeRunId) || isActiveExecutionRun(selectedRun);
  const stopping = Boolean(stoppingRunId)
    || selectedRun?.status === "canceling"
    || state.runs.find((run) => run.id === state.activeRunId)?.status === "canceling";

  return useMemo(() => ({
    runs: state.runs,
    runsLoaded: state.runsLoaded,
    selectedRunId: state.selectedRunId,
    selectedRun,
    activeRunId: state.activeRunId,
    runSnapshot,
    active,
    starting,
    stopping,
    reloadRuns,
    refreshRun,
    startRun,
    stopRun,
    selectRun,
    clearSelection
  }), [
    active,
    clearSelection,
    refreshRun,
    reloadRuns,
    runSnapshot,
    selectRun,
    selectedRun,
    startRun,
    starting,
    state.activeRunId,
    state.runs,
    state.runsLoaded,
    state.selectedRunId,
    stopRun,
    stopping
  ]);
}

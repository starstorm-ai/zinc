import type { ExecutionRun, ExecutionSnapshot } from "@any-harness/execution-engine";

export interface ExecutionRunTrackerState {
  workflowId: string;
  runs: ExecutionRun[];
  runsLoaded: boolean;
  selectedRunId: string;
  activeRunId: string;
  runGraph: ExecutionSnapshot | null;
}

export type ExecutionRunTrackerAction =
  | { type: "workflow.selected"; workflowId: string }
  | { type: "runs.loaded"; runs: ExecutionRun[] }
  | { type: "run.started"; run: ExecutionRun }
  | { type: "run.selected"; runId: string }
  | { type: "run.removed"; runId: string }
  | { type: "selection.cleared" }
  | { type: "snapshot.received"; snapshot: ExecutionSnapshot };

export function createExecutionRunTrackerState(workflowId = ""): ExecutionRunTrackerState {
  return {
    workflowId,
    runs: [],
    runsLoaded: false,
    selectedRunId: "",
    activeRunId: "",
    runGraph: null
  };
}

export function reduceExecutionRunTracker(
  state: ExecutionRunTrackerState,
  action: ExecutionRunTrackerAction
): ExecutionRunTrackerState {
  if (action.type === "workflow.selected") {
    const selected = preferredRunForWorkflow(state.runs, action.workflowId);
    return {
      ...state,
      workflowId: action.workflowId,
      selectedRunId: selected?.id ?? "",
      activeRunId: selected && isActiveExecutionRun(selected) ? selected.id : newestActiveRun(state.runs, action.workflowId)?.id ?? "",
      runGraph: state.runGraph?.run.id === selected?.id ? state.runGraph : null
    };
  }

  if (action.type === "runs.loaded") {
    const runs = mergeExecutionRunsByRevision(state.runs, action.runs);
    const currentSelected = runs.find((run) => run.id === state.selectedRunId && run.workflowId === state.workflowId);
    const activeRun = runs.find((run) => run.id === state.activeRunId && isActiveExecutionRun(run))
      ?? newestActiveRun(runs, state.workflowId);
    const selected = currentSelected ?? activeRun ?? newestRun(runs, state.workflowId);
    return {
      ...state,
      runs,
      runsLoaded: true,
      selectedRunId: selected?.id ?? "",
      activeRunId: activeRun?.id ?? "",
      runGraph: state.runGraph?.run.id === selected?.id ? state.runGraph : null
    };
  }

  if (action.type === "run.started") {
    const runs = mergeExecutionRunsByRevision(state.runs, [action.run]);
    if (action.run.workflowId !== state.workflowId) return { ...state, runs };
    return {
      ...state,
      runs,
      selectedRunId: action.run.id,
      activeRunId: isActiveExecutionRun(action.run) ? action.run.id : "",
      runGraph: null
    };
  }

  if (action.type === "run.selected") {
    const selected = state.runs.find((run) => run.id === action.runId && run.workflowId === state.workflowId);
    return {
      ...state,
      selectedRunId: selected?.id ?? "",
      activeRunId: selected && isActiveExecutionRun(selected)
        ? selected.id
        : newestActiveRun(state.runs, state.workflowId)?.id ?? "",
      runGraph: state.runGraph?.run.id === selected?.id ? state.runGraph : null
    };
  }

  if (action.type === "run.removed") {
    const runs = state.runs.filter((run) => run.id !== action.runId);
    const removedSelected = state.selectedRunId === action.runId;
    const selected = removedSelected ? preferredRunForWorkflow(runs, state.workflowId) : undefined;
    return {
      ...state,
      runs,
      selectedRunId: removedSelected ? selected?.id ?? "" : state.selectedRunId,
      activeRunId: state.activeRunId === action.runId
        ? newestActiveRun(runs, state.workflowId)?.id ?? ""
        : state.activeRunId,
      runGraph: state.runGraph?.run.id === action.runId ? null : state.runGraph
    };
  }

  if (action.type === "selection.cleared") {
    return { ...state, selectedRunId: "", activeRunId: "", runGraph: null };
  }

  const snapshot = action.snapshot;
  const runs = mergeExecutionRunsByRevision(state.runs, [snapshot.run]);
  const currentRun = runs.find((run) => run.id === snapshot.run.id);
  const snapshotAccepted = currentRun?.revision === snapshot.run.revision;
  let activeRunId = state.activeRunId;
  if (snapshotAccepted && snapshot.run.workflowId === state.workflowId) {
    if (isActiveExecutionRun(snapshot.run) && (!activeRunId || state.selectedRunId === snapshot.run.id)) {
      activeRunId = snapshot.run.id;
    } else if (activeRunId === snapshot.run.id && !isActiveExecutionRun(snapshot.run)) {
      activeRunId = newestActiveRun(runs, state.workflowId)?.id ?? "";
    }
  }
  const selectedSnapshot = snapshot.run.workflowId === state.workflowId && snapshot.run.id === state.selectedRunId;
  const currentGraphIsNewer = state.runGraph?.run.id === snapshot.run.id
    && state.runGraph.run.revision > snapshot.run.revision;
  return {
    ...state,
    runs,
    activeRunId,
    runGraph: selectedSnapshot && snapshotAccepted && !currentGraphIsNewer ? snapshot : state.runGraph
  };
}

export function isActiveExecutionRun(run: ExecutionRun | undefined) {
  return run?.status === "created"
    || run?.status === "preparing"
    || run?.status === "running"
    || run?.status === "waiting"
    || run?.status === "canceling";
}

export function mergeExecutionRunsByRevision(current: ExecutionRun[], incoming: ExecutionRun[]) {
  const merged = new Map(current.map((run) => [run.id, run]));
  for (const run of incoming) {
    const existing = merged.get(run.id);
    if (!existing || existing.revision <= run.revision) merged.set(run.id, run);
  }
  return [...merged.values()].sort(compareRunsNewestFirst);
}

function preferredRunForWorkflow(runs: ExecutionRun[], workflowId: string) {
  return newestActiveRun(runs, workflowId) ?? newestRun(runs, workflowId);
}

function newestActiveRun(runs: ExecutionRun[], workflowId: string) {
  return runs.filter((run) => run.workflowId === workflowId && isActiveExecutionRun(run)).sort(compareRunsNewestFirst)[0];
}

function newestRun(runs: ExecutionRun[], workflowId: string) {
  return runs.filter((run) => run.workflowId === workflowId).sort(compareRunsNewestFirst)[0];
}

function compareRunsNewestFirst(left: ExecutionRun, right: ExecutionRun) {
  return right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id);
}

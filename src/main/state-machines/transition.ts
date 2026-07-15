import type { ControlScopeStatus, NodeExecutionStatus, NodeStatus, RunStatus } from "../../shared/types";

type RunEvent = "PREPARE" | "START" | "WAIT" | "UNWAIT" | "COMPLETE" | "FAIL" | "CANCEL" | "CANCELED";
type NodeEvent = "READY" | "START" | "WAIT" | "RESOLVE_WAIT" | "SUCCEED" | "FAIL" | "SKIP" | "CANCEL" | "CANCELED";
export type ExecutionEvent = "ACTIVATE" | "START" | "WAIT" | "WAKE" | "RETRY" | "SUCCEED" | "FAIL" | "SKIP" | "CANCEL" | "CANCELED" | "INTERRUPT";
export type ScopeEvent = "CLOSE" | "COMPLETE" | "FAIL" | "CANCEL";

const runTransitions: Record<RunStatus, Partial<Record<RunEvent, RunStatus>>> = {
  created: { PREPARE: "preparing", CANCEL: "canceling" },
  preparing: { START: "running", FAIL: "failed", CANCEL: "canceling" },
  running: { WAIT: "waiting", COMPLETE: "succeeded", FAIL: "failed", CANCEL: "canceling" },
  waiting: { UNWAIT: "running", FAIL: "failed", CANCEL: "canceling" },
  succeeded: {},
  failed: {},
  canceling: { CANCELED: "canceled" },
  canceled: {}
};

const nodeTransitions: Record<NodeStatus, Partial<Record<NodeEvent, NodeStatus>>> = {
  pending: { READY: "ready", SKIP: "skipped", CANCEL: "canceled" },
  ready: { START: "running", CANCEL: "canceled" },
  running: { WAIT: "waiting", SUCCEED: "succeeded", FAIL: "failed", CANCEL: "canceling" },
  waiting: { RESOLVE_WAIT: "running", CANCEL: "canceling" },
  succeeded: {},
  failed: {},
  skipped: {},
  canceling: { CANCELED: "canceled" },
  canceled: {}
};

const executionTransitions: Record<NodeExecutionStatus, Partial<Record<ExecutionEvent, NodeExecutionStatus>>> = {
  pending: { ACTIVATE: "ready", SKIP: "skipped", CANCEL: "canceled" },
  ready: { START: "running", SKIP: "skipped", CANCEL: "canceled", INTERRUPT: "failed" },
  running: { WAIT: "waiting", RETRY: "retrying", SUCCEED: "succeeded", FAIL: "failed", CANCEL: "canceling", INTERRUPT: "failed" },
  waiting: { WAKE: "ready", SUCCEED: "succeeded", FAIL: "failed", SKIP: "skipped", CANCEL: "canceling", INTERRUPT: "failed" },
  retrying: { ACTIVATE: "ready", FAIL: "failed", CANCEL: "canceling", INTERRUPT: "failed" },
  succeeded: {},
  failed: {},
  skipped: {},
  canceling: { CANCELED: "canceled" },
  canceled: {}
};

const scopeTransitions: Record<ControlScopeStatus, Partial<Record<ScopeEvent, ControlScopeStatus>>> = {
  open: { CLOSE: "closing", COMPLETE: "completed", FAIL: "failed", CANCEL: "canceled" },
  closing: { COMPLETE: "completed", FAIL: "failed", CANCEL: "canceled" },
  completed: {},
  failed: {},
  canceled: {}
};

export function transitionRun(state: RunStatus, event: RunEvent) {
  return transition(state, event, runTransitions);
}

export function transitionNode(state: NodeStatus, event: NodeEvent) {
  return transition(state, event, nodeTransitions);
}

export function transitionExecution(state: NodeExecutionStatus, event: ExecutionEvent) {
  return transition(state, event, executionTransitions);
}

export function transitionScope(state: ControlScopeStatus, event: ScopeEvent) {
  return transition(state, event, scopeTransitions);
}

function transition<TState extends string, TEvent extends string>(
  state: TState,
  event: TEvent,
  transitions: Record<TState, Partial<Record<TEvent, TState>>>
) {
  const next = transitions[state]?.[event];
  if (!next) {
    return { ok: false as const, state, reason: `Illegal transition ${state} -> ${event}` };
  }
  return { ok: true as const, state: next };
}

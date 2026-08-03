import type { ExecutionRunStatus, ExecutionScopeStatus, NodeAttemptStatus, NodeRunStatus } from "../model";

type RunEvent = "PREPARE" | "START" | "WAIT" | "UNWAIT" | "COMPLETE" | "FAIL" | "CANCEL" | "CANCELED";
type NodeEvent = "READY" | "START" | "WAIT" | "RESOLVE_WAIT" | "SUCCEED" | "FAIL" | "SKIP" | "CANCEL" | "CANCELED";
export type NodeAttemptEvent = "ACTIVATE" | "START" | "WAIT" | "WAKE" | "RETRY" | "SUCCEED" | "FAIL" | "SKIP" | "CANCEL" | "CANCELED" | "INTERRUPT";
export type ScopeEvent = "CLOSE" | "COMPLETE" | "FAIL" | "CANCEL";

const runTransitions: Record<ExecutionRunStatus, Partial<Record<RunEvent, ExecutionRunStatus>>> = {
  created: { PREPARE: "preparing", CANCEL: "canceling" },
  preparing: { START: "running", FAIL: "failed", CANCEL: "canceling" },
  running: { WAIT: "waiting", COMPLETE: "succeeded", FAIL: "failed", CANCEL: "canceling" },
  waiting: { UNWAIT: "running", FAIL: "failed", CANCEL: "canceling" },
  succeeded: {},
  failed: {},
  canceling: { CANCELED: "canceled" },
  canceled: {}
};

const nodeTransitions: Record<NodeRunStatus, Partial<Record<NodeEvent, NodeRunStatus>>> = {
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

const executionTransitions: Record<NodeAttemptStatus, Partial<Record<NodeAttemptEvent, NodeAttemptStatus>>> = {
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

const scopeTransitions: Record<ExecutionScopeStatus, Partial<Record<ScopeEvent, ExecutionScopeStatus>>> = {
  open: { CLOSE: "closing", COMPLETE: "completed", FAIL: "failed", CANCEL: "canceled" },
  closing: { COMPLETE: "completed", FAIL: "failed", CANCEL: "canceled" },
  completed: {},
  failed: {},
  canceled: {}
};

export function transitionRun(state: ExecutionRunStatus, event: RunEvent) {
  return transition(state, event, runTransitions);
}

export function transitionNode(state: NodeRunStatus, event: NodeEvent) {
  return transition(state, event, nodeTransitions);
}

export function transitionExecution(state: NodeAttemptStatus, event: NodeAttemptEvent) {
  return transition(state, event, executionTransitions);
}

export function transitionScope(state: ExecutionScopeStatus, event: ScopeEvent) {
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

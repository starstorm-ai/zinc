import type { NodeStatus, RunStatus } from "../../shared/types";

type RunEvent = "PREPARE" | "START" | "WAIT" | "UNWAIT" | "COMPLETE" | "FAIL" | "CANCEL" | "CANCELED";
type NodeEvent = "READY" | "START" | "WAIT" | "RESOLVE_WAIT" | "SUCCEED" | "FAIL" | "SKIP" | "CANCEL" | "CANCELED";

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

export function transitionRun(state: RunStatus, event: RunEvent) {
  return transition(state, event, runTransitions);
}

export function transitionNode(state: NodeStatus, event: NodeEvent) {
  return transition(state, event, nodeTransitions);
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

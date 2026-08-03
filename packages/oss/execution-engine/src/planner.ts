import type { ExecutionCommand } from "./commands";
import type { ExecutionSnapshot } from "./model";

export type ExecutionMutation = { type: "snapshot.replace"; snapshot: ExecutionSnapshot };

export type ExecutionEffect =
  | { type: "executor.invoke"; effectId: string; attemptId: string }
  | { type: "executor.cancel"; effectId: string; attemptId: string }
  | { type: "run.cancel-executors"; effectId: string; runId: string }
  | { type: "wakeup.schedule"; effectId: string; runId: string; at: string }
  | { type: "events.publish"; effectId: string; eventIds: string[] };

export interface TransitionPlan {
  runId: string;
  expectedRevision: number;
  events: readonly import("./model").ExecutionEvent[];
  mutations: readonly ExecutionMutation[];
  effects: readonly ExecutionEffect[];
  nextWakeAt?: string;
}

export interface PlanningContext {
  readonly now: string;
  nextId(prefix: string): string;
}

export interface ExecutionPlanner {
  plan(snapshot: ExecutionSnapshot, command: ExecutionCommand, context: PlanningContext): TransitionPlan;
}

export function replacementPlan(
  previous: ExecutionSnapshot,
  next: ExecutionSnapshot,
  effects: readonly ExecutionEffect[] = [],
): TransitionPlan {
  const previousEventIds = new Set(previous.events.map((event) => event.id));
  const events = next.events.filter((event) => !previousEventIds.has(event.id));
  return {
    runId: previous.run.id,
    expectedRevision: previous.run.revision,
    events,
    mutations: [{ type: "snapshot.replace", snapshot: next }],
    effects,
  };
}

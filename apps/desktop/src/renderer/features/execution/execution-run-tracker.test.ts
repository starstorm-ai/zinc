import { describe, expect, it } from "vitest";
import type { ExecutionRun, ExecutionSnapshot } from "@any-harness/execution-engine";
import {
  createExecutionRunTrackerState,
  isActiveExecutionRun,
  reduceExecutionRunTracker
} from "./execution-run-tracker";

describe("execution run tracker", () => {
  it("does not let an old run snapshot steal a newly started selection", () => {
    const oldRun = run("old", 8, "failed", "2026-01-01T00:00:00.000Z");
    const newRun = run("new", 1, "created", "2026-01-02T00:00:00.000Z");
    let state = reduceExecutionRunTracker(createExecutionRunTrackerState("workflow"), {
      type: "runs.loaded",
      runs: [oldRun]
    });
    state = reduceExecutionRunTracker(state, { type: "run.started", run: newRun });
    state = reduceExecutionRunTracker(state, { type: "snapshot.received", snapshot: graph(oldRun) });

    expect(state.selectedRunId).toBe("new");
    expect(state.activeRunId).toBe("new");
    expect(state.runGraph).toBeNull();
  });

  it("rejects an older revision that arrives after a newer snapshot", () => {
    const initial = run("run", 1, "created");
    let state = reduceExecutionRunTracker(createExecutionRunTrackerState("workflow"), {
      type: "run.started",
      run: initial
    });
    state = reduceExecutionRunTracker(state, {
      type: "snapshot.received",
      snapshot: graph(run("run", 5, "running"))
    });
    state = reduceExecutionRunTracker(state, {
      type: "snapshot.received",
      snapshot: graph(run("run", 3, "preparing"))
    });

    expect(state.runs.find((item) => item.id === "run")?.revision).toBe(5);
    expect(state.runGraph?.run.revision).toBe(5);
  });

  it("does not display a stale snapshot after the run list has a newer terminal revision", () => {
    let state = reduceExecutionRunTracker(createExecutionRunTrackerState("workflow"), {
      type: "run.started",
      run: run("run", 1, "created")
    });
    state = reduceExecutionRunTracker(state, {
      type: "runs.loaded",
      runs: [run("run", 5, "succeeded")]
    });
    state = reduceExecutionRunTracker(state, {
      type: "snapshot.received",
      snapshot: graph(run("run", 3, "running"))
    });

    expect(state.activeRunId).toBe("");
    expect(state.runGraph).toBeNull();
    expect(state.runs.find((item) => item.id === "run")?.revision).toBe(5);
  });

  it("keeps canceling runs active until they reach a terminal status", () => {
    expect(isActiveExecutionRun(run("run", 2, "canceling"))).toBe(true);
    expect(isActiveExecutionRun(run("run", 3, "canceled"))).toBe(false);

    let state = reduceExecutionRunTracker(createExecutionRunTrackerState("workflow"), {
      type: "run.started",
      run: run("run", 1, "running")
    });
    state = reduceExecutionRunTracker(state, {
      type: "snapshot.received",
      snapshot: graph(run("run", 2, "canceling"))
    });
    expect(state.activeRunId).toBe("run");
    state = reduceExecutionRunTracker(state, {
      type: "snapshot.received",
      snapshot: graph(run("run", 3, "canceled"))
    });
    expect(state.activeRunId).toBe("");
  });

  it("selects only runs from the newly selected workflow", () => {
    let state = reduceExecutionRunTracker(createExecutionRunTrackerState("workflow-a"), {
      type: "runs.loaded",
      runs: [
        run("a", 1, "failed", "2026-01-02T00:00:00.000Z", "workflow-a"),
        run("b", 1, "running", "2026-01-01T00:00:00.000Z", "workflow-b")
      ]
    });
    state = reduceExecutionRunTracker(state, { type: "workflow.selected", workflowId: "workflow-b" });

    expect(state.selectedRunId).toBe("b");
    expect(state.activeRunId).toBe("b");
    expect(state.runGraph).toBeNull();
  });
});

function run(
  id: string,
  revision: number,
  status: ExecutionRun["status"],
  createdAt = "2026-01-01T00:00:00.000Z",
  workflowId = "workflow"
) {
  return { id, revision, status, createdAt, workflowId, startNodeId: "agent" } as ExecutionRun;
}

function graph(runValue: ExecutionRun) {
  return { run: runValue, events: [] } as unknown as ExecutionSnapshot;
}

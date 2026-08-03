import { describe, expect, it } from "vitest";
import { MemoryExecutionStore } from "@any-harness/testing";
import type { ExecutionSnapshot } from "../model";
import { replacementPlan } from "../planner";

function snapshot(revision = 0): ExecutionSnapshot {
  return {
    run: { id: "run-1", revision, workflowId: "wf", workflowVersionId: "v1", startNodeId: "start", status: "created", initialInput: {}, workspaceRoot: "/workspace", createdAt: "2026-01-01T00:00:00.000Z" },
    workflow: { schemaVersion: 1, revision: 1, id: "wf", name: "Test", description: "", nodes: [], edges: [], settings: { maxConcurrency: 1, defaultTimeoutMs: 1000, workspaceMode: "shared" }, requiredCapabilities: [], contentHash: "hash" },
    nodeSummaries: [], events: [], attempts: [], tokens: [], scopes: [], joinArrivals: [], packets: [], stateSnapshots: [], stateUpdates: [],
  };
}

describe("ExecutionStore reliability contract", () => {
  it("atomically advances exactly one aggregate revision", async () => {
    const store = new MemoryExecutionStore();
    const before = snapshot();
    await store.create(before);
    const next = snapshot(1);
    next.run.status = "running";
    await expect(store.commit(replacementPlan(before, next))).resolves.toEqual({ revision: 1 });
    expect((await store.load("run-1")).run.status).toBe("running");
  });

  it("rejects a stale concurrent transition without partial mutation", async () => {
    const store = new MemoryExecutionStore();
    const before = snapshot();
    await store.create(before);
    await store.commit(replacementPlan(before, snapshot(1)));
    await expect(store.commit(replacementPlan(before, snapshot(1)))).rejects.toMatchObject({ code: "EXECUTION_REVISION_CONFLICT" });
    expect((await store.load("run-1")).run.revision).toBe(1);
  });
});

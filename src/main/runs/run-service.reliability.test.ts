import { describe, expect, it } from "vitest";
import type { NodeExecutionOutcome, NodeExecutor } from "../nodes/core/node-executor";
import { NodeExecutorRegistry } from "../nodes/core/node-executor-registry";
import { createMemoryStore, waitFor, workflowGraph } from "../testing/runtime-fixtures";
import { WorkflowService } from "../workflows/workflow-service";
import { RunService } from "./run-service";

describe("RunService reliability", () => {
  it("retries before creating a failure token", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    let calls = 0;
    const executor: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute() {
        calls += 1;
        if (calls === 1) return failed("transient", true);
        return passed("recovered");
      }
    };
    const runs = new RunService(store, workflows, new NodeExecutorRegistry([executor]));
    const graph = workflowGraph({
      nodes: [{ id: "work", type: "shell", retry: { maxAttempts: 2 } }, { id: "done", type: "shell" }, { id: "failure", type: "shell" }],
      edges: [
        { from: "work", to: "done", outlet: "success" },
        { from: "work", to: "failure", outlet: "failure" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, startNodeId: "work", payload: {} });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "work").map((item) => item.status)).toEqual(["failed", "succeeded"]);
    expect(snapshot.tokens.filter((token) => token.sourceOutlet === "failure")).toHaveLength(0);
    expect(snapshot.nodes.find((item) => item.workflowNodeId === "failure")?.status).toBe("skipped");
  });

  it("cancels an interrupted execution on restart instead of replaying external work", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const blocked: NodeExecutor = { nodeTypes: ["shell"], execute: () => new Promise(() => undefined) };
    const first = new RunService(store, workflows, new NodeExecutorRegistry([blocked]));
    const graph = workflowGraph({
      nodes: [{ id: "work", type: "shell", retry: { maxAttempts: 2 }, io: { bindings: [{ target: "/command", value: { kind: "literal", value: "echo" } }] } }],
      edges: []
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await first.createAndStart({ workflowId: workflow.id, startNodeId: "work", payload: {} });
    await waitFor(async () => (await store.load()).nodeExecutions.some((item) => item.workflowNodeId === "work" && item.status === "running"));

    let replayed = false;
    const recovered: NodeExecutor = { nodeTypes: ["shell"], async execute() { replayed = true; return passed("recovered"); } };
    const service = new RunService(store, workflows, new NodeExecutorRegistry([recovered]));
    await service.recoverActiveRuns();

    const snapshot = await service.getRunGraph(run.id);
    expect(snapshot.run.status).toBe("canceled");
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "work")).toEqual([
      expect.objectContaining({ status: "canceled", errorJson: expect.objectContaining({ code: "RUN_CANCELED" }) })
    ]);
    expect(snapshot.events.at(-1)?.type).toBe("run.recovered.canceled");
    expect(replayed).toBe(false);
  });

  it("cancels a waiting workflow and makes repeated cancellation idempotent", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const waiting: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute() { return { status: "waiting", reason: "blocked", selectedOutlets: [] }; }
    };
    const cancelRun = async () => undefined;
    const executor = { ...waiting, cancelRun };
    const service = new RunService(store, workflows, new NodeExecutorRegistry([executor]));
    const workflow = await workflows.createDraft({ graph: workflowGraph({ nodes: [{ id: "work", type: "shell" }], edges: [] }) });
    await workflows.publish(workflow.id);
    const run = await service.createAndStart({ workflowId: workflow.id, startNodeId: "work", payload: {} });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "waiting");

    await service.cancelRun(run.id, "test stop");
    await service.cancelRun(run.id, "test stop again");

    const snapshot = await service.getRunGraph(run.id);
    expect(snapshot.run.status).toBe("canceled");
    expect(snapshot.executions.at(-1)?.status).toBe("canceled");
    expect(snapshot.nodes.find((node) => node.workflowNodeId === "work")?.status).toBe("canceled");
    expect(snapshot.scopes.every((scope) => scope.status === "canceled")).toBe(true);
    expect(snapshot.events.filter((event) => event.type === "run.canceled")).toHaveLength(1);
  });

  it("marks nodes that never ran as skipped after an unhandled failure", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const executor: NodeExecutor = { nodeTypes: ["shell"], async execute() { return failed("terminal", false); } };
    const runs = new RunService(store, workflows, new NodeExecutorRegistry([executor]));
    const graph = workflowGraph({
      nodes: [{ id: "work", type: "shell" }, { id: "later", type: "shell" }],
      edges: [
        { from: "work", to: "later", outlet: "success" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, startNodeId: "work", payload: {} });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "failed");

    const snapshot = await runs.getRunGraph(run.id);
    expect(snapshot.nodes.find((item) => item.workflowNodeId === "work")?.status).toBe("failed");
    expect(snapshot.nodes.find((item) => item.workflowNodeId === "later")?.status).toBe("skipped");
  });
});

function passed(summary: string): NodeExecutionOutcome {
  return { status: "succeeded", output: { exitCode: 0, processStatus: "completed", stdout: summary, stderr: "" }, selectedOutlets: ["success"] };
}

function failed(summary: string, retryable: boolean): NodeExecutionOutcome {
  return {
    status: "failed", output: { exitCode: 1, processStatus: "failed", stdout: "", stderr: summary },
    error: { code: "TEST", message: summary }, retryable, selectedOutlets: ["failure"]
  };
}

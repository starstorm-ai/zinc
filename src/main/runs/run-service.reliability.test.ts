import { describe, expect, it } from "vitest";
import type { NodeExecutionOutcome, NodeExecutor } from "../nodes/core/node-executor";
import { NodeExecutorRegistry } from "../nodes/core/node-executor-registry";
import { createMemoryStore, fakeGit, startNode, waitFor, workflowGraph } from "../testing/runtime-fixtures";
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
    const runs = new RunService(store, workflows, fakeGit, new NodeExecutorRegistry([executor]));
    const graph = workflowGraph({
      nodes: [startNode(), { id: "work", type: "shell", retry: { maxAttempts: 2 } }, { id: "done", type: "report" }, { id: "failure", type: "report" }],
      edges: [
        { from: "start", to: "work", outlet: "default" },
        { from: "work", to: "done", outlet: "success" },
        { from: "work", to: "failure", outlet: "failure" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, payload: {} });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "work").map((item) => item.status)).toEqual(["failed", "succeeded"]);
    expect(snapshot.tokens.filter((token) => token.sourceOutlet === "failure")).toHaveLength(0);
    expect(snapshot.nodes.find((item) => item.workflowNodeId === "failure")?.status).toBe("skipped");
  });

  it("recovers an interrupted execution from its immutable input packet", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const blocked: NodeExecutor = { nodeTypes: ["shell"], execute: () => new Promise(() => undefined) };
    const first = new RunService(store, workflows, fakeGit, new NodeExecutorRegistry([blocked]));
    const graph = workflowGraph({
      nodes: [startNode(), { id: "work", type: "shell", retry: { maxAttempts: 2 }, io: { bindings: [{ target: "/command", value: { kind: "literal", value: "echo" } }] } }],
      edges: [{ from: "start", to: "work", outlet: "default" }]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await first.createAndStart({ workflowId: workflow.id, payload: {} });
    await waitFor(async () => (await store.load()).nodeExecutions.some((item) => item.workflowNodeId === "work" && item.status === "running"));

    const recovered: NodeExecutor = { nodeTypes: ["shell"], async execute() { return passed("recovered"); } };
    const service = new RunService(store, workflows, fakeGit, new NodeExecutorRegistry([recovered]));
    await service.recoverActiveRuns();
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await service.getRunGraph(run.id);
    const attempts = snapshot.executions.filter((item) => item.workflowNodeId === "work");
    expect(attempts).toHaveLength(2);
    expect(snapshot.packets.find((item) => item.id === attempts[0].inputPacketId)?.valueJson).toEqual(snapshot.packets.find((item) => item.id === attempts[1].inputPacketId)?.valueJson);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "start")).toHaveLength(1);
  });

  it("marks nodes that never ran as skipped after an unhandled failure", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const executor: NodeExecutor = { nodeTypes: ["shell"], async execute() { return failed("terminal", false); } };
    const runs = new RunService(store, workflows, fakeGit, new NodeExecutorRegistry([executor]));
    const graph = workflowGraph({
      nodes: [startNode(), { id: "work", type: "shell" }, { id: "later", type: "report" }],
      edges: [
        { from: "start", to: "work", outlet: "default" },
        { from: "work", to: "later", outlet: "success" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, payload: {} });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "failed");

    const snapshot = await runs.getRunGraph(run.id);
    expect(snapshot.nodes.find((item) => item.workflowNodeId === "work")?.status).toBe("failed");
    expect(snapshot.nodes.find((item) => item.workflowNodeId === "later")?.status).toBe("skipped");
  });
});

function passed(summary: string): NodeExecutionOutcome {
  return { status: "succeeded", output: { status: "pass", summary, result: { processStatus: "completed", stdout: summary, stderr: "" } }, selectedOutlets: ["success"] };
}

function failed(summary: string, retryable: boolean): NodeExecutionOutcome {
  return {
    status: "failed", output: { status: "failure", summary, result: { processStatus: "failed", stdout: "", stderr: summary }, error: { code: "TEST", message: summary, retryable } },
    error: { code: "TEST", message: summary }, retryable, selectedOutlets: ["failure"]
  };
}

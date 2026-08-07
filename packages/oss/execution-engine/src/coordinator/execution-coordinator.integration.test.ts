import { describe, expect, it } from "vitest";
import { BUILTIN_NODE_KINDS, createDefaultNodeDefinitions } from "@any-harness/node-schema";
import { compileWorkflow, documentFromEditableGraph, validateCompiledWorkflow, type WorkflowVersion } from "@any-harness/workflow";
import { DeterministicIdGenerator, FakeClock, MemoryExecutionStore, workflowGraph } from "@any-harness/testing";
import { NodeExecutorRegistry } from "../executors/node-executor-registry";
import type { NodeExecutor, NodeOutcome } from "../executors/node-executor";
import type { ExpressionEvaluator } from "../evaluation/evaluator";
import { ExecutionCoordinator } from "./execution-coordinator";

function createFixture(outcome: NodeOutcome | ((attempt: number, nodeId: string, context: Parameters<NodeExecutor["execute"]>[0]) => NodeOutcome | Promise<NodeOutcome>)) {
  const clock = new FakeClock();
  const ids = new DeterministicIdGenerator("engine");
  const graph = workflowGraph({
    nodes: [
      { id: "first", kind: BUILTIN_NODE_KINDS.shell },
      { id: "second", kind: BUILTIN_NODE_KINDS.shell },
    ],
    edges: [{ from: "first", to: "second", outlet: "success" }],
  });
  const document = documentFromEditableGraph(graph, { revision: 1, createdAt: clock.now(), updatedAt: clock.now() });
  const compiledWorkflow = compileWorkflow(document);
  const version: WorkflowVersion = {
    id: "version-1", workflowId: graph.id, version: 1, compiledWorkflow,
    validation: validateCompiledWorkflow(compiledWorkflow, createDefaultNodeDefinitions()), createdAt: clock.now(),
  };
  const executor: NodeExecutor = {
    nodeKinds: [BUILTIN_NODE_KINDS.shell],
    execute: async (context) => typeof outcome === "function" ? outcome(context.attempt, context.node.id, context) : structuredClone(outcome),
  };
  const store = new MemoryExecutionStore();
  const coordinator = new ExecutionCoordinator(
    store,
    { getRunnableVersion: async () => version },
    new NodeExecutorRegistry([executor]),
    noExpressions,
    clock,
    ids,
    () => "/workspace",
    { schedule: (_at, task) => queueMicrotask(task) },
  );
  return { coordinator, store, graph, version };
}

const noExpressions: ExpressionEvaluator = { evaluate: () => { throw new Error("Expression not expected in this fixture"); } };

function waitForEvent(coordinator: ExecutionCoordinator, eventType: string): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = coordinator.events.subscribe((event) => {
      if (event.type !== eventType) return;
      unsubscribe();
      resolve();
    });
  });
}

describe("ExecutionCoordinator", () => {
  it("rejects workflows whose commercial capability is not installed", async () => {
    const { coordinator, version } = createFixture({
      status: "succeeded",
      output: { exitCode: 0, processStatus: "completed", stdout: "ok", stderr: "" },
      outlets: ["success"],
    });
    version.compiledWorkflow.requiredCapabilities = ["execution.parallel@1"];
    await expect(coordinator.createAndStart({ workflowId: "wf_test", startNodeId: "first", payload: {} }))
      .rejects.toMatchObject({ code: "CAPABILITY_NOT_AVAILABLE" });
  });

  it("runs a two-node workflow through immutable snapshots", async () => {
    const { coordinator } = createFixture({
      status: "succeeded",
      output: { exitCode: 0, processStatus: "completed", stdout: "ok", stderr: "" },
      outlets: ["success"],
    });
    const completed = waitForEvent(coordinator, "run.completed");
    const run = await coordinator.createAndStart({ workflowId: "wf_test", startNodeId: "first", payload: {} });
    await completed;
    const snapshot = await coordinator.getRunGraph(run.id);
    expect(snapshot.run.status).toBe("succeeded");
    expect(snapshot.attempts.map((item) => [item.workflowNodeId, item.status])).toEqual([
      ["first", "succeeded"], ["second", "succeeded"],
    ]);
    expect(snapshot.run.revision).toBeGreaterThan(1);
  });

  it("serializes concurrent event writes for one execution aggregate", async () => {
    const { coordinator } = createFixture(async (_attempt, _nodeId, context) => {
      await Promise.all(Array.from({ length: 10 }, (_value, index) =>
        context.emit("agent.protocol", { index })
      ));
      return {
        status: "succeeded",
        output: { exitCode: 0, processStatus: "completed", stdout: "ok", stderr: "" },
        outlets: ["success"],
      };
    });
    const completed = waitForEvent(coordinator, "run.completed");
    const run = await coordinator.createAndStart({ workflowId: "wf_test", startNodeId: "first", payload: {} });
    await completed;

    const snapshot = await coordinator.getRunGraph(run.id);
    expect(snapshot.run.status).toBe("succeeded");
    expect(snapshot.events.filter((event) => event.type === "agent.protocol")).toHaveLength(20);
    expect(snapshot.events.some((event) => event.type === "node.failed")).toBe(false);
  });

  it("keeps node Agent threads isolated and reuses each node thread on later runs", async () => {
    const downstreamThreadIds: Array<string | undefined> = [];
    const { coordinator } = createFixture(async (_attempt, nodeId, context) => {
      if (nodeId === "first") await context.emit("agent.message", { role: "agent", content: "First turn", threadId: "thread-first" });
      if (nodeId === "second") {
        downstreamThreadIds.push(context.snapshot.run.agentThreadIds?.second);
        await context.emit("agent.message", { role: "agent", content: "Second turn", threadId: "thread-second" });
      }
      return {
        status: "succeeded",
        output: { exitCode: 0, processStatus: "completed", stdout: "ok", stderr: "" },
        outlets: ["success"],
      };
    });
    const firstCompleted = waitForEvent(coordinator, "run.completed");
    const firstRun = await coordinator.createAndStart({ workflowId: "wf_test", startNodeId: "first", payload: {} });
    await firstCompleted;
    const firstSnapshot = await coordinator.getRunGraph(firstRun.id);

    const secondCompleted = waitForEvent(coordinator, "run.completed");
    await coordinator.createAndStart({ workflowId: "wf_test", startNodeId: "first", payload: {} });
    await secondCompleted;

    expect(firstSnapshot.run.agentThreadIds).toEqual({ first: "thread-first", second: "thread-second" });
    expect(downstreamThreadIds).toEqual([undefined, "thread-second"]);
  });

  it("retries a retryable failure before routing success", async () => {
    const { coordinator, graph, version } = createFixture((attempt, nodeId) => nodeId === "first" && attempt === 1
      ? {
          status: "failed",
          output: { exitCode: 1, processStatus: "failed", stdout: "", stderr: "retry" },
          error: { code: "TEMP", message: "retry" },
          retryable: true,
          outlets: ["failure"],
        }
      : {
          status: "succeeded",
          output: { exitCode: 0, processStatus: "completed", stdout: "recovered", stderr: "" },
          outlets: ["success"],
        });
    version.compiledWorkflow.nodes[0].retry = { maxAttempts: 2 };
    const completed = waitForEvent(coordinator, "run.completed");
    const run = await coordinator.createAndStart({ workflowId: graph.id, startNodeId: "first", payload: {} });
    await completed;
    const snapshot = await coordinator.getRunGraph(run.id);
    expect(snapshot.attempts.filter((item) => item.workflowNodeId === "first")).toHaveLength(2);
    expect(snapshot.run.status).toBe("succeeded");
  });

  it("moves a waiting execution to canceled through the coordinator", async () => {
    const { coordinator } = createFixture({ status: "waiting", reason: "external", outlets: [] });
    const waiting = waitForEvent(coordinator, "node.waiting");
    const run = await coordinator.createAndStart({ workflowId: "wf_test", startNodeId: "first", payload: {} });
    await waiting;
    await coordinator.cancelRun(run.id, "test cancel");
    expect((await coordinator.getRunGraph(run.id)).run.status).toBe("canceled");
  });
});

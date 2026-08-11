import { describe, expect, it, vi } from "vitest";
import { BUILTIN_NODE_KINDS, createDefaultNodeDefinitions } from "@any-harness/node-schema";
import { compileWorkflow, documentFromEditableGraph, validateCompiledWorkflow, type WorkflowVersion } from "@any-harness/workflow";
import { ControllableExecutor, DeterministicIdGenerator, FakeClock, MemoryExecutionStore, workflowGraph } from "@any-harness/testing";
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

function createControlledFixture() {
  const clock = new FakeClock();
  const ids = new DeterministicIdGenerator("control");
  const graph = workflowGraph({
    nodes: [
      { id: "first", kind: BUILTIN_NODE_KINDS.shell },
      { id: "left", kind: BUILTIN_NODE_KINDS.shell },
      { id: "right", kind: BUILTIN_NODE_KINDS.shell },
      { id: "last", kind: BUILTIN_NODE_KINDS.shell },
    ],
    edges: [
      { from: "first", to: "left", outlet: "success" },
      { from: "first", to: "right", outlet: "success" },
      { from: "left", to: "last", outlet: "success" },
      { from: "right", to: "last", outlet: "success" },
    ],
  });
  const document = documentFromEditableGraph(graph, { revision: 1, createdAt: clock.now(), updatedAt: clock.now() });
  const compiledWorkflow = compileWorkflow(document);
  const version: WorkflowVersion = {
    id: "version-control", workflowId: graph.id, version: 1, compiledWorkflow,
    validation: validateCompiledWorkflow(compiledWorkflow, createDefaultNodeDefinitions()), createdAt: clock.now(),
  };
  const executor = new ControllableExecutor([BUILTIN_NODE_KINDS.shell]);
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
  return { coordinator, executor, graph };
}

const shellSuccess: NodeOutcome = {
  status: "succeeded",
  output: { exitCode: 0, processStatus: "completed", stdout: "ok", stderr: "" },
  outlets: ["success"],
};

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

  it("pauses at a safe boundary without claiming downstream work", async () => {
    const { coordinator, executor, graph } = createControlledFixture();
    const run = await coordinator.createAndStart({ workflowId: graph.id, startNodeId: "first", payload: {} });
    const first = await executor.nextInvocation();
    await coordinator.pauseRun(run.id);
    expect((await coordinator.getRunGraph(run.id)).run.control?.mode).toBe("pause_requested");

    const paused = waitForEvent(coordinator, "run.paused");
    first.complete(shellSuccess);
    await paused;
    const snapshot = await coordinator.getRunGraph(run.id);
    expect(snapshot.run.control?.mode).toBe("paused");
    expect(snapshot.attempts.map((item) => item.workflowNodeId)).toEqual(["first"]);
    expect(snapshot.tokens.filter((item) => item.status === "available")).toHaveLength(2);
  });

  it("steps the complete ready frontier and pauses before its descendants", async () => {
    const { coordinator, executor, graph } = createControlledFixture();
    const run = await coordinator.createAndStart({ workflowId: graph.id, startNodeId: "first", payload: {} });
    const first = await executor.nextInvocation();
    await coordinator.pauseRun(run.id);
    const pausedAfterFirst = waitForEvent(coordinator, "run.paused");
    first.complete(shellSuccess);
    await pausedAfterFirst;

    await coordinator.stepRun(run.id);
    const [left, right] = await Promise.all([executor.nextInvocation(), executor.nextInvocation()]);
    expect(new Set([left.context.node.id, right.context.node.id])).toEqual(new Set(["left", "right"]));
    left.complete(shellSuccess);
    await Promise.resolve();
    expect((await coordinator.getRunGraph(run.id)).run.control?.mode).toBe("stepping");
    const pausedAfterFrontier = waitForEvent(coordinator, "run.step.completed");
    right.complete(shellSuccess);
    await pausedAfterFrontier;

    const snapshot = await coordinator.getRunGraph(run.id);
    expect(snapshot.run.control?.mode).toBe("paused");
    expect(snapshot.attempts.filter((item) => item.workflowNodeId === "last")).toHaveLength(0);
    expect(snapshot.tokens.filter((item) => item.targetNodeId === "last" && item.status === "available")).toHaveLength(2);
  });

  it("creates a new run when restarting and preserves submitted entry input", async () => {
    const { coordinator, graph } = createFixture(shellSuccess);
    const completed = waitForEvent(coordinator, "run.completed");
    const source = await coordinator.createAndStart({
      workflowId: graph.id,
      startNodeId: "first",
      payload: { commandLine: "echo hello" },
      submittedInput: { commandLine: "echo hello" },
      inputSource: "manual",
    });
    await completed;
    const restarted = await coordinator.rerun(source.id);
    expect(restarted.id).not.toBe(source.id);
    expect(restarted.lineage).toMatchObject({ creationMode: "rerun", sourceRunId: source.id, rootRunId: source.id });
    expect(restarted.entry).toMatchObject({ inputSource: "manual", submittedInput: { commandLine: "echo hello" } });
    expect((await coordinator.getRunGraph(source.id)).run.status).toBe("succeeded");
  });

  it("restarts with every source Agent thread except threads explicitly cleared by the UI", async () => {
    const invocationThreads: Array<{ nodeId: string; threads: Record<string, string> }> = [];
    let phase = "source";
    const { coordinator, graph } = createFixture(async (_attempt, nodeId, context) => {
      invocationThreads.push({ nodeId, threads: { ...(context.snapshot.run.agentThreadIds ?? {}) } });
      if (phase === "source") {
        await context.emit("agent.message", {
          role: "agent",
          content: nodeId,
          threadId: `thread-${nodeId}`,
        });
      }
      return shellSuccess;
    });
    const sourceCompleted = waitForEvent(coordinator, "run.completed");
    const source = await coordinator.createAndStart({ workflowId: graph.id, startNodeId: "first", payload: {} });
    await sourceCompleted;

    phase = "restart";
    invocationThreads.length = 0;
    const restartedCompleted = waitForEvent(coordinator, "run.completed");
    const restarted = await coordinator.rerun(source.id, { second: "thread-second" });
    await restartedCompleted;

    expect(restarted.agentThreadIds).toEqual({ first: "thread-first" });
    expect(invocationThreads).toEqual([
      { nodeId: "first", threads: { first: "thread-first" } },
      { nodeId: "second", threads: { first: "thread-first" } },
    ]);
  });

  it("recomputes a failed node input from the current upstream snapshot before retrying", async () => {
    const retryInputs: unknown[] = [];
    const { coordinator, graph, version } = createFixture((attempt, nodeId, context) => {
      if (nodeId === "second") retryInputs.push(context.input);
      if (nodeId === "second" && attempt === 1) {
        return {
          status: "failed",
          output: { exitCode: 1, processStatus: "failed", stdout: "", stderr: "failed" },
          error: { code: "TEST_FAILURE", message: "failed" },
          retryable: false,
          outlets: ["failure"],
        };
      }
      return {
        status: "succeeded",
        output: { exitCode: 0, processStatus: "completed", stdout: nodeId === "first" ? "upstream value" : "ok", stderr: "" },
        outlets: ["success"],
      };
    });
    const second = version.compiledWorkflow.nodes.find((node) => node.id === "second")!;
    second.io.bindings = [
      ...second.io.bindings.filter((binding) => binding.target !== "/commandLine"),
      { target: "/commandLine", value: { kind: "path", source: "source.output.stdout" } },
    ];
    const failed = waitForEvent(coordinator, "node.failed");
    const run = await coordinator.createAndStart({ workflowId: graph.id, startNodeId: "first", payload: {} });
    await failed;
    const before = await coordinator.getRunGraph(run.id);
    const failedAttempt = before.attempts.find((attempt) => attempt.workflowNodeId === "second" && attempt.status === "failed")!;
    const actions = await coordinator.getNodeExecutionActions({ workflowId: graph.id, nodeId: "second", runId: run.id });
    expect(actions.retry).toEqual({ enabled: true, attemptId: failedAttempt.id });

    await coordinator.retryAttempt(run.id, failedAttempt.id);
    await vi.waitFor(async () => {
      expect((await coordinator.getRunGraph(run.id)).run.status).toBe("succeeded");
    });
    expect(retryInputs).toEqual([
      expect.objectContaining({ commandLine: "upstream value" }),
      expect.objectContaining({ commandLine: "upstream value" }),
    ]);
    expect((await coordinator.getRunGraph(run.id)).run.status).toBe("succeeded");
  });
});

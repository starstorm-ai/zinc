import { describe, expect, it } from "vitest";
import type { UiWorkflowGraph } from "../../shared/types";
import type { GitServicePort } from "../ports";
import { createEmptyStoreShape, type HarnessStoreShape } from "../store/json-store";
import type { NodeExecutor } from "../nodes/core/node-executor";
import { NodeExecutorRegistry } from "../nodes/core/node-executor-registry";
import { createDefaultControlNodeHandlers } from "../nodes/control/control-node-handler";
import { WorkflowService } from "../workflows/workflow-service";
import { RunService } from "./run-service";

describe("RunService reliability", () => {
  it("does not lose a downstream pump request when built-in nodes finish immediately", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const unusedExecutor: NodeExecutor = { nodeTypes: ["shell"], async execute() { return { status: "succeeded", output: {} }; } };
    const runs = createRunService(store, workflows, unusedExecutor);
    const workflow = await workflows.createDraft({ graph: immediateControlGraph() });

    const run = await runs.createAndStart({ workflowId: workflow.id, inputJson: { repoPath: process.cwd() } });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    expect(snapshot.executions.map((item) => `${item.workflowNodeId}:${item.status}`)).toEqual([
      "start:succeeded",
      "gate:succeeded",
      "report:succeeded"
    ]);
    expect(snapshot.tokens.every((token) => token.status === "consumed")).toBe(true);
  });

  it("waitAll records every branch arrival before failing the join", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const executor: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute(context) {
        await delay(context.node.id === "branch_b" ? 8 : 2);
        if (context.node.id === "branch_a") return { status: "failed", error: { code: "TEST_FAILURE", message: "branch failed" }, retryable: false };
        return { status: "succeeded", output: { branch: context.node.id } };
      }
    };
    const runs = createRunService(store, workflows, executor);
    const workflow = await workflows.createDraft({ graph: parallelGraph("all", "waitAll") });

    const run = await runs.createAndStart({ workflowId: workflow.id, inputJson: { repoPath: process.cwd() } });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "failed");

    const snapshot = await runs.getRunGraph(run.id);
    expect(snapshot.joinArrivals).toHaveLength(2);
    expect(snapshot.joinArrivals.map((item) => item.status).sort()).toEqual(["failed", "succeeded"]);
    expect(snapshot.executions.find((item) => item.workflowNodeId === "join" && item.status === "failed")).toMatchObject({
      status: "failed",
      errorJson: { code: "PARALLEL_BRANCH_FAILED" }
    });
  });

  it("join any releases the first successful branch and cancels its sibling", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const pending = new Map<string, (outcome: { status: "canceled"; reason: string }) => void>();
    const executor: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute(context) {
        if (context.node.id === "branch_a") {
          await delay(2);
          return { status: "succeeded", output: { winner: true } };
        }
        return new Promise((resolve) => pending.set(context.executionId, resolve));
      },
      async cancelExecution(executionId) {
        pending.get(executionId)?.({ status: "canceled", reason: "join any released" });
        pending.delete(executionId);
      }
    };
    const runs = createRunService(store, workflows, executor);
    const workflow = await workflows.createDraft({ graph: parallelGraph("any", "failFast") });

    const run = await runs.createAndStart({ workflowId: workflow.id, inputJson: { repoPath: process.cwd() } });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    expect(snapshot.executions.find((item) => item.workflowNodeId === "branch_b")?.status).toBe("canceled");
    expect(snapshot.executions.find((item) => item.workflowNodeId === "join")?.outputJson).toMatchObject({ waitFor: "any", winnerBranchId: "left" });
  });

  it("recovers an interrupted execution as a new attempt without rerunning its predecessor", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const blocked: NodeExecutor = { nodeTypes: ["shell"], execute: () => new Promise(() => undefined) };
    const firstService = createRunService(store, workflows, blocked);
    const graph = sequentialGraph();
    const workflow = await workflows.createDraft({ graph });
    const run = await firstService.createAndStart({ workflowId: workflow.id, inputJson: { repoPath: process.cwd() } });
    await waitFor(async () => (await store.load()).nodeExecutions.some((item) => item.runId === run.id && item.workflowNodeId === "work" && item.status === "running"));

    const recoveredExecutor: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute() { return { status: "succeeded", output: { recovered: true } }; }
    };
    const recoveredService = createRunService(store, workflows, recoveredExecutor);
    await recoveredService.recoverActiveRuns();
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await recoveredService.getRunGraph(run.id);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "start")).toHaveLength(1);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "work")).toEqual([
      expect.objectContaining({ attempt: 1, status: "failed", errorJson: expect.objectContaining({ code: "ORCHESTRATOR_RESTARTED" }) }),
      expect.objectContaining({ attempt: 2, status: "succeeded", outputJson: { recovered: true } })
    ]);
  });
});

function createRunService(store: ReturnType<typeof createMemoryStore>, workflows: WorkflowService, executor: NodeExecutor) {
  return new RunService(store, workflows, fakeGit, new NodeExecutorRegistry([executor]), createDefaultControlNodeHandlers());
}

function parallelGraph(waitFor: "all" | "any", failPolicy: "failFast" | "waitAll" | "continueOnError"): UiWorkflowGraph {
  const shellConfig = { command: { mode: "argv", command: "node", args: ["--version"] }, cwdStrategy: "workspaceRoot", permissions: { destructiveCommands: "deny" } };
  return {
    id: `wf_parallel_${waitFor}_${failPolicy}`,
    name: "Parallel reliability",
    inputs: {},
    settings: { maxConcurrency: 4, defaultTimeoutSec: 5, workspaceMode: "isolatedPerRun" },
    nodes: [
      { id: "start", type: "start", name: "Start", config: {}, x: 0, y: 0 },
      { id: "parallel", type: "parallel", name: "Parallel", config: { joinId: "join", maxConcurrency: 2, failPolicy }, x: 100, y: 0 },
      { id: "branch_a", type: "shell", name: "A", config: shellConfig, x: 200, y: -60 },
      { id: "branch_b", type: "shell", name: "B", config: shellConfig, x: 200, y: 60 },
      { id: "join", type: "join", name: "Join", config: { gatewayId: "parallel", mode: "parallel", waitFor }, x: 300, y: 0 },
      { id: "report", type: "report", name: "Report", config: {}, x: 400, y: 0 }
    ],
    edges: [
      { id: "e1", from: "start", to: "parallel" },
      { id: "e2", from: "parallel", to: "branch_a", outlet: "left" },
      { id: "e3", from: "parallel", to: "branch_b", outlet: "right" },
      { id: "e4", from: "branch_a", to: "join" },
      { id: "e5", from: "branch_b", to: "join" },
      { id: "e6", from: "join", to: "report" }
    ]
  };
}

function sequentialGraph(): UiWorkflowGraph {
  return {
    id: "wf_recovery",
    name: "Recovery",
    inputs: {},
    settings: { maxConcurrency: 1, defaultTimeoutSec: 5, workspaceMode: "shared" },
    nodes: [
      { id: "start", type: "start", name: "Start", config: {}, x: 0, y: 0 },
      { id: "work", type: "shell", name: "Work", config: { command: { mode: "argv", command: "node", args: ["--version"] }, cwdStrategy: "workspaceRoot", permissions: { destructiveCommands: "deny" } }, x: 100, y: 0 }
    ],
    edges: [{ id: "e1", from: "start", to: "work" }]
  };
}

function immediateControlGraph(): UiWorkflowGraph {
  return {
    id: "wf_immediate_control",
    name: "Immediate control flow",
    inputs: {},
    settings: { maxConcurrency: 1, defaultTimeoutSec: 5, workspaceMode: "shared" },
    nodes: [
      { id: "start", type: "start", name: "Start", config: {}, x: 0, y: 0 },
      { id: "gate", type: "if", name: "Gate", config: { expression: "true" }, x: 100, y: 0 },
      { id: "report", type: "report", name: "Report", config: {}, x: 200, y: -40 },
      { id: "skipped", type: "report", name: "Skipped", config: {}, x: 200, y: 40 }
    ],
    edges: [
      { id: "e1", from: "start", to: "gate" },
      { id: "e2", from: "gate", to: "report", outlet: "true" },
      { id: "e3", from: "gate", to: "skipped", outlet: "false" }
    ]
  };
}

const fakeGit: GitServicePort = {
  async inspectRepository(repoPath) { return { repoPath, gitRoot: repoPath, currentBranch: "test", headSha: "abc", isDirty: false }; },
  async getDiff() { return { diffText: "", files: [] }; },
  async prepareRunWorkspace(input) { return { runId: input.runId, mode: input.mode, baseRepoPath: input.repoPath, baseHeadSha: "abc", rootPath: input.repoPath, worktrees: [] }; },
  async createCheckpoint() { return { ok: true }; },
  async exportPatch() { return { ok: true }; },
  async applyPatch() { return { ok: true }; },
  async mergeWorktree() { return { ok: true }; }
};

function createMemoryStore() {
  const data: HarnessStoreShape = createEmptyStoreShape();
  return {
    async load() { return data; },
    async mutate<T>(fn: (shape: HarnessStoreShape) => T | Promise<T>) { return fn(data); }
  };
}

async function waitFor(read: () => Promise<boolean>, timeoutMs = 2000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await read()) return;
    await delay(5);
  }
  throw new Error("Timed out waiting for run state");
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

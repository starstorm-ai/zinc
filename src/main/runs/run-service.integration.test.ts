import { describe, expect, it } from "vitest";
import type { AgentProfile, UiWorkflowGraph } from "../../shared/types";
import { AgentRuntimeService } from "../agents/agent-runtime-service";
import { FakeAgentServerConnector } from "../agents/connectors/fake/connector";
import type { GitServicePort } from "../ports";
import { createEmptyStoreShape, type HarnessStoreShape } from "../store/json-store";
import { AgentNodeExecutor } from "../nodes/agent/agent-node-executor";
import { NodeExecutorRegistry } from "../nodes/core/node-executor-registry";
import type { NodeExecutor } from "../nodes/core/node-executor";
import { createDefaultControlNodeHandlers } from "../nodes/control/control-node-handler";
import { ShellNodeExecutor } from "../nodes/shell/shell-node-executor";
import { ShellRunnerService } from "../shell/shell-runner-service";
import { RunService } from "./run-service";
import { WorkflowService } from "../workflows/workflow-service";

describe("Workflow -> Run -> node executors -> Agent Runtime integration", () => {
  it("passes shell output into an agent prompt and persists canonical agent data", async () => {
    const store = createMemoryStore([fakeProfile]);
    const workflows = new WorkflowService(store);
    const agents = new AgentRuntimeService(store, [new FakeAgentServerConnector()]);
    const executors = new NodeExecutorRegistry([
      new AgentNodeExecutor(agents),
      new ShellNodeExecutor(new ShellRunnerService())
    ]);
    const runs = new RunService(store, workflows, fakeGit, executors, createDefaultControlNodeHandlers());
    const workflow = await workflows.createDraft({ name: "Agent integration", graph: createAgentGraph() });

    const created = await runs.createAndStart({ workflowId: workflow.id, inputJson: { task: "implement retry guard", repoPath: process.cwd() } });
    await waitFor(async () => (await store.load()).runs.find((run) => run.id === created.id)?.status === "succeeded");

    const data = await store.load();
    const graph = await runs.getRunGraph(created.id);
    expect(data.versions).toHaveLength(1);
    expect(graph.run.status).toBe("succeeded");
    expect(graph.nodes.find((node) => node.workflowNodeId === "shell_1")).toMatchObject({
      status: "succeeded",
      processStatus: "completed",
      outputJson: { stdout: "shell-ready" }
    });
    expect(graph.nodes.find((node) => node.workflowNodeId === "agent_1")).toMatchObject({
      status: "succeeded",
      processStatus: "completed",
      agentReportedOutcome: "success"
    });
    expect(data.agentSessions).toEqual([expect.objectContaining({ runId: created.id, nodeId: "agent_1", runtimeKind: "fake", status: "completed" })]);
    expect(data.agentMessages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user", content: "You are a test agent.\n\nImplement implement retry guard. Shell said: shell-ready" }),
      expect.objectContaining({ role: "agent", content: "Profile: Fake Agent" })
    ]));
    expect(graph.events.map((event) => event.type)).toEqual(expect.arrayContaining([
      "node.started",
      "shell.session.started",
      "node.stdout",
      "shell.session.exited",
      "agent.protocol.session.start",
      "agent.message",
      "agent.reported",
      "node.completed",
      "run.completed"
    ]));
    expect(graph.events
      .filter((event) => event.type === "node.started" || event.type === "node.completed")
      .map((event) => `${event.nodeId}:${event.type}`))
      .toEqual([
        "start:node.started",
        "start:node.completed",
        "shell_1:node.started",
        "shell_1:node.completed",
        "agent_1:node.started",
        "agent_1:node.completed"
      ]);
    expect(graph.events.find((event) => event.nodeId === "shell_1" && event.type === "node.completed")?.payload).toMatchObject({
      outputJson: { processStatus: "completed", stdout: "shell-ready" }
    });
    expect(graph.events.find((event) => event.nodeId === "agent_1" && event.type === "node.completed")?.payload).toMatchObject({
      outputJson: { processStatus: "completed", agentReportedOutcome: "success" }
    });
  });

  it("resumes a waiting shell node after command approval", async () => {
    const store = createMemoryStore([]);
    const workflows = new WorkflowService(store);
    const executors = new NodeExecutorRegistry([new ShellNodeExecutor(new ShellRunnerService())]);
    const runs = new RunService(store, workflows, fakeGit, executors, createDefaultControlNodeHandlers());
    const graph = createApprovedShellGraph();
    const workflow = await workflows.createDraft({ name: graph.name, graph });

    const created = await runs.createAndStart({ workflowId: workflow.id, inputJson: { repoPath: process.cwd() } });
    await waitFor(async () => (await store.load()).runs.find((run) => run.id === created.id)?.status === "waiting");
    expect((await runs.getRunGraph(created.id)).nodes.find((node) => node.workflowNodeId === "shell_approval")?.status).toBe("waiting");

    await runs.resolveApproval(created.id, "shell_approval", "approved");
    await waitFor(async () => (await store.load()).runs.find((run) => run.id === created.id)?.status === "succeeded");

    const completed = await runs.getRunGraph(created.id);
    expect(completed.nodes.find((node) => node.workflowNodeId === "shell_approval")).toMatchObject({
      status: "succeeded",
      processStatus: "completed",
      outputJson: { stdout: "approved" }
    });
    expect(completed.events.filter((event) => event.type === "approval.requested")).toHaveLength(1);
    expect(completed.events).toContainEqual(expect.objectContaining({ type: "approval.resolved", payload: expect.objectContaining({ decision: "approved" }) }));
  });

  it("orchestrates if, parallel/join, and a bounded loop with durable tokens", async () => {
    const store = createMemoryStore([]);
    const workflows = new WorkflowService(store);
    const executor: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute(context) {
        await new Promise((resolve) => setTimeout(resolve, context.node.id === "branch_a" ? 8 : 2));
        return { status: "succeeded", output: { nodeId: context.node.id, iteration: context.iteration ?? 0 } };
      }
    };
    const runs = new RunService(store, workflows, fakeGit, new NodeExecutorRegistry([executor]), createDefaultControlNodeHandlers());
    const graph = createControlFlowGraph();
    const workflow = await workflows.createDraft({ name: graph.name, graph });

    const created = await runs.createAndStart({ workflowId: workflow.id, inputJson: { enabled: true, repoPath: process.cwd() } });
    await waitFor(async () => (await store.load()).runs.find((run) => run.id === created.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(created.id);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "branch_a")).toHaveLength(1);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "branch_b")).toHaveLength(1);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "loop")).toHaveLength(3);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "body")).toHaveLength(2);
    expect(snapshot.joinArrivals.map((item) => item.branchId).sort()).toEqual(["left", "right"]);
    expect(snapshot.scopes.find((item) => item.kind === "parallel")).toMatchObject({ status: "completed", joinNodeId: "join" });
    expect(snapshot.scopes.find((item) => item.kind === "loop")).toMatchObject({ status: "completed", iteration: 2 });
    expect(snapshot.nodes.find((item) => item.workflowNodeId === "false_report")?.status).toBe("skipped");
    expect(snapshot.events.map((event) => event.type)).toEqual(expect.arrayContaining([
      "parallel.opened", "join.arrived", "join.released", "loop.iteration.started", "loop.completed", "run.completed"
    ]));
  });
});

const fakeProfile: AgentProfile = {
  id: "fake-default",
  type: "fake",
  runtimeKind: "fake",
  name: "Fake Agent",
  commandPath: "fake",
  appServerArgs: [],
  defaultEnv: {},
  supportedModes: ["oneshot"]
};

const fakeGit: GitServicePort = {
  async inspectRepository(repoPath) { return { repoPath, gitRoot: repoPath, currentBranch: "test", headSha: "abc", isDirty: false }; },
  async getDiff() { return { diffText: "", files: [] }; },
  async prepareRunWorkspace(input) {
    return { runId: input.runId, mode: input.mode, baseRepoPath: input.repoPath, baseHeadSha: "abc", rootPath: input.repoPath, worktrees: [] };
  },
  async createCheckpoint() { return { ok: true }; },
  async exportPatch() { return { ok: true }; },
  async applyPatch() { return { ok: true }; },
  async mergeWorktree() { return { ok: true }; }
};

function createAgentGraph(): UiWorkflowGraph {
  return {
    id: "wf_agent_integration",
    name: "Agent integration",
    inputs: { task: { type: "string", required: true } },
    settings: { maxConcurrency: 1, defaultTimeoutSec: 5, workspaceMode: "shared" },
    nodes: [
      { id: "start", type: "start", name: "Start", config: { mode: "manual" }, x: 0, y: 0 },
      {
        id: "shell_1",
        type: "shell",
        name: "Prepare",
        config: {
          command: { mode: "argv", command: process.execPath, args: ["-e", "process.stdout.write('shell-ready')"] },
          cwdStrategy: "workspaceRoot",
          permissions: { destructiveCommands: "deny" }
        },
        x: 160,
        y: 0
      },
      {
        id: "agent_1",
        type: "agent",
        name: "Agent",
        config: {
          agentProfileId: "fake-default",
          executionMode: "oneshot",
          prompt: { template: "Implement {{ inputs.task }}. Shell said: {{ nodes.shell_1.output.stdout }}", system: "You are a test agent." },
          result: { submission: "required", maxBytes: 256000, allowRevisions: true, evidence: { artifacts: false, metrics: false, issues: false } }
        },
        x: 320,
        y: 0
      }
    ],
    edges: [
      { id: "edge_1", from: "start", to: "shell_1" },
      { id: "edge_2", from: "shell_1", to: "agent_1" }
    ]
  };
}

function createApprovedShellGraph(): UiWorkflowGraph {
  return {
    id: "wf_shell_approval",
    name: "Shell approval",
    inputs: {},
    settings: { maxConcurrency: 1, defaultTimeoutSec: 5, workspaceMode: "shared" },
    nodes: [
      { id: "start", type: "start", name: "Start", config: { mode: "manual" }, x: 0, y: 0 },
      {
        id: "shell_approval",
        type: "shell",
        name: "Approved shell",
        config: {
          command: { mode: "argv", command: process.execPath, args: ["-e", "process.stdout.write('approved')"] },
          cwdStrategy: "workspaceRoot",
          permissions: { requiresApproval: true, destructiveCommands: "ask" }
        },
        x: 160,
        y: 0
      }
    ],
    edges: [{ id: "edge_approval", from: "start", to: "shell_approval" }]
  };
}

function createControlFlowGraph(): UiWorkflowGraph {
  const shellConfig = {
    command: { mode: "argv", command: "node", args: ["--version"] },
    cwdStrategy: "workspaceRoot",
    permissions: { destructiveCommands: "deny" }
  };
  return {
    id: "wf_control_flow",
    name: "Control flow",
    inputs: { enabled: { type: "boolean", required: true } },
    settings: { maxConcurrency: 4, defaultTimeoutSec: 5, workspaceMode: "isolatedPerRun" },
    nodes: [
      { id: "start", type: "start", name: "Start", config: { mode: "manual" }, x: 0, y: 0 },
      { id: "if", type: "if", name: "Enabled", config: { expression: "inputs.enabled == true" }, x: 100, y: 0 },
      { id: "parallel", type: "parallel", name: "Fork", config: { maxConcurrency: 2, failPolicy: "waitAll", joinId: "join" }, x: 200, y: 0 },
      { id: "branch_a", type: "shell", name: "A", config: shellConfig, x: 300, y: -80 },
      { id: "branch_b", type: "shell", name: "B", config: shellConfig, x: 300, y: 80 },
      { id: "join", type: "join", name: "Join", config: { waitFor: "all", gatewayId: "parallel" }, x: 400, y: 0 },
      { id: "loop", type: "loop", name: "Loop", config: { condition: "nodes.body.status != 'succeeded' || nodes.body.output.iteration < 2", maxIterations: 3, onLimit: "fail" }, x: 500, y: 0 },
      { id: "body", type: "shell", name: "Body", config: shellConfig, x: 600, y: -80 },
      { id: "report", type: "report", name: "Report", config: { format: "markdown" }, x: 700, y: 0 },
      { id: "false_report", type: "report", name: "Disabled", config: { format: "markdown" }, x: 200, y: 160 }
    ],
    edges: [
      { id: "e1", from: "start", to: "if" },
      { id: "e2", from: "if", to: "parallel", outlet: "true" },
      { id: "e3", from: "if", to: "false_report", outlet: "false" },
      { id: "e4", from: "parallel", to: "branch_a", outlet: "left" },
      { id: "e5", from: "parallel", to: "branch_b", outlet: "right" },
      { id: "e6", from: "branch_a", to: "join" },
      { id: "e7", from: "branch_b", to: "join" },
      { id: "e8", from: "join", to: "loop" },
      { id: "e9", from: "loop", to: "body", outlet: "loop" },
      { id: "e10", from: "body", to: "loop" },
      { id: "e11", from: "loop", to: "report", outlet: "done" }
    ]
  };
}

function createMemoryStore(agentProfiles: AgentProfile[]) {
  const data: HarnessStoreShape = { ...createEmptyStoreShape(), agentProfiles };
  return {
    async load() { return data; },
    async mutate<T>(fn: (shape: HarnessStoreShape) => T | Promise<T>) { return fn(data); }
  };
}

async function waitFor(read: () => Promise<boolean>, timeoutMs = 2000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await read()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for run completion");
}

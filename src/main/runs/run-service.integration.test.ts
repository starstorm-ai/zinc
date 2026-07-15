import { describe, expect, it } from "vitest";
import type { AgentProfile, UiWorkflowGraph } from "../../shared/types";
import { AgentRuntimeService } from "../agents/agent-runtime-service";
import { FakeAgentServerConnector } from "../agents/connectors/fake/connector";
import type { GitServicePort, HarnessRuntimePort } from "../ports";
import type { HarnessStoreShape } from "../store/json-store";
import { AgentNodeExecutor } from "../nodes/agent/agent-node-executor";
import { NodeExecutorRegistry } from "../nodes/core/node-executor-registry";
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
      new AgentNodeExecutor(agents, noHarness),
      new ShellNodeExecutor(new ShellRunnerService())
    ]);
    const runs = new RunService(store, workflows, fakeGit, executors);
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
      agentReportedOutcome: "unknown"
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
      outputJson: { processStatus: "completed", agentReportedOutcome: "unknown" }
    });
  });

  it("resumes a waiting shell node after command approval", async () => {
    const store = createMemoryStore([]);
    const workflows = new WorkflowService(store);
    const executors = new NodeExecutorRegistry([new ShellNodeExecutor(new ShellRunnerService())]);
    const runs = new RunService(store, workflows, fakeGit, executors);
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
    expect(completed.events).toContainEqual(expect.objectContaining({ type: "approval.resolved", payload: { decision: "approved" } }));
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

const noHarness: HarnessRuntimePort = {
  async prepareNodeSession() { throw new Error("Harness should be disabled in this test"); },
  async readNodeEvents() { return []; }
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
          prompt: { template: "Implement {{ inputs.task }}. Shell said: {{ nodes.shell_1.output.stdout }}", system: "You are a test agent.", appendHarnessInstructions: false },
          harness: { enabled: false }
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

function createMemoryStore(agentProfiles: AgentProfile[]) {
  const data: HarnessStoreShape = {
    workflows: [], versions: [], runs: [], runNodes: [], events: [], agentProfiles,
    agentSessions: [], agentMessages: [], agentToolCalls: [], agentMcpCalls: [], agentProtocolEvents: [], agentServerRequests: []
  };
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

import { describe, expect, it } from "vitest";
import type { AgentProfile, UiWorkflowGraph } from "../../shared/types";
import { AgentNodeExecutor } from "../nodes/agent/agent-node-executor";
import { createDefaultControlNodeHandlers } from "../nodes/control/control-node-handler";
import { NodeExecutorRegistry } from "../nodes/core/node-executor-registry";
import { ShellNodeExecutor } from "../nodes/shell/shell-node-executor";
import type { GitServicePort } from "../ports";
import { RunService } from "../runs/run-service";
import { ShellRunnerService } from "../shell/shell-runner-service";
import { createEmptyStoreShape, type HarnessStoreShape } from "../store/json-store";
import { WorkflowService } from "../workflows/workflow-service";
import { AgentRuntimeService } from "./agent-runtime-service";
import { CodexAppServerConnector } from "./connectors/codex/connector";

const runRealCodex = process.env.RUN_CODEX_E2E === "1";

describe("Codex App Server E2E", () => {
  it.runIf(runRealCodex)("advances a real Codex agent execution to its downstream node", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const agents = new AgentRuntimeService(store, [new CodexAppServerConnector()]);
    const executors = new NodeExecutorRegistry([
      new AgentNodeExecutor(agents),
      new ShellNodeExecutor(new ShellRunnerService())
    ]);
    const runs = new RunService(store, workflows, fakeGit, executors, createDefaultControlNodeHandlers());
    try {
      const workflow = await workflows.createDraft({ name: "Real Codex E2E", graph: createCodexWorkflow() });
      const run = await runs.createAndStart({ workflowId: workflow.id, inputJson: { repoPath: process.cwd() } });
      await waitFor(async () => {
        const status = (await store.load()).runs.find((item) => item.id === run.id)?.status;
        return status === "succeeded" || status === "failed" || status === "canceled";
      }, 110_000);

      const data = await store.load();
      const snapshot = await runs.getRunGraph(run.id);
      console.log("real e2e terminal", JSON.stringify({ run: snapshot.run, nodes: snapshot.nodes, events: snapshot.events.filter((event) => event.type.includes("error") || event.type.includes("diagnostic") || event.type === "node.failed") }, null, 2));
      expect(snapshot.run.status).toBe("succeeded");
      expect(snapshot.nodes.find((node) => node.workflowNodeId === "agent")).toMatchObject({ status: "succeeded", processStatus: "completed" });
      expect(snapshot.nodes.find((node) => node.workflowNodeId === "downstream")).toMatchObject({
        status: "succeeded",
        processStatus: "completed",
        outputJson: { stdout: "downstream-ok" }
      });
      expect(data.agentMessages.some((message) => message.role === "agent" && message.content.includes("codex-app-server-ok"))).toBe(true);
      expect(data.agentProtocolEvents.some((event) => event.method === "turn/completed")).toBe(true);
      expect(JSON.stringify(snapshot.events)).not.toMatch(/mcp\.figma\.com|AuthRequired/);
      expect(snapshot.tokens.find((token) => token.nodeId === "downstream")?.status).toBe("consumed");
    } finally {
      await agents.close();
    }
  }, 120_000);
});

const codexProfile: AgentProfile = {
  id: "codex-e2e",
  type: "codex",
  runtimeKind: "codex-app-server",
  name: "Codex E2E",
  commandPath: "codex",
  appServerArgs: [],
  defaultEnv: {},
  supportedModes: ["oneshot"],
  approvalPolicy: "never",
  sandboxMode: "read-only",
  networkAccess: false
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

function createCodexWorkflow(): UiWorkflowGraph {
  return {
    id: "wf_codex_e2e",
    name: "Real Codex E2E",
    inputs: {},
    settings: { maxConcurrency: 1, defaultTimeoutSec: 90, workspaceMode: "shared" },
    nodes: [
      { id: "start", type: "start", name: "Start", config: { mode: "manual" }, x: 0, y: 0 },
      {
        id: "agent",
        type: "agent",
        name: "Codex",
        config: {
          agentProfileId: codexProfile.id,
          executionMode: "oneshot",
          prompt: { template: "Reply with exactly: codex-app-server-ok" },
          result: { submission: "disabled", maxBytes: 1024, allowRevisions: false, evidence: { artifacts: false, metrics: false, issues: false } }
        },
        x: 160,
        y: 0
      },
      {
        id: "downstream",
        type: "shell",
        name: "Downstream",
        config: {
          command: { mode: "argv", command: process.execPath, args: ["-e", "process.stdout.write('downstream-ok')"] },
          cwdStrategy: "workspaceRoot",
          permissions: { destructiveCommands: "deny" }
        },
        x: 320,
        y: 0
      }
    ],
    edges: [
      { id: "e_start_agent", from: "start", to: "agent" },
      { id: "e_agent_downstream", from: "agent", to: "downstream" }
    ]
  };
}

function createMemoryStore() {
  const data: HarnessStoreShape = { ...createEmptyStoreShape(), agentProfiles: [codexProfile] };
  return {
    async load() { return data; },
    async mutate<T>(fn: (shape: HarnessStoreShape) => T | Promise<T>) { return fn(data); }
  };
}

async function waitFor(read: () => Promise<boolean>, timeoutMs: number) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await read()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for real Codex workflow completion");
}

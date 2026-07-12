import { EventEmitter } from "node:events";
import path from "node:path";
import type {
  RunEvent,
  RunGraphSnapshot,
  RunNodeRecord,
  RunRecord,
  WorkflowDsl,
  WorkflowNode
} from "../../shared/types";
import type { JsonStore } from "../store/json-store";
import { createId, nowIso } from "../util/id";
import { transitionNode, transitionRun } from "../state-machines/transition";
import type { WorkflowService } from "../workflows/workflow-service";
import type { AgentAdapterService } from "../agents/agent-adapter-service";
import type { GitService } from "../git/git-service";

export class RunService {
  readonly events = new EventEmitter();

  constructor(
    private readonly store: JsonStore,
    private readonly workflows: WorkflowService,
    private readonly agents: AgentAdapterService,
    private readonly git: GitService
  ) {}

  async createAndStart(input: { workflowId: string; inputJson: Record<string, unknown> }) {
    const version = await this.workflows.publish(input.workflowId);
    const repoPath = String(input.inputJson.repoPath || process.cwd());
    const run = await this.store.mutate((data) => {
      const now = nowIso();
      const record: RunRecord = {
        id: createId("run"),
        workflowId: version.workflowId,
        workflowVersionId: version.id,
        status: "created",
        inputJson: input.inputJson,
        workspaceRoot: repoPath,
        createdAt: now
      };
      data.runs.unshift(record);
      for (const node of version.dslJson.nodes) {
        data.runNodes.push({
          id: createId("rn"),
          runId: record.id,
          workflowNodeId: node.id,
          name: node.name,
          type: node.type,
          status: node.type === "start" ? "ready" : "pending",
          attempt: 0
        });
      }
      return record;
    });
    void this.startRun(run.id);
    return run;
  }

  async listRuns() {
    const data = await this.store.load();
    return data.runs;
  }

  async getRunGraph(runId: string): Promise<RunGraphSnapshot> {
    const data = await this.store.load();
    const run = data.runs.find((item) => item.id === runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const version = data.versions.find((item) => item.id === run.workflowVersionId);
    if (!version) throw new Error(`Workflow version not found: ${run.workflowVersionId}`);
    return {
      run,
      workflow: version.dslJson,
      nodes: data.runNodes.filter((node) => node.runId === runId),
      events: data.events.filter((event) => event.runId === runId).sort((a, b) => a.sequence - b.sequence)
    };
  }

  async resolveApproval(runId: string, nodeId: string, decision: "approved" | "rejected") {
    await this.addEvent(runId, nodeId, "approval.resolved", { decision });
    if (decision === "rejected") {
      await this.failRun(runId, `Approval rejected at ${nodeId}`);
      return;
    }
    await this.updateNode(runId, nodeId, "RESOLVE_WAIT");
    await this.updateNode(runId, nodeId, "SUCCEED", { decision });
    await this.updateRun(runId, "UNWAIT");
    void this.continueRun(runId);
  }

  private async startRun(runId: string) {
    try {
      await this.updateRun(runId, "PREPARE");
      await this.addEvent(runId, undefined, "run.started", {});
      const snapshot = await this.getRunGraph(runId);
      try {
        const info = await this.git.inspectRepository(snapshot.run.workspaceRoot);
        await this.addEvent(runId, undefined, "workspace.inspected", info);
      } catch (error) {
        await this.addEvent(runId, undefined, "workspace.warning", { message: error instanceof Error ? error.message : String(error) });
      }
      await this.updateRun(runId, "START");
      await this.continueRun(runId);
    } catch (error) {
      await this.failRun(runId, error instanceof Error ? error.message : String(error));
    }
  }

  private async continueRun(runId: string): Promise<void> {
    const snapshot = await this.getRunGraph(runId);
    const runnable = nextReadyNode(snapshot.workflow, snapshot.nodes);
    if (!runnable) {
      const hasWaiting = snapshot.nodes.some((node) => node.status === "waiting");
      const hasFailed = snapshot.nodes.some((node) => node.status === "failed");
      if (hasWaiting) {
        await this.updateRun(runId, "WAIT");
      } else if (hasFailed) {
        await this.failRun(runId, "One or more nodes failed.");
      } else {
        await this.updateRun(runId, "COMPLETE");
        await this.addEvent(runId, undefined, "run.completed", {});
      }
      return;
    }
    await this.executeNode(runId, runnable);
    await this.continueRun(runId);
  }

  private async executeNode(runId: string, node: WorkflowNode) {
    await this.updateNode(runId, node.id, "READY");
    await this.updateNode(runId, node.id, "START");
    await this.addEvent(runId, node.id, "node.started", { name: node.name, type: node.type });
    try {
      if (node.type === "start") {
        await this.completeNode(runId, node.id, { started: true });
      } else if (node.type === "agent") {
        await this.executeAgentNode(runId, node);
      } else if (node.type === "shell" || node.type === "verify") {
        await this.executeShellNode(runId, node);
      } else if (node.type === "if") {
        await this.completeNode(runId, node.id, { result: Boolean(node.config.value ?? true) });
      } else if (node.type === "approval") {
        await this.addEvent(runId, node.id, "approval.requested", {
          message: node.config.message ?? "Approve this step?",
          options: node.config.options ?? ["approved", "rejected"]
        });
        await this.updateNode(runId, node.id, "WAIT");
      } else if (node.type === "report") {
        const graph = await this.getRunGraph(runId);
        const markdown = buildReport(graph);
        await this.completeNode(runId, node.id, { markdown });
        await this.addEvent(runId, node.id, "artifact.created", { type: "markdown", content: markdown });
      } else {
        await this.completeNode(runId, node.id, { skippedPrototypeExecutor: node.type });
      }
    } catch (error) {
      await this.updateNode(runId, node.id, "FAIL", undefined, error instanceof Error ? error.message : String(error));
      await this.addEvent(runId, node.id, "node.failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async executeAgentNode(runId: string, node: WorkflowNode) {
    const data = await this.store.load();
    const profile = data.agentProfiles.find((item) => item.id === node.config.agentProfileId);
    if (!profile) throw new Error(`Agent profile not found: ${String(node.config.agentProfileId)}`);
    const graph = await this.getRunGraph(runId);
    const promptConfig = node.config.prompt as { template?: string } | undefined;
    const prompt = renderTemplate(promptConfig?.template ?? "", graph.run.inputJson);
    const result = await this.agents.runAgent({
      runId,
      nodeId: node.id,
      profile,
      prompt,
      cwd: graph.run.workspaceRoot,
      timeoutSec: node.timeoutSec ?? graph.workflow.settings.defaultTimeoutSec,
      onEvent: (event) => {
        void this.addEvent(runId, node.id, `node.${event.type}`, { chunk: event.chunk });
      }
    });
    await this.addEvent(runId, node.id, "agent.reported", {
      processStatus: result.processStatus,
      agentReportedOutcome: result.agentReportedOutcome,
      summary: result.summary,
      exitCode: result.exitCode
    });
    if (result.processStatus !== "completed") throw new Error(result.errorText || `Agent exited with ${result.processStatus}`);
    await this.completeNode(runId, node.id, result);
  }

  private async executeShellNode(runId: string, node: WorkflowNode) {
    const graph = await this.getRunGraph(runId);
    const commandConfig = node.config.command as { command?: string; args?: string[] } | undefined;
    if (!commandConfig?.command) throw new Error("Missing shell command");
    const result = await this.agents.runAgent({
      runId,
      nodeId: node.id,
      profile: {
        id: "generic-shell",
        type: "generic",
        name: "Generic Shell",
        commandPath: commandConfig.command,
        defaultArgs: commandConfig.args ?? [],
        defaultEnv: {},
        supportedModes: ["oneshot"]
      },
      prompt: "",
      cwd: graph.run.workspaceRoot,
      timeoutSec: node.timeoutSec ?? graph.workflow.settings.defaultTimeoutSec,
      onEvent: (event) => {
        void this.addEvent(runId, node.id, `node.${event.type}`, { chunk: event.chunk });
      }
    });
    const verificationStatus = result.processStatus === "completed" ? "passed" : "failed";
    await this.addEvent(runId, node.id, "verification.completed", { verificationStatus, exitCode: result.exitCode });
    if (result.processStatus !== "completed") throw new Error(result.errorText || `Command failed with ${result.exitCode}`);
    await this.completeNode(runId, node.id, { ...result, verificationStatus });
  }

  private async completeNode(runId: string, nodeId: string, outputJson: unknown) {
    await this.updateNode(runId, nodeId, "SUCCEED", outputJson);
    await this.addEvent(runId, nodeId, "node.completed", { outputJson });
    const graph = await this.getRunGraph(runId);
    try {
      const diff = await this.git.getDiff(graph.run.workspaceRoot);
      if (diff.files.length > 0) await this.addEvent(runId, nodeId, "workspace.diff.created", diff);
    } catch {
      // Diff is optional for non-git workspaces.
    }
  }

  private async updateRun(runId: string, event: Parameters<typeof transitionRun>[1]) {
    await this.store.mutate((data) => {
      const run = data.runs.find((item) => item.id === runId);
      if (!run) throw new Error(`Run not found: ${runId}`);
      const next = transitionRun(run.status, event);
      if (!next.ok) return;
      run.status = next.state;
      if (event === "START") run.startedAt = nowIso();
      if (["COMPLETE", "FAIL", "CANCELED"].includes(event)) run.endedAt = nowIso();
    });
    this.events.emit("updated", runId);
  }

  private async updateNode(
    runId: string,
    nodeId: string,
    event: Parameters<typeof transitionNode>[1],
    outputJson?: unknown,
    error?: string
  ) {
    await this.store.mutate((data) => {
      const node = data.runNodes.find((item) => item.runId === runId && item.workflowNodeId === nodeId);
      if (!node) throw new Error(`Run node not found: ${nodeId}`);
      const next = transitionNode(node.status, event);
      if (!next.ok) return;
      node.status = next.state;
      if (event === "START") {
        node.startedAt = nowIso();
        node.attempt += 1;
      }
      if (event === "SUCCEED") {
        node.outputJson = outputJson;
        node.endedAt = nowIso();
      }
      if (event === "FAIL") {
        node.errorJson = { message: error };
        node.endedAt = nowIso();
      }
    });
    this.events.emit("updated", runId);
  }

  private async failRun(runId: string, error: string) {
    await this.addEvent(runId, undefined, "run.failed", { error });
    await this.updateRun(runId, "FAIL");
  }

  private async addEvent(runId: string, nodeId: string | undefined, type: string, payload: unknown) {
    const event = await this.store.mutate((data) => {
      const sequence = data.events.filter((item) => item.runId === runId).length + 1;
      const record: RunEvent = {
        id: createId("evt"),
        runId,
        nodeId,
        type,
        payload,
        sequence,
        createdAt: nowIso()
      };
      data.events.push(record);
      return record;
    });
    this.events.emit("event", event);
    this.events.emit("updated", runId);
    return event;
  }
}

function nextReadyNode(workflow: WorkflowDsl, nodes: RunNodeRecord[]) {
  const byId = new Map(nodes.map((node) => [node.workflowNodeId, node]));
  return workflow.nodes.find((node) => {
    const record = byId.get(node.id);
    if (!record || record.status !== "pending" && record.status !== "ready") return false;
    const incoming = workflow.edges.filter((edge) => edge.to === node.id);
    return incoming.every((edge) => byId.get(edge.from)?.status === "succeeded");
  });
}

function renderTemplate(template: string, inputs: Record<string, unknown>) {
  return template.replace(/\{\{\s*inputs\.([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => String(inputs[key] ?? ""));
}

function buildReport(graph: RunGraphSnapshot) {
  const lines = [
    `# ${graph.workflow.name}`,
    "",
    `Run: ${graph.run.id}`,
    `Status: ${graph.run.status}`,
    `Workspace: ${path.normalize(graph.run.workspaceRoot)}`,
    "",
    "## Nodes",
    ...graph.nodes.map((node) => `- ${node.name}: ${node.status} (attempt ${node.attempt})`),
    "",
    "## Recent Events",
    ...graph.events.slice(-10).map((event) => `- ${event.sequence}. ${event.type}`)
  ];
  return lines.join("\n");
}

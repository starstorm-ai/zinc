import { EventEmitter } from "node:events";
import path from "node:path";
import type {
  NodeStatus,
  RunEvent,
  RunGraphSnapshot,
  RunNodeRecord,
  RunRecord,
  WorkflowDsl,
  WorkflowNode
} from "../../shared/types";
import type { AgentServicePort, GitServicePort, HarnessRuntimePort, ShellRunnerPort, StorePort, WorkflowServicePort } from "../ports";
import { createId, nowIso } from "../util/id";
import { transitionNode, transitionRun } from "../state-machines/transition";
import type { AgentRuntimeEvent } from "../agents/schemas";

export class RunService {
  readonly events = new EventEmitter();

  constructor(
    private readonly store: StorePort,
    private readonly workflows: WorkflowServicePort,
    private readonly agents: AgentServicePort,
    private readonly git: GitServicePort,
    private readonly shell: ShellRunnerPort,
    private readonly harness: HarnessRuntimePort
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
    try {
      const workspace = await this.git.prepareRunWorkspace({
        runId: run.id,
        repoPath,
        mode: version.dslJson.settings.workspaceMode,
        allowDirty: true
      });
      await this.store.mutate((data) => {
        const savedRun = data.runs.find((item) => item.id === run.id);
        if (savedRun) savedRun.workspaceRoot = workspace.worktrees[0]?.path ?? workspace.rootPath;
      });
      await this.addEvent(run.id, undefined, "workspace.prepared", {
        mode: workspace.mode,
        rootPath: workspace.rootPath,
        worktrees: workspace.worktrees,
        baseHeadSha: workspace.baseHeadSha
      });
    } catch (error) {
      await this.addEvent(run.id, undefined, "workspace.warning", { message: error instanceof Error ? error.message : String(error) });
    }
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
      await this.updateNode(runId, nodeId, "RESOLVE_WAIT");
      await this.updateNode(runId, nodeId, "FAIL", undefined, `Approval rejected at ${nodeId}`);
      await this.failRun(runId, `Approval rejected at ${nodeId}`);
      return;
    }
    const graph = await this.getRunGraph(runId);
    const workflowNode = graph.workflow.nodes.find((node) => node.id === nodeId);
    await this.updateNode(runId, nodeId, "RESOLVE_WAIT");
    if (workflowNode && workflowNode.type !== "approval") {
      await this.ensureRunCanContinue(runId);
      void this.executeNode(runId, workflowNode).then(() => this.continueRun(runId));
      return;
    }
    await this.updateNode(runId, nodeId, "SUCCEED", { decision });
    await this.updateRun(runId, "UNWAIT");
    void this.continueRun(runId);
  }

  async retryNode(runId: string, nodeId: string) {
    await this.resetNodes(runId, collectDownstreamNodeIds((await this.getRunGraph(runId)).workflow, nodeId, true));
    await this.addEvent(runId, nodeId, "node.retry.requested", {});
    await this.ensureRunCanContinue(runId);
    void this.continueRun(runId);
  }

  async resumeFromNode(runId: string, nodeId: string) {
    await this.resetNodes(runId, collectDownstreamNodeIds((await this.getRunGraph(runId)).workflow, nodeId, true));
    await this.addEvent(runId, nodeId, "run.resume_from_node.requested", {});
    await this.ensureRunCanContinue(runId);
    void this.continueRun(runId);
  }

  async cancelRun(runId: string, reason = "User requested cancel") {
    await this.addEvent(runId, undefined, "run.cancel.requested", { reason });
    await this.updateRun(runId, "CANCEL");
    await this.agents.stopRun(runId, reason);
    await this.shell.stopRun(runId, reason);
    await this.store.mutate((data) => {
      for (const node of data.runNodes.filter((item) => item.runId === runId && (item.status === "running" || item.status === "waiting"))) {
        node.status = "canceled";
        node.endedAt = nowIso();
      }
    });
    await this.updateRun(runId, "CANCELED");
    await this.addEvent(runId, undefined, "run.canceled", { reason });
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
    if (snapshot.run.status === "canceling" || snapshot.run.status === "canceled") return;
    const runnable = nextReadyNodes(snapshot.workflow, snapshot.nodes, snapshot.events, snapshot.workflow.settings.maxConcurrency);
    if (runnable.length === 0) {
      const hasWaiting = snapshot.nodes.some((node) => node.status === "waiting");
      const hasFailed = snapshot.nodes.some((node) => node.status === "failed");
      const hasPending = snapshot.nodes.some((node) => node.status === "pending" || node.status === "ready" || node.status === "running");
      if (hasWaiting) {
        await this.updateRun(runId, "WAIT");
      } else if (hasFailed) {
        await this.failRun(runId, "One or more nodes failed.");
      } else if (!hasPending) {
        await this.updateRun(runId, "COMPLETE");
        await this.addEvent(runId, undefined, "run.completed", {});
      }
      return;
    }
    await Promise.all(runnable.map((node) => this.executeNode(runId, node)));
    await this.continueRun(runId);
  }

  private async executeNode(runId: string, node: WorkflowNode) {
    if ((await this.getRunGraph(runId)).run.status === "canceling") return;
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
        const graph = await this.getRunGraph(runId);
        const result = evaluateCondition(String(node.config.expression ?? node.config.value ?? "true"), graph);
        await this.completeNode(runId, node.id, { result });
        await this.skipInactiveIfBranches(runId, node.id, result);
      } else if (node.type === "parallel") {
        await this.completeNode(runId, node.id, {
          branches: this.getOutgoingEdges((await this.getRunGraph(runId)).workflow, node.id).map((edge) => edge.to)
        });
      } else if (node.type === "join") {
        await this.completeNode(runId, node.id, { joined: true });
      } else if (node.type === "loop") {
        await this.executeLoopNode(runId, node);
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
      const message = error instanceof Error ? error.message : String(error);
      const willRetry = await this.tryRetryNode(runId, node, message);
      if (!willRetry) {
        await this.updateNode(runId, node.id, "FAIL", undefined, message);
        await this.addEvent(runId, node.id, "node.failed", { error: message });
      }
    }
  }

  private async executeAgentNode(runId: string, node: WorkflowNode) {
    const data = await this.store.load();
    const profile = data.agentProfiles.find((item) => item.id === node.config.agentProfileId);
    if (!profile) throw new Error(`Agent profile not found: ${String(node.config.agentProfileId)}`);
    const graph = await this.getRunGraph(runId);
    const promptConfig = node.config.prompt as { template?: string } | undefined;
    const harnessSession = await this.harness.prepareNodeSession({ runId, nodeId: node.id, workspaceRoot: graph.run.workspaceRoot });
    const prompt = `${renderTemplate(promptConfig?.template ?? "", graph.run.inputJson)}\n\n${harnessSession.instructions}`;
    const result = await this.agents.runTurn({
      runId,
      nodeId: node.id,
      profile,
      prompt,
      cwd: graph.run.workspaceRoot,
      timeoutSec: node.timeoutSec ?? graph.workflow.settings.defaultTimeoutSec,
      env: harnessSession.env,
      onEvent: (event) => {
        void this.addEvent(runId, node.id, agentRuntimeEventName(event), event);
      }
    });
    const harnessEvents = await this.harness.readNodeEvents({ runId, nodeId: node.id, reportDir: harnessSession.reportDir, token: harnessSession.token });
    for (const event of harnessEvents) {
      await this.addEvent(runId, node.id, harnessEventToRunEventType(event.type), event);
    }
    const done = [...harnessEvents].reverse().find((event) => event.type === "done") as { outcome?: "success" | "partial" | "blocked" | "failed"; summary?: string } | undefined;
    await this.addEvent(runId, node.id, "agent.reported", {
      processStatus: result.processStatus,
      agentReportedOutcome: done?.outcome ?? "unknown",
      summary: done?.summary
    });
    if (result.processStatus !== "completed") throw new Error(result.errorText || `Agent exited with ${result.processStatus}`);
    await this.completeNode(runId, node.id, { ...result, agentReportedOutcome: done?.outcome ?? "unknown" });
  }

  private async executeShellNode(runId: string, node: WorkflowNode) {
    const graph = await this.getRunGraph(runId);
    const commandConfig = node.config.command as { command?: string; args?: string[] } | undefined;
    if (!commandConfig?.command) throw new Error("Missing shell command");
    const permission = evaluateCommandPermission(node, commandConfig, graph.events);
    await this.addEvent(runId, node.id, "command.prepared", {
      command: commandConfig.command,
      args: (commandConfig.args ?? []).map(redactValue),
      envKeys: readEnvConfig(node).map((item) => item.name),
      destructive: permission.destructive,
      policy: permission.policy
    });
    if (permission.decision === "deny") {
      throw new Error(`Command blocked by destructive command policy: ${commandConfig.command}`);
    }
    if (permission.decision === "ask") {
      await this.addEvent(runId, node.id, "approval.requested", {
        kind: "command",
        message: `Approve command: ${commandConfig.command} ${(commandConfig.args ?? []).join(" ")}`,
        options: ["approved", "rejected"],
        destructive: permission.destructive
      });
      await this.updateNode(runId, node.id, "WAIT");
      await this.updateRun(runId, "WAIT");
      return;
    }
    const result = await this.shell.run({
      runId,
      nodeId: node.id,
      command: commandConfig.command,
      args: commandConfig.args ?? [],
      cwd: graph.run.workspaceRoot,
      timeoutSec: node.timeoutSec ?? graph.workflow.settings.defaultTimeoutSec,
      env: envConfigToRecord(readEnvConfig(node)),
      maxOutputBytes: Number(((node.config.output as { maxOutputBytes?: number } | undefined)?.maxOutputBytes) ?? 256000),
      onEvent: (event) => {
        void this.addEvent(runId, node.id, `node.${event.type}`, { chunk: event.chunk });
      }
    });
    const verificationStatus = result.processStatus === "completed" ? "passed" : "failed";
    await this.addEvent(runId, node.id, "verification.completed", { verificationStatus, exitCode: result.exitCode });
    if (result.processStatus !== "completed") throw new Error(result.stderr || `Command failed with ${result.exitCode}`);
    await this.completeNode(runId, node.id, { ...result, verificationStatus });
  }

  private async completeNode(runId: string, nodeId: string, outputJson: unknown) {
    await this.updateNode(runId, nodeId, "SUCCEED", outputJson);
    await this.updateNodeQuality(runId, nodeId, outputJson);
    await this.addEvent(runId, nodeId, "node.completed", { outputJson });
    const graph = await this.getRunGraph(runId);
    try {
      const checkpoint = await this.git.createCheckpoint({
        runId,
        nodeId,
        repoPath: graph.run.workspaceRoot,
        label: `${nodeId}-completed`
      });
      await this.addEvent(runId, nodeId, "checkpoint.created", checkpoint);
      const diff = await this.git.getDiff(graph.run.workspaceRoot);
      if (diff.files.length > 0) await this.addEvent(runId, nodeId, "workspace.diff.created", diff);
    } catch {
      // Diff is optional for non-git workspaces.
    }
  }

  private async executeLoopNode(runId: string, node: WorkflowNode) {
    const graph = await this.getRunGraph(runId);
    const maxIterations = Number(node.config.maxIterations ?? 1);
    const iteration = countEvents(graph.events, node.id, "loop.iteration.started");
    const condition = evaluateCondition(String(node.config.condition ?? "false"), graph);
    if (condition && iteration < maxIterations) {
      const target = String(node.config.loopTarget ?? this.getOutgoingEdges(graph.workflow, node.id).find((edge) => edge.outlet === "loop")?.to ?? this.getOutgoingEdges(graph.workflow, node.id)[0]?.to ?? "");
      if (!target) throw new Error("Loop node needs loopTarget or an outgoing target.");
      await this.addEvent(runId, node.id, "loop.iteration.started", { iteration: iteration + 1, target, maxIterations });
      await this.resetNodes(runId, collectDownstreamNodeIds(graph.workflow, target, true, node.id));
      await this.completeNode(runId, node.id, { looped: true, iteration: iteration + 1, target });
      await this.resetNodes(runId, [node.id]);
      return;
    }
    await this.completeNode(runId, node.id, { looped: false, iteration, maxIterations });
  }

  private async tryRetryNode(runId: string, node: WorkflowNode, error: string) {
    const retry = node.retry as { maxAttempts?: number; backoffMs?: number } | undefined;
    if (!retry?.maxAttempts) return false;
    const graph = await this.getRunGraph(runId);
    const record = graph.nodes.find((item) => item.workflowNodeId === node.id);
    if (!record || record.attempt >= retry.maxAttempts) return false;
    await this.addEvent(runId, node.id, "node.retry.scheduled", { attempt: record.attempt + 1, maxAttempts: retry.maxAttempts, error });
    if (retry.backoffMs) await delay(retry.backoffMs);
    await this.resetNodes(runId, [node.id]);
    return true;
  }

  private async skipInactiveIfBranches(runId: string, nodeId: string, result: boolean) {
    const graph = await this.getRunGraph(runId);
    const selected = result ? "true" : "false";
    const skippedTargets = this
      .getOutgoingEdges(graph.workflow, nodeId)
      .filter((edge) => (edge.outlet ?? "default") !== selected)
      .flatMap((edge) => collectDownstreamNodeIds(graph.workflow, edge.to, true, undefined, new Set(["join"])));
    for (const skipped of skippedTargets) {
      await this.skipNode(runId, skipped, `if ${nodeId} selected ${selected}`);
    }
  }

  private getOutgoingEdges(workflow: WorkflowDsl, nodeId: string) {
    return workflow.edges.filter((edge) => edge.from === nodeId);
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

  private async setNodeState(runId: string, nodeId: string, status: NodeStatus, patch: Partial<RunNodeRecord> = {}) {
    await this.store.mutate((data) => {
      const node = data.runNodes.find((item) => item.runId === runId && item.workflowNodeId === nodeId);
      if (!node) throw new Error(`Run node not found: ${nodeId}`);
      Object.assign(node, patch, { status });
    });
    this.events.emit("updated", runId);
  }

  private async updateNodeQuality(runId: string, nodeId: string, outputJson: unknown) {
    const output = (outputJson ?? {}) as {
      processStatus?: RunNodeRecord["processStatus"];
      agentReportedOutcome?: RunNodeRecord["agentReportedOutcome"];
      verificationStatus?: RunNodeRecord["verificationStatus"];
    };
    await this.store.mutate((data) => {
      const node = data.runNodes.find((item) => item.runId === runId && item.workflowNodeId === nodeId);
      if (!node) return;
      node.processStatus = output.processStatus ?? node.processStatus;
      node.agentReportedOutcome = output.agentReportedOutcome ?? node.agentReportedOutcome;
      node.verificationStatus = output.verificationStatus ?? node.verificationStatus;
      node.qualityStatus = decideQualityStatus(node);
    });
    this.events.emit("updated", runId);
  }

  private async skipNode(runId: string, nodeId: string, reason: string) {
    const graph = await this.getRunGraph(runId);
    const node = graph.nodes.find((item) => item.workflowNodeId === nodeId);
    if (!node || isTerminal(node.status)) return;
    await this.setNodeState(runId, nodeId, "skipped", { endedAt: nowIso(), outputJson: { skipped: true, reason } });
    await this.addEvent(runId, nodeId, "node.skipped", { reason });
  }

  private async resetNodes(runId: string, nodeIds: string[]) {
    const unique = [...new Set(nodeIds)];
    await this.store.mutate((data) => {
      for (const node of data.runNodes.filter((item) => item.runId === runId && unique.includes(item.workflowNodeId))) {
        node.status = node.type === "start" ? "succeeded" : "pending";
        node.processStatus = undefined;
        node.agentReportedOutcome = undefined;
        node.verificationStatus = undefined;
        node.qualityStatus = undefined;
        node.outputJson = undefined;
        node.errorJson = undefined;
        node.startedAt = undefined;
        node.endedAt = undefined;
      }
    });
    this.events.emit("updated", runId);
  }

  private async ensureRunCanContinue(runId: string) {
    await this.store.mutate((data) => {
      const run = data.runs.find((item) => item.id === runId);
      if (!run) throw new Error(`Run not found: ${runId}`);
      if (run.status === "failed" || run.status === "waiting" || run.status === "succeeded") {
        run.status = "running";
        run.endedAt = undefined;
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

function nextReadyNodes(workflow: WorkflowDsl, nodes: RunNodeRecord[], events: RunEvent[], limit: number) {
  const byId = new Map(nodes.map((node) => [node.workflowNodeId, node]));
  const ready = workflow.nodes.filter((node) => {
    const record = byId.get(node.id);
    if (!record || record.status !== "pending" && record.status !== "ready") return false;
    if (node.type === "join") {
      const incoming = workflow.edges.filter((edge) => edge.to === node.id);
      return incoming.length > 0 && incoming.every((edge) => {
        const status = byId.get(edge.from)?.status;
        return status === "succeeded" || status === "skipped";
      });
    }
    const incoming = workflow.edges.filter((edge) => edge.to === node.id);
    return incoming.every((edge) => edgeAllowsExecution(edge, workflow, byId, events));
  });
  return ready.slice(0, Math.max(1, limit || 1));
}

function edgeAllowsExecution(
  edge: WorkflowDsl["edges"][number],
  workflow: WorkflowDsl,
  nodes: Map<string, RunNodeRecord>,
  events: RunEvent[]
) {
  const source = nodes.get(edge.from);
  if (!source) return false;
  const sourceNode = workflow.nodes.find((node) => node.id === edge.from);
  if (sourceNode?.type === "if") {
    const decision = getIfDecision(events, edge.from);
    if (decision === undefined) return false;
    return source.status === "succeeded" && (edge.outlet ?? "default") === (decision ? "true" : "false");
  }
  if (sourceNode?.type === "loop") {
    const decision = getLoopDecision(events, edge.from);
    if (decision === undefined) return false;
    const outlet = edge.outlet ?? "default";
    if (outlet === "loop") return source.status === "succeeded" && decision;
    if (outlet === "done") return source.status === "succeeded" && !decision;
  }
  return source.status === "succeeded";
}

function renderTemplate(template: string, inputs: Record<string, unknown>) {
  return template.replace(/\{\{\s*inputs\.([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => String(inputs[key] ?? ""));
}

function evaluateCondition(expression: string, graph: RunGraphSnapshot): boolean {
  const trimmed = expression.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed.includes("&&")) return trimmed.split("&&").every((part) => evaluateCondition(part, graph));
  if (trimmed.includes("||")) return trimmed.split("||").some((part) => evaluateCondition(part, graph));
  const match = trimmed.match(/^(.+?)\s*(==|!=|>=|<=|>|<)\s*(.+)$/);
  if (!match) return Boolean(resolveValue(trimmed, graph));
  const left = resolveValue(match[1].trim(), graph);
  const right = resolveValue(match[3].trim(), graph);
  const op = match[2];
  if (op === "==") return String(left) === String(right);
  if (op === "!=") return String(left) !== String(right);
  const leftNum = Number(left);
  const rightNum = Number(right);
  if (Number.isNaN(leftNum) || Number.isNaN(rightNum)) return false;
  if (op === ">=") return leftNum >= rightNum;
  if (op === "<=") return leftNum <= rightNum;
  if (op === ">") return leftNum > rightNum;
  return leftNum < rightNum;
}

function resolveValue(raw: string, graph: RunGraphSnapshot): unknown {
  const value = raw.trim().replace(/^["']|["']$/g, "");
  if (raw.startsWith("'") || raw.startsWith("\"")) return value;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith("inputs.")) return getPath(graph.run.inputJson, value.slice("inputs.".length));
  if (value.startsWith("nodes.")) {
    const [, nodeId, ...pathParts] = value.split(".");
    const node = graph.nodes.find((item) => item.workflowNodeId === nodeId);
    if (!node) return undefined;
    const root = pathParts[0] === "status" ? { status: node.status } : node.outputJson;
    const path = pathParts[0] === "output" ? pathParts.slice(1).join(".") : pathParts.join(".");
    return path ? getPath(root, path) : root;
  }
  if (value.startsWith("events.")) return graph.events.filter((event) => event.type === value.slice("events.".length)).length;
  return value;
}

function getPath(source: unknown, pathValue: string) {
  return pathValue.split(".").filter(Boolean).reduce<unknown>((current, key) => {
    if (current && typeof current === "object" && key in current) return (current as Record<string, unknown>)[key];
    return undefined;
  }, source);
}

function getIfDecision(events: RunEvent[], nodeId: string) {
  const event = [...events].reverse().find((item) => item.nodeId === nodeId && item.type === "node.completed");
  const payload = event?.payload as { outputJson?: { result?: boolean } } | undefined;
  return payload?.outputJson?.result;
}

function getLoopDecision(events: RunEvent[], nodeId: string) {
  const event = [...events].reverse().find((item) => item.nodeId === nodeId && item.type === "node.completed");
  const payload = event?.payload as { outputJson?: { looped?: boolean } } | undefined;
  return payload?.outputJson?.looped;
}

function collectDownstreamNodeIds(
  workflow: WorkflowDsl,
  startNodeId: string,
  includeStart = false,
  stopBeforeNodeId?: string,
  stopTypes = new Set<WorkflowNode["type"]>()
) {
  const result = new Set<string>();
  const queue = [startNodeId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current === stopBeforeNodeId) continue;
    const node = workflow.nodes.find((item) => item.id === current);
    if (!node) continue;
    if (current !== startNodeId || includeStart) {
      if (stopTypes.has(node.type)) continue;
      result.add(current);
    }
    for (const edge of workflow.edges.filter((item) => item.from === current)) {
      if (!result.has(edge.to)) queue.push(edge.to);
    }
  }
  return [...result];
}

function isTerminal(status: NodeStatus) {
  return status === "succeeded" || status === "failed" || status === "skipped" || status === "canceled";
}

function countEvents(events: RunEvent[], nodeId: string, type: string) {
  return events.filter((event) => event.nodeId === nodeId && event.type === type).length;
}

function harnessEventToRunEventType(type: string) {
  if (type === "done") return "agent.reported";
  if (type === "metric") return "agent.metric.created";
  if (type === "issue") return "agent.issue.created";
  if (type === "artifact") return "artifact.created";
  return "agent.report.created";
}

function evaluateCommandPermission(
  node: WorkflowNode,
  commandConfig: { command?: string; args?: string[] },
  events: RunEvent[]
): { destructive: boolean; policy: "deny" | "ask" | "allow"; decision: "deny" | "ask" | "allow" } {
  const permissions = (node.config.permissions as { destructiveCommands?: "deny" | "ask" | "allow"; requiresApproval?: boolean } | undefined) ?? {};
  const policy = permissions.destructiveCommands ?? "ask";
  const commandLine = [commandConfig.command, ...(commandConfig.args ?? [])].filter(Boolean).join(" ");
  const destructive = isDestructiveCommand(commandLine);
  const approved = events.some((event) => event.nodeId === node.id && event.type === "approval.resolved" && (event.payload as { decision?: string }).decision === "approved");
  if (approved) return { destructive, policy, decision: "allow" };
  if (permissions.requiresApproval || destructive) {
    if (policy === "allow" && !permissions.requiresApproval) return { destructive, policy, decision: "allow" };
    return { destructive, policy, decision: policy === "deny" ? "deny" : "ask" };
  }
  return { destructive, policy, decision: "allow" };
}

function isDestructiveCommand(commandLine: string) {
  return [
    /\brm\s+(-[a-zA-Z]*r|-[a-zA-Z]*f|-[a-zA-Z]*rf|-[a-zA-Z]*fr)/i,
    /\bRemove-Item\b.*\b-Recurse\b/i,
    /\bdel\b.*\/s/i,
    /\bgit\s+reset\s+--hard\b/i,
    /\bgit\s+clean\b.*-[a-zA-Z]*f/i,
    /\bgit\s+push\b/i,
    /\bnpm\s+publish\b/i
  ].some((pattern) => pattern.test(commandLine));
}

function readEnvConfig(node: WorkflowNode) {
  return ((node.config.env as Array<{ name: string; value?: string; secretRef?: string; inherit?: boolean }> | undefined) ?? []).filter((item) => item.name);
}

function envConfigToRecord(env: Array<{ name: string; value?: string; secretRef?: string; inherit?: boolean }>) {
  const result: Record<string, string> = {};
  for (const item of env) {
    if (item.secretRef) continue;
    if (item.inherit && process.env[item.name]) result[item.name] = String(process.env[item.name]);
    else if (item.value !== undefined) result[item.name] = item.value;
  }
  return result;
}

function redactValue(value: string) {
  return /token|secret|password|key/i.test(value) ? "[REDACTED]" : value;
}

function agentRuntimeEventName(event: AgentRuntimeEvent) {
  if (event.type === "protocol") return `agent.protocol.${event.method.replaceAll("/", ".")}`;
  return `agent.${event.type.replaceAll("_", ".")}`;
}

function decideQualityStatus(node: RunNodeRecord): RunNodeRecord["qualityStatus"] {
  if (node.processStatus && node.processStatus !== "completed") return "failed";
  if (node.verificationStatus === "failed") return "failed";
  if (node.agentReportedOutcome === "blocked" || node.agentReportedOutcome === "partial") return "needs_review";
  if (node.verificationStatus === "passed") return "passed";
  if (node.agentReportedOutcome === "success" && !node.verificationStatus) return "needs_review";
  return "unknown";
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

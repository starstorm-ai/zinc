import { EventEmitter } from "node:events";
import path from "node:path";
import type {
  ControlScopeRecord,
  FlowTokenRecord,
  JoinArrivalRecord,
  NodeExecutionRecord,
  RunEvent,
  RunGraphSnapshot,
  RunNodeRecord,
  RunRecord,
  WorkflowDsl,
  WorkflowNode
} from "../../shared/types";
import type { GitServicePort, StorePort, WorkflowServicePort } from "../ports";
import type { HarnessStoreShape } from "../store/json-store";
import type { NodeExecutionOutcome, NodeExecutorPort } from "../nodes/core/node-executor";
import type { ControlNodeHandlerPort } from "../nodes/control/control-node-handler";
import { createId, nowIso } from "../util/id";
import { transitionExecution, transitionScope, type ExecutionEvent, type ScopeEvent } from "../state-machines/transition";

const terminalRunStatuses = new Set(["succeeded", "failed", "canceled"]);
const activeExecutionStatuses = new Set(["pending", "ready", "running", "retrying", "canceling"]);

export class RunService {
  readonly events = new EventEmitter();
  private readonly pumping = new Set<string>();
  private readonly pumpRequested = new Set<string>();

  constructor(
    private readonly store: StorePort,
    private readonly workflows: WorkflowServicePort,
    private readonly git: GitServicePort,
    private readonly nodeExecutors: NodeExecutorPort,
    private readonly controlNodes: ControlNodeHandlerPort
  ) {}

  async createAndStart(input: { workflowId: string; inputJson: Record<string, unknown> }) {
    const version = await this.workflows.publish(input.workflowId);
    const repoPath = String(input.inputJson.repoPath || process.cwd());
    const created = await this.store.mutate((data) => {
      const now = nowIso();
      const run: RunRecord = {
        id: createId("run"), workflowId: version.workflowId, workflowVersionId: version.id,
        status: "created", inputJson: input.inputJson, workspaceRoot: repoPath, createdAt: now
      };
      const rootScope: ControlScopeRecord = {
        id: createId("scope"), runId: run.id, kind: "root", status: "open", createdAt: now
      };
      const start = version.dslJson.nodes.find((node) => node.type === "start");
      if (!start) throw new Error("Published workflow has no start node.");
      data.runs.unshift(run);
      data.controlScopes.push(rootScope);
      data.flowTokens.push(newToken(run.id, start.id, rootScope.id));
      for (const node of version.dslJson.nodes) {
        data.runNodes.push({
          id: createId("rn"), runId: run.id, workflowNodeId: node.id, name: node.name, type: node.type,
          status: node.type === "start" ? "ready" : "pending", attempt: 0
        });
      }
      return { run, event: appendEvent(data, run.id, undefined, "run.created", { rootScopeId: rootScope.id }) };
    });
    this.publishEvents([created.event]);

    try {
      const workspace = await this.git.prepareRunWorkspace({
        runId: created.run.id, repoPath, mode: version.dslJson.settings.workspaceMode, allowDirty: true
      });
      await this.store.mutate((data) => {
        const run = requireRun(data, created.run.id);
        run.workspaceRoot = workspace.worktrees[0]?.path ?? workspace.rootPath;
      });
      await this.addEvent(created.run.id, undefined, "workspace.prepared", workspace);
    } catch (error) {
      await this.addEvent(created.run.id, undefined, "workspace.warning", { message: messageOf(error) });
    }
    void this.startRun(created.run.id);
    return created.run;
  }

  async recoverActiveRuns() {
    const recovered = await this.store.mutate((data) => {
      const runIds: string[] = [];
      const events: RunEvent[] = [];
      for (const run of data.runs.filter((item) => ["preparing", "running", "waiting", "canceling"].includes(item.status))) {
        if (run.status === "canceling") {
          run.status = "canceled";
          run.endedAt = nowIso();
          events.push(appendEvent(data, run.id, undefined, "run.recovered.canceled", {}));
          continue;
        }
        run.status = "running";
        run.endedAt = undefined;
        for (const execution of data.nodeExecutions.filter((item) => item.runId === run.id && activeExecutionStatuses.has(item.status))) {
          moveExecution(execution, "INTERRUPT");
          execution.errorJson = { code: "ORCHESTRATOR_RESTARTED", message: "Execution interrupted by application restart." };
          execution.endedAt = nowIso();
          const token = data.flowTokens.find((item) => item.id === execution.inputTokenId);
          if (token) {
            token.status = "available";
            token.claimedByExecutionId = undefined;
            token.claimedAt = undefined;
            token.attempt = execution.attempt + 1;
          }
        }
        events.push(appendEvent(data, run.id, undefined, "run.recovered", {}));
        runIds.push(run.id);
      }
      return { runIds, events };
    });
    this.publishEvents(recovered.events);
    for (const runId of recovered.runIds) this.schedulePump(runId);
  }

  async listRuns() {
    return (await this.store.load()).runs;
  }

  async getRunGraph(runId: string): Promise<RunGraphSnapshot> {
    const data = await this.store.load();
    const run = requireRun(data, runId);
    const version = data.versions.find((item) => item.id === run.workflowVersionId);
    if (!version) throw new Error(`Workflow version not found: ${run.workflowVersionId}`);
    return {
      run,
      workflow: version.dslJson,
      nodes: data.runNodes.filter((item) => item.runId === runId),
      events: data.events.filter((item) => item.runId === runId).sort((a, b) => a.sequence - b.sequence),
      executions: data.nodeExecutions.filter((item) => item.runId === runId),
      tokens: data.flowTokens.filter((item) => item.runId === runId),
      scopes: data.controlScopes.filter((item) => item.runId === runId),
      joinArrivals: data.joinArrivals.filter((item) => item.runId === runId)
    };
  }

  async resolveApproval(runId: string, nodeId: string, decision: "approved" | "rejected") {
    const result = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      const version = requireVersion(data, run.workflowVersionId).dslJson;
      const node = requireWorkflowNode(version, nodeId);
      const execution = [...data.nodeExecutions]
        .reverse().find((item) => item.runId === runId && item.workflowNodeId === nodeId && item.status === "waiting");
      if (!execution) throw new Error(`Waiting execution not found for node: ${nodeId}`);
      const events = [appendEvent(data, runId, nodeId, "approval.resolved", { decision, executionId: execution.id })];
      if (decision === "rejected") {
        failExecution(data, run, execution, { code: "APPROVAL_REJECTED", message: `Approval rejected at ${nodeId}` });
        failRunState(data, run, execution.errorJson);
        events.push(appendEvent(data, runId, nodeId, "node.failed", { executionId: execution.id, error: execution.errorJson }));
        return { events, resume: false };
      }
      if (node.type === "approval") {
        succeedExecution(data, run, version, execution, { decision }, undefined, events);
      } else {
        moveExecution(execution, "SKIP");
        execution.outputJson = { approval: decision, resumed: true };
        execution.endedAt = nowIso();
        const token = newToken(runId, nodeId, execution.scopeId, execution.branchId, execution.iteration, execution.attempt);
        data.flowTokens.push(token);
        projectNode(data, execution, "ready");
      }
      run.status = "running";
      return { events, resume: true };
    });
    this.publishEvents(result.events);
    if (result.resume) this.schedulePump(runId);
  }

  async retryNode(runId: string, nodeId: string) {
    await this.restartFromNode(runId, nodeId, "node.retry.requested");
  }

  async resumeFromNode(runId: string, nodeId: string) {
    await this.restartFromNode(runId, nodeId, "run.resume_from_node.requested");
  }

  async cancelRun(runId: string, reason = "User requested cancel") {
    const result = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      if (terminalRunStatuses.has(run.status)) return { events: [] as RunEvent[], executionIds: [] as string[] };
      run.status = "canceling";
      const executionIds: string[] = [];
      for (const execution of data.nodeExecutions.filter((item) => item.runId === runId && activeExecutionStatuses.has(item.status))) {
        execution.status = "canceling";
        executionIds.push(execution.id);
      }
      for (const token of data.flowTokens.filter((item) => item.runId === runId && ["available", "claimed"].includes(item.status))) token.status = "canceled";
      for (const scope of data.controlScopes.filter((item) => item.runId === runId && item.status === "open")) scope.status = "canceled";
      return { events: [appendEvent(data, runId, undefined, "run.cancel.requested", { reason })], executionIds };
    });
    this.publishEvents(result.events);
    await Promise.all(result.executionIds.map((id) => this.nodeExecutors.cancelExecution(id, reason)));
    await this.nodeExecutors.cancelRun(runId, reason);
    const completed = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      for (const execution of data.nodeExecutions.filter((item) => item.runId === runId && item.status === "canceling")) {
        execution.status = "canceled";
        execution.endedAt = nowIso();
        projectNode(data, execution, "canceled", { errorJson: { message: reason } });
      }
      run.status = "canceled";
      run.endedAt = nowIso();
      return appendEvent(data, runId, undefined, "run.canceled", { reason });
    });
    this.publishEvents([completed]);
  }

  private async startRun(runId: string) {
    try {
      const started = await this.store.mutate((data) => {
        const run = requireRun(data, runId);
        run.status = "preparing";
        run.startedAt = nowIso();
        return appendEvent(data, runId, undefined, "run.started", {});
      });
      this.publishEvents([started]);
      try {
        const graph = await this.getRunGraph(runId);
        await this.addEvent(runId, undefined, "workspace.inspected", await this.git.inspectRepository(graph.run.workspaceRoot));
      } catch (error) {
        await this.addEvent(runId, undefined, "workspace.warning", { message: messageOf(error) });
      }
      await this.store.mutate((data) => { requireRun(data, runId).status = "running"; });
      this.schedulePump(runId);
    } catch (error) {
      await this.failRun(runId, { code: "RUN_START_FAILED", message: messageOf(error) });
    }
  }

  private schedulePump(runId: string) {
    this.pumpRequested.add(runId);
    queueMicrotask(() => void this.pump(runId));
  }

  private async pump(runId: string) {
    if (this.pumping.has(runId)) return;
    this.pumping.add(runId);
    try {
      while (this.pumpRequested.delete(runId)) {
        while (true) {
          const claimed = await this.claimTokens(runId);
          if (claimed.length === 0) break;
          for (const execution of claimed) void this.execute(execution).finally(() => this.schedulePump(runId));
        }
        await this.reconcileRun(runId);
      }
    } finally {
      this.pumping.delete(runId);
      if (this.pumpRequested.has(runId)) queueMicrotask(() => void this.pump(runId));
    }
  }

  private async claimTokens(runId: string) {
    const result = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      if (run.status !== "running") return { executions: [] as NodeExecutionRecord[], events: [] as RunEvent[] };
      const workflow = requireVersion(data, run.workflowVersionId).dslJson;
      const running = data.nodeExecutions.filter((item) => item.runId === runId && activeExecutionStatuses.has(item.status)).length;
      const capacity = Math.max(0, workflow.settings.maxConcurrency - running);
      const candidates = data.flowTokens.filter((item) => item.runId === runId && item.status === "available" && Date.parse(item.createdAt) <= Date.now());
      const executions: NodeExecutionRecord[] = [];
      const events: RunEvent[] = [];
      for (const token of candidates) {
        if (executions.length >= capacity) break;
        if (!scopeAllowsClaim(data, token)) continue;
        const now = nowIso();
        const execution: NodeExecutionRecord = {
          id: createId("nex"), runId, workflowNodeId: token.nodeId, inputTokenId: token.id,
          activationKey: `${token.scopeId}:${token.branchId ?? "_"}:${token.nodeId}:${token.id}`,
          scopeId: token.scopeId, branchId: token.branchId, iteration: token.iteration,
          attempt: Math.max(1, token.attempt), status: "ready", createdAt: now
        };
        token.status = "claimed";
        token.claimedByExecutionId = execution.id;
        token.claimedAt = now;
        data.nodeExecutions.push(execution);
        projectNode(data, execution, "ready");
        events.push(appendEvent(data, runId, token.nodeId, "node.ready", executionContext(execution)));
        executions.push(structuredClone(execution));
      }
      return { executions, events };
    });
    this.publishEvents(result.events);
    return result.executions;
  }

  private async execute(execution: NodeExecutionRecord) {
    const started = await this.store.mutate((data) => {
      const current = requireExecution(data, execution.id);
      const run = requireRun(data, execution.runId);
      if (current.status !== "ready" || run.status !== "running") return undefined;
      moveExecution(current, "START");
      current.startedAt = nowIso();
      projectNode(data, current, "running");
      return appendEvent(data, execution.runId, execution.workflowNodeId, "node.started", executionContext(current));
    });
    if (!started) return;
    this.publishEvents([started]);

    const graph = await this.getRunGraph(execution.runId);
    const node = requireWorkflowNode(graph.workflow, execution.workflowNodeId);
    try {
      if (node.type === "start") return void await this.finish(execution.id, { status: "succeeded", output: { started: true } });
      if (node.type === "if") return void await this.executeIf(execution, node, graph);
      if (node.type === "parallel") return void await this.executeParallel(execution, node, graph);
      if (node.type === "join") return void await this.executeJoin(execution, node, graph);
      if (node.type === "loop") return void await this.executeLoop(execution, node, graph);
      if (node.type === "approval") {
        await this.addEvent(execution.runId, node.id, "approval.requested", {
          executionId: execution.id, message: node.config.message ?? "Approve this step?", options: node.config.options ?? ["approved", "rejected"]
        });
        return void await this.finish(execution.id, { status: "waiting", reason: "approval", details: node.config });
      }
      if (node.type === "report") {
        const markdown = buildReport(graph);
        await this.addEvent(execution.runId, node.id, "artifact.created", { executionId: execution.id, type: "markdown", content: markdown });
        return void await this.finish(execution.id, { status: "succeeded", output: { markdown } });
      }
      if (!this.nodeExecutors.has(node.type)) {
        return void await this.finish(execution.id, { status: "failed", error: { code: "NODE_EXECUTOR_NOT_FOUND", message: `No executor for ${node.type}` }, retryable: false });
      }
      const outcome = await this.nodeExecutors.execute({
        runId: execution.runId, executionId: execution.id, attempt: execution.attempt,
        scopeId: execution.scopeId, branchId: execution.branchId, iteration: execution.iteration,
        node, snapshot: graph,
        emit: (type, payload) => this.addEvent(execution.runId, node.id, type, { executionId: execution.id, ...objectPayload(payload) }).then(() => undefined)
      });
      await this.finish(execution.id, outcome);
    } catch (error) {
      await this.finish(execution.id, { status: "failed", error: { code: "ORCHESTRATOR_EXECUTION_ERROR", message: messageOf(error) }, retryable: false });
    }
  }

  private async executeIf(execution: NodeExecutionRecord, node: WorkflowNode, graph: RunGraphSnapshot) {
    const outcome = this.controlNodes.evaluate({ node, execution, snapshot: graph });
    if (outcome.type === "fail") {
      await this.finish(execution.id, { status: "failed", error: { code: outcome.code, message: outcome.message, details: outcome.details }, retryable: false });
      return;
    }
    if (outcome.type !== "route") throw new Error(`If handler returned invalid outcome: ${outcome.type}`);
    await this.finish(execution.id, { status: "succeeded", output: outcome.output }, outcome.outlet);
  }

  private async executeParallel(execution: NodeExecutionRecord, node: WorkflowNode, graph: RunGraphSnapshot) {
    const outcome = this.controlNodes.evaluate({ node, execution, snapshot: graph });
    if (outcome.type === "fail") {
      await this.finish(execution.id, { status: "failed", error: { code: outcome.code, message: outcome.message, details: outcome.details }, retryable: false });
      return;
    }
    if (outcome.type !== "fork") throw new Error(`Parallel handler returned invalid outcome: ${outcome.type}`);
    const result = await this.store.mutate((data) => {
      const current = requireExecution(data, execution.id);
      const run = requireRun(data, execution.runId);
      const token = requireToken(data, current.inputTokenId);
      const now = nowIso();
      const branches = outcome.branches.map((branch) => branch.branchId);
      const scope: ControlScopeRecord = {
        id: createId("scope"), runId: run.id, parentScopeId: current.scopeId, kind: "parallel",
        gatewayNodeId: node.id, joinNodeId: outcome.joinId, status: "open", branchIds: branches,
        metadataJson: {
          maxConcurrency: outcome.maxConcurrency,
          failPolicy: outcome.failPolicy,
          parentBranchId: current.branchId
        },
        createdAt: now
      };
      data.controlScopes.push(scope);
      token.status = "consumed";
      token.consumedAt = now;
      moveExecution(current, "SUCCEED");
      current.outputJson = { scopeId: scope.id, branches };
      current.endedAt = now;
      for (const branch of outcome.branches) data.flowTokens.push(newToken(run.id, branch.targetNodeId, scope.id, branch.branchId, undefined, 1, current.id, branch.edgeId));
      projectNode(data, current, "succeeded", { outputJson: current.outputJson });
      return [
        appendEvent(data, run.id, node.id, "parallel.opened", { executionId: current.id, scopeId: scope.id, branches, joinId: outcome.joinId }),
        appendEvent(data, run.id, node.id, "node.completed", { executionId: current.id, outputJson: current.outputJson })
      ];
    });
    this.publishEvents(result);
  }

  private async executeJoin(execution: NodeExecutionRecord, node: WorkflowNode, graph: RunGraphSnapshot) {
    const scope = graph.scopes.find((item) => item.id === execution.scopeId);
    if (!scope || scope.kind !== "parallel" || scope.joinNodeId !== node.id) {
      await this.finish(execution.id, { status: "succeeded", output: { joined: true, mode: "exclusive" } });
      return;
    }
    const transition = await this.store.mutate((data) => {
      const current = requireExecution(data, execution.id);
      const run = requireRun(data, current.runId);
      const token = requireToken(data, current.inputTokenId);
      const liveScope = data.controlScopes.find((item) => item.id === current.scopeId)!;
      const branchId = current.branchId;
      if (!branchId) throw new Error("Parallel join arrival has no branch id.");
      const existing = data.joinArrivals.find((item) => item.scopeId === liveScope.id && item.joinNodeId === node.id && item.branchId === branchId);
      if (!existing) {
        const source = current.inputTokenId ? data.nodeExecutions.find((item) => item.id === token.sourceExecutionId) : undefined;
        const arrival: JoinArrivalRecord = {
          id: createId("join"), runId: run.id, scopeId: liveScope.id, joinNodeId: node.id, branchId,
          tokenId: token.id,
          sourceExecutionId: token.sourceExecutionId,
          status: source?.status === "failed" ? "failed" : source?.status === "canceled" ? "canceled" : "succeeded",
          outputJson: source?.status === "failed" ? { output: source.outputJson, error: source.errorJson } : source?.outputJson,
          arrivedAt: nowIso()
        };
        data.joinArrivals.push(arrival);
      }
      token.status = "consumed";
      token.consumedAt = nowIso();
      const arrivals = data.joinArrivals.filter((item) => item.scopeId === liveScope.id && item.joinNodeId === node.id);
      const controlOutcome = this.controlNodes.evaluate({ node, execution: current, snapshot: graph, scope: liveScope, arrivals });
      const events = [appendEvent(data, run.id, node.id, "join.arrived", { executionId: current.id, scopeId: liveScope.id, branchId, arrived: arrivals.length, expected: liveScope.branchIds?.length })];
      const cancelExecutionIds: string[] = [];
      if (controlOutcome.type === "wait") {
        moveExecution(current, "WAIT");
        current.outputJson = { arrived: controlOutcome.arrived, expected: controlOutcome.expected };
        projectNode(data, current, "waiting", { outputJson: current.outputJson });
        return { events, cancelExecutionIds };
      }
      if (controlOutcome.type === "fail") {
        const error = { code: controlOutcome.code, message: controlOutcome.message, details: controlOutcome.details };
        failExecution(data, run, current, error, { arrivals });
        moveScope(liveScope, "FAIL");
        liveScope.endedAt = nowIso();
        failRunState(data, run, error);
        events.push(appendEvent(data, run.id, node.id, "join.failed", { executionId: current.id, scopeId: liveScope.id, error }));
        return { events, cancelExecutionIds };
      }
      if (controlOutcome.type !== "release") throw new Error(`Join handler returned invalid outcome: ${controlOutcome.type}`);
      const now = nowIso();
      for (const waiting of data.nodeExecutions.filter((item) => item.runId === run.id && item.workflowNodeId === node.id && item.scopeId === liveScope.id && item.status === "waiting")) {
        moveExecution(waiting, "SKIP");
        waiting.outputJson = { joinedByExecutionId: current.id };
        waiting.endedAt = now;
      }
      const failedBranches = arrivals
        .map((arrival) => data.nodeExecutions.find((item) => item.id === arrival.sourceExecutionId))
        .filter((item) => item?.status === "failed");
      const failPolicy = String(liveScope.metadataJson?.failPolicy ?? "failFast");
      if (failedBranches.length && failPolicy === "waitAll" && controlOutcome.waitFor === "all") {
        const error = {
          code: "PARALLEL_BRANCH_FAILED",
          message: `${failedBranches.length} parallel branch execution(s) failed.`,
          details: failedBranches.map((item) => ({ executionId: item?.id, error: item?.errorJson }))
        };
        failExecution(data, run, current, error, { arrivals });
        moveScope(liveScope, "FAIL");
        liveScope.endedAt = now;
        failRunState(data, run, error);
        events.push(appendEvent(data, run.id, node.id, "join.failed", { executionId: current.id, scopeId: liveScope.id, error }));
        return { events, cancelExecutionIds };
      }
      moveExecution(current, "SUCCEED");
      current.outputJson = { joined: true, waitFor: controlOutcome.waitFor, winnerBranchId: controlOutcome.winnerBranchId, scopeId: liveScope.id, arrivals: arrivals.map((item) => ({ branchId: item.branchId, status: item.status, output: item.outputJson })) };
      current.endedAt = now;
      moveScope(liveScope, "COMPLETE");
      liveScope.endedAt = now;
      if (controlOutcome.waitFor === "any") {
        for (const pending of data.flowTokens.filter((item) => item.runId === run.id && item.scopeId === liveScope.id && ["available", "claimed"].includes(item.status))) pending.status = "canceled";
        for (const active of data.nodeExecutions.filter((item) => item.runId === run.id && item.scopeId === liveScope.id && activeExecutionStatuses.has(item.status) && item.id !== current.id)) {
          active.status = "canceling";
          cancelExecutionIds.push(active.id);
        }
      }
      const parentScopeId = liveScope.parentScopeId;
      if (!parentScopeId) throw new Error("Parallel scope has no parent scope.");
      propagate(data, run, graph.workflow, current, parentScopeId, undefined, liveScope.metadataJson?.parentBranchId as string | undefined);
      projectNode(data, current, "succeeded", { outputJson: current.outputJson });
      events.push(appendEvent(data, run.id, node.id, "join.released", { executionId: current.id, scopeId: liveScope.id, waitFor: controlOutcome.waitFor, winnerBranchId: controlOutcome.winnerBranchId, arrivals: arrivals.length }));
      events.push(appendEvent(data, run.id, node.id, "node.completed", { executionId: current.id, outputJson: current.outputJson }));
      return { events, cancelExecutionIds };
    });
    this.publishEvents(transition.events);
    await Promise.all(transition.cancelExecutionIds.map((id) => this.nodeExecutors.cancelExecution(id, "join any released")));
  }

  private async executeLoop(execution: NodeExecutionRecord, node: WorkflowNode, graph: RunGraphSnapshot) {
    const transition = await this.store.mutate((data) => {
      const current = requireExecution(data, execution.id);
      const run = requireRun(data, current.runId);
      const inputToken = requireToken(data, current.inputTokenId);
      let scope = data.controlScopes.find((item) => item.id === current.scopeId);
      if (!scope || scope.kind !== "loop" || scope.gatewayNodeId !== node.id) {
        scope = {
          id: createId("scope"), runId: run.id, parentScopeId: current.scopeId, kind: "loop", gatewayNodeId: node.id,
          status: "open", iteration: 0, maxIterations: Number(node.config.maxIterations ?? 1), createdAt: nowIso()
        };
        data.controlScopes.push(scope);
      }
      inputToken.status = "consumed";
      inputToken.consumedAt = nowIso();
      const controlOutcome = this.controlNodes.evaluate({ node, execution: current, snapshot: graph, scope });
      const events: RunEvent[] = [];
      if (controlOutcome.type === "fail") {
        failExecution(data, run, current, { code: controlOutcome.code, message: controlOutcome.message, details: controlOutcome.details });
        moveScope(scope, "FAIL");
        scope.endedAt = nowIso();
        failRunState(data, run, current.errorJson);
        events.push(appendEvent(data, run.id, node.id, "loop.failed", { executionId: current.id, error: current.errorJson }));
        return events;
      }
      if (controlOutcome.type !== "iterate" && controlOutcome.type !== "exit_loop") throw new Error(`Loop handler returned invalid outcome: ${controlOutcome.type}`);
      const loop = controlOutcome.type === "iterate";
      moveExecution(current, "SUCCEED");
      current.outputJson = {
        looped: loop,
        iteration: controlOutcome.iteration,
        maxIterations: controlOutcome.maxIterations,
        limitReached: controlOutcome.type === "exit_loop" ? controlOutcome.limitReached : false
      };
      current.endedAt = nowIso();
      if (loop) {
        scope.iteration = controlOutcome.iteration;
        data.flowTokens.push(newToken(run.id, controlOutcome.targetNodeId, scope.id, current.branchId, controlOutcome.iteration, 1, current.id, controlOutcome.edgeId));
        events.push(appendEvent(data, run.id, node.id, "loop.iteration.started", { executionId: current.id, scopeId: scope.id, iteration: controlOutcome.iteration, maxIterations: controlOutcome.maxIterations }));
      } else {
        moveScope(scope, "COMPLETE");
        scope.endedAt = nowIso();
        if (!scope.parentScopeId) throw new Error("Loop scope has no parent scope.");
        data.flowTokens.push(newToken(run.id, controlOutcome.targetNodeId, scope.parentScopeId, current.branchId, undefined, 1, current.id, controlOutcome.edgeId));
        events.push(appendEvent(data, run.id, node.id, "loop.completed", { executionId: current.id, scopeId: scope.id, iterations: controlOutcome.iteration, limitReached: controlOutcome.limitReached }));
      }
      projectNode(data, current, "succeeded", { outputJson: current.outputJson });
      events.push(appendEvent(data, run.id, node.id, "node.completed", { executionId: current.id, outputJson: current.outputJson }));
      return events;
    });
    this.publishEvents(transition);
  }

  private async finish(executionId: string, outcome: NodeExecutionOutcome, outlet?: string) {
    const transition = await this.store.mutate((data) => {
      const execution = requireExecution(data, executionId);
      const run = requireRun(data, execution.runId);
      if (execution.status === "canceling" || run.status === "canceling" || run.status === "canceled" || run.status === "failed") {
        finishExecutionCancellation(execution);
        execution.endedAt = nowIso();
        projectNode(data, execution, "canceled");
        return [appendEvent(data, run.id, execution.workflowNodeId, "node.canceled", executionContext(execution))];
      }
      const workflow = requireVersion(data, run.workflowVersionId).dslJson;
      const token = requireToken(data, execution.inputTokenId);
      const events: RunEvent[] = [];
      token.status = "consumed";
      token.consumedAt = nowIso();
      if (outcome.status === "waiting") {
        moveExecution(execution, "WAIT");
        execution.outputJson = { reason: outcome.reason, details: outcome.details };
        projectNode(data, execution, "waiting", { outputJson: execution.outputJson });
        run.status = "waiting";
        events.push(appendEvent(data, run.id, execution.workflowNodeId, "node.waiting", { ...executionContext(execution), reason: outcome.reason, details: outcome.details }));
      } else if (outcome.status === "canceled") {
        finishExecutionCancellation(execution);
        execution.outputJson = outcome.partialOutput;
        execution.errorJson = outcome.reason ? { message: outcome.reason } : undefined;
        execution.endedAt = nowIso();
        projectNode(data, execution, "canceled", { outputJson: outcome.partialOutput, errorJson: execution.errorJson });
        events.push(appendEvent(data, run.id, execution.workflowNodeId, "node.canceled", { ...executionContext(execution), reason: outcome.reason }));
      } else if (outcome.status === "failed") {
        execution.outputJson = outcome.partialOutput;
        const node = requireWorkflowNode(workflow, execution.workflowNodeId);
        if (shouldRetry(node, execution, outcome)) {
          moveExecution(execution, "FAIL");
          execution.errorJson = outcome.error;
          execution.endedAt = nowIso();
          const delayMs = retryDelay(node, execution.attempt);
          const retryToken = newToken(run.id, node.id, execution.scopeId, execution.branchId, execution.iteration, execution.attempt + 1);
          data.flowTokens.push(retryToken);
          projectNode(data, execution, "ready", { errorJson: outcome.error, outputJson: outcome.partialOutput });
          events.push(appendEvent(data, run.id, node.id, "node.retry.scheduled", { executionId, attempt: execution.attempt + 1, delayMs, error: outcome.error }));
          if (delayMs > 0) retryToken.createdAt = new Date(Date.now() + delayMs).toISOString();
        } else {
          const scope = data.controlScopes.find((item) => item.id === execution.scopeId);
          const failPolicy = scope?.kind === "parallel" ? String(scope.metadataJson?.failPolicy ?? "failFast") : "failFast";
          if (scope?.kind === "parallel" && failPolicy !== "failFast" && scope.joinNodeId) {
            const handledError = failPolicy === "continueOnError" ? { ...outcome.error, handled: "continueOnError" } : outcome.error;
            failExecution(data, run, execution, handledError, outcome.partialOutput);
            data.flowTokens.push(newToken(run.id, scope.joinNodeId, scope.id, execution.branchId, execution.iteration, 1, execution.id));
            events.push(appendEvent(data, run.id, execution.workflowNodeId, "parallel.branch.failed", {
              ...executionContext(execution), failPolicy, error: handledError
            }));
          } else {
            failExecution(data, run, execution, outcome.error, outcome.partialOutput);
            failRunState(data, run, outcome.error);
            events.push(appendEvent(data, run.id, execution.workflowNodeId, "node.failed", { ...executionContext(execution), error: outcome.error }));
          }
        }
      } else {
        succeedExecution(data, run, workflow, execution, outcome.output, outlet, events);
      }
      return events;
    });
    this.publishEvents(transition);
    const runId = await this.executionRunId(executionId);
    const run = (await this.store.load()).runs.find((item) => item.id === runId);
    if (run?.status === "failed") await this.nodeExecutors.cancelRun(runId, "run failed");
    this.schedulePump(runId);
    if (outcome.status === "succeeded") void this.captureWorkspace(executionId);
  }

  private async reconcileRun(runId: string) {
    const transition = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      if (terminalRunStatuses.has(run.status) || run.status === "canceling") return { events: [] as RunEvent[] };
      const available = data.flowTokens.some((item) => item.runId === runId && item.status === "available" && Date.parse(item.createdAt) <= Date.now());
      const futureTokens = data.flowTokens.filter((item) => item.runId === runId && item.status === "available" && Date.parse(item.createdAt) > Date.now());
      const active = data.nodeExecutions.some((item) => item.runId === runId && activeExecutionStatuses.has(item.status));
      const waitingExecutions = data.nodeExecutions.filter((item) => item.runId === runId && item.status === "waiting");
      const externalWaiting = waitingExecutions.some((item) => {
        const output = item.outputJson as { reason?: string } | undefined;
        return Boolean(output?.reason);
      });
      if (externalWaiting && !available && !active && futureTokens.length === 0) {
        run.status = "waiting";
        return { events: [] as RunEvent[] };
      }
      if (available || active || futureTokens.length) {
        if (run.status === "waiting" && available) run.status = "running";
        const nextWakeAt = futureTokens.length ? Math.min(...futureTokens.map((item) => Date.parse(item.createdAt))) : undefined;
        return { events: [] as RunEvent[], nextWakeAt };
      }
      if (waitingExecutions.length) {
        const error = {
          code: "ORCHESTRATION_DEADLOCK",
          message: "The scheduler is quiescent with an unsatisfied internal barrier.",
          details: waitingExecutions.map((item) => ({ executionId: item.id, nodeId: item.workflowNodeId, output: item.outputJson }))
        };
        failRunState(data, run, error);
        return { events: [appendEvent(data, runId, undefined, "orchestration.deadlock.detected", error)] };
      }
      const failed = data.nodeExecutions.find((item) => item.runId === runId && item.status === "failed" && !hasRetryToken(data, item) && !isHandledFailure(item.errorJson));
      if (failed) {
        failRunState(data, run, failed.errorJson);
        return { events: [appendEvent(data, runId, failed.workflowNodeId, "run.failed", { executionId: failed.id, error: failed.errorJson })] };
      }
      run.status = "succeeded";
      run.endedAt = nowIso();
      const terminal = data.nodeExecutions.filter((item) => item.runId === runId && item.status === "succeeded" && !data.flowTokens.some((token) => token.sourceExecutionId === item.id));
      run.terminalExecutionIds = terminal.map((item) => item.id);
      run.resultJson = terminal.map((item) => item.outputJson);
      for (const scope of data.controlScopes.filter((item) => item.runId === runId && item.status === "open")) {
        moveScope(scope, "COMPLETE");
        scope.endedAt = nowIso();
      }
      for (const node of data.runNodes.filter((item) => item.runId === runId && (item.status === "pending" || item.status === "ready"))) {
        node.status = "skipped";
        node.endedAt = nowIso();
      }
      return { events: [appendEvent(data, runId, undefined, "run.completed", { terminalExecutionIds: run.terminalExecutionIds, result: run.resultJson })] };
    });
    this.publishEvents(transition.events);
    if (transition.nextWakeAt) setTimeout(() => this.schedulePump(runId), Math.max(1, transition.nextWakeAt - Date.now())).unref();
  }

  private async restartFromNode(runId: string, nodeId: string, eventType: string) {
    const transition = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      const root = data.controlScopes.find((item) => item.runId === runId && item.kind === "root");
      if (!root) throw new Error(`Root scope not found for run: ${runId}`);
      for (const token of data.flowTokens.filter((item) => item.runId === runId && ["available", "claimed"].includes(item.status))) token.status = "canceled";
      const latestAttempt = Math.max(0, ...data.nodeExecutions.filter((item) => item.runId === runId && item.workflowNodeId === nodeId).map((item) => item.attempt));
      data.flowTokens.push(newToken(runId, nodeId, root.id, undefined, undefined, latestAttempt + 1));
      const projection = data.runNodes.find((item) => item.runId === runId && item.workflowNodeId === nodeId);
      if (projection) Object.assign(projection, { status: "ready", errorJson: undefined, endedAt: undefined });
      run.status = "running";
      run.endedAt = undefined;
      run.errorJson = undefined;
      return appendEvent(data, runId, nodeId, eventType, { attempt: latestAttempt + 1 });
    });
    this.publishEvents([transition]);
    this.schedulePump(runId);
  }

  private async failRun(runId: string, error: unknown) {
    const event = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      failRunState(data, run, error);
      return appendEvent(data, runId, undefined, "run.failed", { error });
    });
    this.publishEvents([event]);
  }

  private async captureWorkspace(executionId: string) {
    try {
      const data = await this.store.load();
      const execution = requireExecution(data, executionId);
      const run = requireRun(data, execution.runId);
      const checkpoint = await this.git.createCheckpoint({ runId: run.id, nodeId: execution.workflowNodeId, repoPath: run.workspaceRoot, label: `${execution.workflowNodeId}-${execution.id}` });
      await this.addEvent(run.id, execution.workflowNodeId, "checkpoint.created", { executionId, ...objectPayload(checkpoint) });
      const diff = await this.git.getDiff(run.workspaceRoot);
      if (diff.files.length) await this.addEvent(run.id, execution.workflowNodeId, "workspace.diff.created", { executionId, ...diff });
    } catch {
      // Checkpoints are optional for non-git workspaces.
    }
  }

  private async executionRunId(executionId: string) {
    return requireExecution(await this.store.load(), executionId).runId;
  }

  private async addEvent(runId: string, nodeId: string | undefined, type: string, payload: unknown) {
    const event = await this.store.mutate((data) => appendEvent(data, runId, nodeId, type, payload));
    this.publishEvents([event]);
    return event;
  }

  private publishEvents(events: RunEvent[]) {
    for (const event of events) this.events.emit("event", event);
    if (events.length) this.events.emit("updated", events[0].runId);
  }
}

function succeedExecution(
  data: HarnessStoreShape,
  run: RunRecord,
  workflow: WorkflowDsl,
  execution: NodeExecutionRecord,
  output: unknown,
  outlet: string | undefined,
  events: RunEvent[]
) {
  const token = requireToken(data, execution.inputTokenId);
  token.status = "consumed";
  token.consumedAt = nowIso();
  moveExecution(execution, "SUCCEED");
  execution.outputJson = output;
  execution.endedAt = nowIso();
  propagate(data, run, workflow, execution, execution.scopeId, outlet);
  projectNode(data, execution, "succeeded", { outputJson: output, errorJson: undefined });
  events.push(appendEvent(data, run.id, execution.workflowNodeId, "node.completed", { ...executionContext(execution), outputJson: output }));
}

function propagate(
  data: HarnessStoreShape,
  run: RunRecord,
  workflow: WorkflowDsl,
  execution: NodeExecutionRecord,
  scopeId: string,
  outlet?: string,
  branchId = execution.branchId
) {
  const outgoing = workflow.edges.filter((edge) => edge.from === execution.workflowNodeId && (outlet === undefined || edge.outlet === outlet));
  for (const edge of outgoing) {
    data.flowTokens.push(newToken(run.id, edge.to, scopeId, branchId, execution.iteration, 1, execution.id, edge.id));
  }
}

function failExecution(data: HarnessStoreShape, run: RunRecord, execution: NodeExecutionRecord, error: unknown, partialOutput?: unknown) {
  const token = data.flowTokens.find((item) => item.id === execution.inputTokenId);
  if (token) {
    token.status = "consumed";
    token.consumedAt = nowIso();
  }
  moveExecution(execution, "FAIL");
  execution.errorJson = error;
  execution.outputJson = partialOutput;
  execution.endedAt = nowIso();
  projectNode(data, execution, "failed", { errorJson: error, outputJson: partialOutput });
  void run;
}

function failRunState(data: HarnessStoreShape, run: RunRecord, error: unknown) {
  run.status = "failed";
  run.errorJson = error;
  run.endedAt = nowIso();
  for (const token of data.flowTokens.filter((item) => item.runId === run.id && ["available", "claimed"].includes(item.status))) token.status = "canceled";
  for (const scope of data.controlScopes.filter((item) => item.runId === run.id && item.status === "open")) {
    moveScope(scope, "FAIL");
    scope.endedAt = nowIso();
  }
}

function moveExecution(execution: NodeExecutionRecord, event: ExecutionEvent) {
  const transition = transitionExecution(execution.status, event);
  if (!transition.ok) throw new Error(transition.reason);
  execution.status = transition.state;
}

function finishExecutionCancellation(execution: NodeExecutionRecord) {
  if (execution.status !== "canceling") moveExecution(execution, "CANCEL");
  if (execution.status === "canceling") moveExecution(execution, "CANCELED");
}

function moveScope(scope: ControlScopeRecord, event: ScopeEvent) {
  const transition = transitionScope(scope.status, event);
  if (!transition.ok) throw new Error(transition.reason);
  scope.status = transition.state;
}

function projectNode(data: HarnessStoreShape, execution: NodeExecutionRecord, status: RunNodeRecord["status"], patch: Partial<RunNodeRecord> = {}) {
  const node = data.runNodes.find((item) => item.runId === execution.runId && item.workflowNodeId === execution.workflowNodeId);
  if (!node) return;
  const output = (patch.outputJson ?? execution.outputJson ?? {}) as Record<string, unknown>;
  Object.assign(node, patch, {
    status,
    attempt: execution.attempt,
    latestExecutionId: execution.id,
    startedAt: execution.startedAt ?? node.startedAt,
    endedAt: execution.endedAt,
    processStatus: output.processStatus ?? node.processStatus,
    agentReportedOutcome: output.agentReportedOutcome ?? node.agentReportedOutcome,
    verificationStatus: output.verificationStatus ?? node.verificationStatus
  });
  node.qualityStatus = decideQualityStatus(node);
}

function appendEvent(data: HarnessStoreShape, runId: string, nodeId: string | undefined, type: string, payload: unknown): RunEvent {
  const sequence = Math.max(0, ...data.events.filter((item) => item.runId === runId).map((item) => item.sequence)) + 1;
  const event: RunEvent = { id: createId("evt"), runId, nodeId, type, payload, sequence, createdAt: nowIso() };
  data.events.push(event);
  return event;
}

function newToken(
  runId: string,
  nodeId: string,
  scopeId: string,
  branchId?: string,
  iteration?: number,
  attempt = 1,
  sourceExecutionId?: string,
  edgeId?: string
): FlowTokenRecord {
  return { id: createId("tok"), runId, nodeId, scopeId, branchId, iteration, sourceExecutionId, edgeId, status: "available", attempt, createdAt: nowIso() };
}

function shouldRetry(node: WorkflowNode, execution: NodeExecutionRecord, outcome: Extract<NodeExecutionOutcome, { status: "failed" }>) {
  const retry = node.retry;
  if (!retry || !outcome.retryable || execution.attempt >= retry.maxAttempts) return false;
  if (retry.retryOnErrorCodes?.length && !retry.retryOnErrorCodes.includes(outcome.error.code)) return false;
  const exitCode = (outcome.error.details as { exitCode?: number } | undefined)?.exitCode;
  if (retry.retryOnExitCodes?.length && (exitCode === undefined || !retry.retryOnExitCodes.includes(exitCode))) return false;
  return true;
}

function retryDelay(node: WorkflowNode, attempt: number) {
  const base = node.retry?.backoffMs ?? 0;
  return Math.round(base * Math.pow(node.retry?.backoffMultiplier ?? 1, Math.max(0, attempt - 1)));
}

function scopeAllowsClaim(data: HarnessStoreShape, token: FlowTokenRecord) {
  if (Date.parse(token.createdAt) > Date.now()) return false;
  const scope = data.controlScopes.find((item) => item.id === token.scopeId);
  if (!scope || scope.status !== "open") return false;
  if (scope.kind !== "parallel") return true;
  const max = Number(scope.metadataJson?.maxConcurrency ?? scope.branchIds?.length ?? 1);
  const active = data.nodeExecutions.filter((item) => item.runId === token.runId && item.scopeId === scope.id && activeExecutionStatuses.has(item.status)).length;
  return active < max;
}

function hasRetryToken(data: HarnessStoreShape, execution: NodeExecutionRecord) {
  return data.flowTokens.some((token) => token.runId === execution.runId && token.nodeId === execution.workflowNodeId && token.scopeId === execution.scopeId && token.attempt > execution.attempt && token.status !== "canceled");
}

function isHandledFailure(error: unknown) {
  return Boolean(error && typeof error === "object" && (error as Record<string, unknown>).handled === "continueOnError");
}

function requireRun(data: HarnessStoreShape, runId: string) {
  const run = data.runs.find((item) => item.id === runId);
  if (!run) throw new Error(`Run not found: ${runId}`);
  return run;
}

function requireVersion(data: HarnessStoreShape, versionId: string) {
  const version = data.versions.find((item) => item.id === versionId);
  if (!version) throw new Error(`Workflow version not found: ${versionId}`);
  return version;
}

function requireExecution(data: HarnessStoreShape, executionId: string) {
  const execution = data.nodeExecutions.find((item) => item.id === executionId);
  if (!execution) throw new Error(`Node execution not found: ${executionId}`);
  return execution;
}

function requireToken(data: HarnessStoreShape, tokenId: string) {
  const token = data.flowTokens.find((item) => item.id === tokenId);
  if (!token) throw new Error(`Flow token not found: ${tokenId}`);
  return token;
}

function requireWorkflowNode(workflow: WorkflowDsl, nodeId: string) {
  const node = workflow.nodes.find((item) => item.id === nodeId);
  if (!node) throw new Error(`Workflow node not found: ${nodeId}`);
  return node;
}

function executionContext(execution: NodeExecutionRecord) {
  return {
    executionId: execution.id, attempt: execution.attempt, scopeId: execution.scopeId,
    branchId: execution.branchId, iteration: execution.iteration, tokenId: execution.inputTokenId
  };
}

function decideQualityStatus(node: RunNodeRecord): RunNodeRecord["qualityStatus"] {
  if (node.processStatus && node.processStatus !== "completed") return "failed";
  if (node.verificationStatus === "failed") return "failed";
  if (node.agentReportedOutcome === "blocked" || node.agentReportedOutcome === "partial") return "needs_review";
  if (node.verificationStatus === "passed") return "passed";
  if (node.agentReportedOutcome === "success") return "needs_review";
  return "unknown";
}

function buildReport(graph: RunGraphSnapshot) {
  return [
    `# ${graph.workflow.name}`, "", `Run: ${graph.run.id}`, `Status: ${graph.run.status}`,
    `Workspace: ${path.normalize(graph.run.workspaceRoot)}`, "", "## Nodes",
    ...graph.nodes.map((node) => `- ${node.name}: ${node.status} (attempt ${node.attempt})`), "", "## Recent Events",
    ...graph.events.slice(-10).map((event) => `- ${event.sequence}. ${event.type}`)
  ].join("\n");
}

function objectPayload(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : { value };
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

import { EventEmitter } from "node:events";
import type {
  ControlScopeRecord,
  DataPacketRecord,
  FlowTokenRecord,
  JsonValue,
  JoinArrivalRecord,
  NodeExecutionRecord,
  RunEvent,
  RunGraphSnapshot,
  RunNodeRecord,
  RunRecord,
  StateChannelContract,
  StateSnapshotRecord,
  WorkflowDsl,
  WorkflowNode
} from "../../shared/types";
import type { StorePort, WorkflowServicePort } from "../ports";
import type { HarnessStoreShape } from "../store/json-store";
import type { NodeExecutionOutcome, NodeExecutorPort } from "../nodes/core/node-executor";
import { evaluateBinding, evaluateCondition, evaluateExpression, resolveBindings, type EvaluationContext } from "../nodes/core/evaluator";
import { schemaHash, validateJsonValue } from "../nodes/core/json-schema";
import { createId, nowIso } from "../util/id";

const terminalRunStatuses = new Set(["succeeded", "failed", "canceled"]);
const activeExecutionStatuses = new Set(["ready", "running", "retrying", "canceling"]);
const cancellableExecutionStatuses = new Set(["ready", "running", "waiting", "retrying", "canceling"]);
const recoverableRunStatuses = new Set(["created", "preparing", "running", "waiting", "canceling"]);

export class RunService {
  readonly events = new EventEmitter();
  private readonly pumping = new Set<string>();
  private readonly pumpRequested = new Set<string>();

  constructor(
    private readonly store: StorePort,
    private readonly workflows: WorkflowServicePort,
    private readonly nodeExecutors: NodeExecutorPort,
    private readonly workspaceRoot: () => string = () => process.cwd()
  ) {}

  async createAndStart(input: { workflowId: string; startNodeId: string; payload: JsonValue }) {
    const version = await this.workflows.getRunnableVersion(input.workflowId);
    const initialNode = version.dslJson.nodes.find((node) => node.id === input.startNodeId);
    if (!initialNode) throw new Error(`Run start node not found: ${input.startNodeId}`);
    if (initialNode.type !== "agent" && initialNode.type !== "shell") {
      throw new Error(`Run can only start from an Agent or Shell node: ${input.startNodeId}`);
    }
    const runtimeRoot = this.workspaceRoot();
    const initialInput = resolveInitialNodeInput(initialNode, input.payload, runtimeRoot);
    const created = await this.store.mutate((data) => {
      const now = nowIso();
      const run: RunRecord = {
        id: createId("run"), workflowId: version.workflowId, workflowVersionId: version.id,
        startNodeId: initialNode.id, status: "created", initialInputJson: initialInput,
        workspaceRoot: runtimeRoot, createdAt: now
      };
      const rootScope: ControlScopeRecord = { id: createId("scope"), runId: run.id, kind: "root", status: "open", createdAt: now };
      const stateSnapshot = createInitialStateSnapshot(run.id, rootScope.id, version.dslJson, now);
      const executionId = createId("nex");
      const execution: NodeExecutionRecord = {
        id: executionId, runId: run.id, workflowNodeId: initialNode.id, inputPacketId: "",
        activationKey: `run:${run.id}:${initialNode.id}`, scopeId: rootScope.id, attempt: 1,
        stateSnapshotId: stateSnapshot.id, status: "ready", createdAt: now
      };
      const packet = createPacket(run.id, executionId, rootScope.id, "nodeInput", initialInput, initialNode.io.inputSchema, {
        source: "run.input",
        startNodeId: initialNode.id
      });
      execution.inputPacketId = packet.id;
      data.runs.unshift(run);
      data.controlScopes.push(rootScope);
      data.stateSnapshots.push(stateSnapshot);
      data.dataPackets.push(packet);
      data.nodeExecutions.push(execution);
      for (const node of version.dslJson.nodes) {
        data.runNodes.push({
          id: createId("rn"), runId: run.id, workflowNodeId: node.id, name: node.name, type: node.type,
          status: node.id === initialNode.id ? "ready" : "pending", attempt: 0
        });
      }
      return {
        run,
        event: appendEvent(data, run.id, initialNode.id, "run.created", {
          rootScopeId: rootScope.id,
          startNodeId: initialNode.id,
          initialExecutionId: execution.id
        })
      };
    });
    this.publishEvents([created.event]);

    void this.startRun(created.run.id);
    return created.run;
  }

  async recoverActiveRuns() {
    const recovered = await this.store.mutate((data) => {
      const events: RunEvent[] = [];
      for (const run of data.runs.filter((item) => recoverableRunStatuses.has(item.status))) {
        cancelPersistedRun(data, run.id, "Application restarted before the workflow completed");
        events.push(appendEvent(data, run.id, undefined, "run.recovered.canceled", {
          reason: "Application restarted before the workflow completed"
        }));
      }
      repairOrphanedRuntimeRecords(data, "Application restarted before the workflow completed");
      return events;
    });
    this.publishEvents(recovered);
  }

  async listRuns() { return (await this.store.load()).runs; }

  async getRunGraph(runId: string): Promise<RunGraphSnapshot> {
    const data = await this.store.load();
    const run = requireRun(data, runId);
    const workflow = requireVersion(data, run.workflowVersionId).dslJson;
    return {
      run, workflow,
      nodes: data.runNodes.filter((item) => item.runId === runId),
      events: data.events.filter((item) => item.runId === runId).sort((a, b) => a.sequence - b.sequence),
      executions: data.nodeExecutions.filter((item) => item.runId === runId),
      tokens: data.flowTokens.filter((item) => item.runId === runId),
      scopes: data.controlScopes.filter((item) => item.runId === runId),
      joinArrivals: data.joinArrivals.filter((item) => item.runId === runId),
      packets: data.dataPackets.filter((item) => item.runId === runId),
      stateSnapshots: data.stateSnapshots.filter((item) => item.runId === runId),
      stateUpdates: data.stateUpdates.filter((item) => item.runId === runId)
    };
  }

  async resolveApproval(runId: string, nodeId: string, decision: "approved" | "rejected") {
    const result = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      const workflow = requireVersion(data, run.workflowVersionId).dslJson;
      const node = requireWorkflowNode(workflow, nodeId);
      const execution = [...data.nodeExecutions].reverse().find((item) => item.runId === runId && item.workflowNodeId === nodeId && item.status === "waiting");
      if (!execution) throw new Error(`Waiting execution not found for node: ${nodeId}`);
      const events = [appendEvent(data, runId, nodeId, "approval.resolved", { decision, executionId: execution.id })];
      if (node.type === "approval") {
        completeInline(data, run, workflow, execution, node, { decision }, [decision]);
        events.push(appendEvent(data, runId, nodeId, "node.completed", {
          executionId: execution.id,
          outputJson: execution.outputJson,
          selectedOutlets: [decision]
        }));
      } else if (decision === "rejected") {
        execution.status = "failed";
        execution.errorJson = { code: "APPROVAL_REJECTED", message: `Approval rejected at ${nodeId}` };
        execution.endedAt = nowIso();
        execution.failureDisposition = "unhandled";
        failRunState(data, run, execution.errorJson);
        projectNode(data, execution, "failed", { errorJson: execution.errorJson });
        events.push(appendEvent(data, runId, nodeId, "node.failed", { executionId: execution.id, error: execution.errorJson }));
        return { events, resume: false };
      } else {
        execution.status = "ready";
        execution.startedAt = undefined;
        projectNode(data, execution, "ready");
      }
      run.status = "running";
      return { events, resume: true };
    });
    this.publishEvents(result.events);
    if (result.resume) this.schedulePump(runId);
  }

  async retryNode(runId: string, nodeId: string) { await this.restartFromNode(runId, nodeId, "node.retry.requested"); }
  async resumeFromNode(runId: string, nodeId: string) { await this.restartFromNode(runId, nodeId, "run.resume_from_node.requested"); }

  async cancelRun(runId: string, reason = "User requested cancel") {
    const requested = await this.store.mutate((data) => {
      const run = data.runs.find((item) => item.id === runId);
      const events: RunEvent[] = [];
      if (run && !terminalRunStatuses.has(run.status)) {
        run.status = "canceling";
        events.push(appendEvent(data, runId, undefined, "run.cancel.requested", { reason }));
      }
      const ids: string[] = [];
      for (const execution of data.nodeExecutions.filter((item) => item.runId === runId && cancellableExecutionStatuses.has(item.status))) {
        execution.status = "canceling";
        ids.push(execution.id);
      }
      for (const token of data.flowTokens.filter((item) => item.runId === runId && ["available", "claimed"].includes(item.status))) token.status = "canceled";
      return { executionIds: ids, events };
    });
    this.publishEvents(requested.events);

    await Promise.allSettled([
      ...requested.executionIds.map((id) => this.nodeExecutors.cancelExecution(id, reason)),
      this.nodeExecutors.cancelRun(runId, reason)
    ]);

    const completed = await this.store.mutate((data) => {
      const run = data.runs.find((item) => item.id === runId);
      const shouldPublish = Boolean(run && !terminalRunStatuses.has(run.status));
      cancelPersistedRun(data, runId, reason);
      return shouldPublish
        ? appendEvent(data, runId, undefined, "run.canceled", { reason })
        : undefined;
    });
    if (completed) this.publishEvents([completed]);
  }

  async shutdown(reason = "Application is quitting") {
    const runIds = (await this.store.load()).runs
      .filter((run) => recoverableRunStatuses.has(run.status))
      .map((run) => run.id);
    await Promise.allSettled(runIds.map((runId) => this.cancelRun(runId, reason)));
  }

  private async startRun(runId: string) {
    try {
      const event = await this.store.mutate((data) => {
        const run = requireRun(data, runId);
        run.status = "running";
        run.startedAt = nowIso();
        return appendEvent(data, runId, undefined, "run.started", {});
      });
      this.publishEvents([event]);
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
          let claimed: NodeExecutionRecord[];
          try { claimed = await this.claimWork(runId); }
          catch (error) { await this.failRun(runId, { code: "INPUT_BINDING_FAILED", message: messageOf(error) }); break; }
          if (!claimed.length) break;
          for (const execution of claimed) void this.execute(execution).finally(() => this.schedulePump(runId));
        }
        await this.reconcileRun(runId);
      }
    } finally {
      this.pumping.delete(runId);
      if (this.pumpRequested.has(runId)) queueMicrotask(() => void this.pump(runId));
    }
  }

  private async claimWork(runId: string) {
    const result = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      if (run.status !== "running") return { executions: [] as NodeExecutionRecord[], events: [] as RunEvent[] };
      const workflow = requireVersion(data, run.workflowVersionId).dslJson;
      const running = data.nodeExecutions.filter((item) => item.runId === runId && item.status === "running").length;
      let capacity = Math.max(0, workflow.settings.maxConcurrency - running);
      const executions: NodeExecutionRecord[] = [];
      const events: RunEvent[] = [];

      for (const execution of data.nodeExecutions.filter((item) => item.runId === runId && item.status === "ready")) {
        if (!capacity) break;
        markStarted(data, execution, events);
        executions.push(structuredClone(execution));
        capacity -= 1;
      }
      for (const token of data.flowTokens.filter((item) => item.runId === runId && item.status === "available" && Date.parse(item.createdAt) <= Date.now())) {
        if (!capacity) break;
        if (!scopeAllowsClaim(data, token)) continue;
        const execution = createExecutionFromToken(data, run, workflow, token);
        markStarted(data, execution, events);
        executions.push(structuredClone(execution));
        capacity -= 1;
      }
      return { executions, events };
    });
    this.publishEvents(result.events);
    return result.executions;
  }

  private async execute(execution: NodeExecutionRecord) {
    const graph = await this.getRunGraph(execution.runId);
    const live = graph.executions.find((item) => item.id === execution.id);
    if (!live || live.status !== "running") return;
    const node = requireWorkflowNode(graph.workflow, execution.workflowNodeId);
    const input = requirePacketValue(graph.packets, execution.inputPacketId);
    try {
      if (node.type === "if") return void await this.executeIf(execution, node, graph, input);
      if (node.type === "parallel") return void await this.executeParallel(execution, node, graph, input);
      if (node.type === "join") return void await this.executeJoin(execution, node, graph);
      if (node.type === "loop") return void await this.executeLoop(execution, node, graph, input);
      if (node.type === "approval") {
        await this.addEvent(execution.runId, node.id, "approval.requested", { executionId: execution.id, message: node.config.message, options: node.config.options });
        return void await this.finish(execution.id, { status: "waiting", output: { status: "blocked", summary: String(node.config.message ?? "Approval required") }, reason: "approval", details: node.config, selectedOutlets: [] });
      }
      const outcome = await this.nodeExecutors.execute({
        runId: execution.runId, executionId: execution.id, attempt: execution.attempt,
        scopeId: execution.scopeId, branchId: execution.branchId, iteration: execution.iteration,
        node, input, snapshot: graph,
        emit: (type, payload) => this.addEvent(execution.runId, node.id, type, { executionId: execution.id, ...objectPayload(payload) }).then(() => undefined)
      });
      await this.finish(execution.id, outcome);
    } catch (error) {
      const message = messageOf(error);
      await this.finish(execution.id, {
        status: "failed",
        output: node.type === "shell"
          ? { exitCode: null, processStatus: "failed", stdout: "", stderr: message }
          : { status: "failure", summary: message, error: { code: "NODE_EXECUTION_ERROR", message, retryable: false } },
        error: { code: "NODE_EXECUTION_ERROR", message }, retryable: false, selectedOutlets: ["failure"]
      });
    }
  }

  private async executeIf(execution: NodeExecutionRecord, node: WorkflowNode, graph: RunGraphSnapshot, input: JsonValue) {
    const context = buildEvaluationContextFromGraph(graph, execution, input);
    const matched = evaluateExpressionCondition(node.config.condition, context);
    await this.finish(execution.id, { status: "succeeded", output: {}, selectedOutlets: [matched ? "true" : "false"] });
  }

  private async executeParallel(execution: NodeExecutionRecord, node: WorkflowNode, graph: RunGraphSnapshot, input: JsonValue) {
    const events = await this.store.mutate((data) => {
      const current = requireExecution(data, execution.id);
      const run = requireRun(data, current.runId);
      const workflow = requireVersion(data, run.workflowVersionId).dslJson;
      const branches = workflow.edges.filter((edge) => edge.from === node.id);
      const joinId = String(node.config.joinId ?? "");
      const now = nowIso();
      const base = requireStateSnapshot(data, current.stateSnapshotId);
      const scope: ControlScopeRecord = {
        id: createId("scope"), runId: run.id, parentScopeId: current.scopeId, kind: "parallel", gatewayNodeId: node.id,
        joinNodeId: joinId, status: "open", branchIds: branches.map((edge) => edge.outlet),
        metadataJson: { maxConcurrency: Number(node.config.maxConcurrency ?? branches.length), failPolicy: String(node.config.failPolicy ?? "waitAll"), parentBranchId: current.branchId, baseSnapshotId: base.id },
        createdAt: now
      };
      data.controlScopes.push(scope);
      const packet = persistOutput(data, current, node, { branches: scope.branchIds, joinId, input });
      current.outputPacketId = packet.id;
      current.outputJson = packet.valueJson;
      current.status = "succeeded";
      current.selectedOutlets = branches.map((edge) => edge.outlet);
      current.endedAt = now;
      consumeInputToken(data, current);
      for (const edge of branches) {
        const branchSnapshot: StateSnapshotRecord = {
          id: createId("state"), runId: run.id, scopeId: scope.id, version: nextStateVersion(data, run.id, scope.id),
          valueJson: structuredClone(base.valueJson), parentSnapshotId: base.id, createdByExecutionId: current.id, createdAt: now
        };
        data.stateSnapshots.push(branchSnapshot);
        data.flowTokens.push(newToken(run, edge, current, scope.id, branchSnapshot.id, edge.outlet, undefined, edge.outlet));
      }
      projectNode(data, current, "succeeded", { outputJson: packet.valueJson });
      return [
        appendEvent(data, run.id, node.id, "parallel.opened", { executionId: current.id, scopeId: scope.id, branches: scope.branchIds, joinId }),
        appendEvent(data, run.id, node.id, "node.completed", { executionId: current.id, outputJson: packet.valueJson, selectedOutlets: current.selectedOutlets })
      ];
    });
    this.publishEvents(events);
  }

  private async executeJoin(execution: NodeExecutionRecord, node: WorkflowNode, graph: RunGraphSnapshot) {
    const result = await this.store.mutate((data) => {
      const current = requireExecution(data, execution.id);
      const run = requireRun(data, current.runId);
      const workflow = requireVersion(data, run.workflowVersionId).dslJson;
      const scope = data.controlScopes.find((item) => item.id === current.scopeId);
      if (!scope || scope.kind !== "parallel" || scope.joinNodeId !== node.id) {
        completeInline(data, run, workflow, current, node, { joined: true, mode: "exclusive" }, ["default"]);
        return { events: [appendEvent(data, run.id, node.id, "node.completed", { executionId: current.id })], cancelIds: [] as string[] };
      }
      const token = requireInputToken(data, current);
      const source = requireExecution(data, token.sourceExecutionId);
      const branchId = current.branchId;
      if (!branchId) throw new Error("Parallel Join arrival has no branch id.");
      if (!data.joinArrivals.some((item) => item.scopeId === scope.id && item.joinNodeId === node.id && item.branchId === branchId)) {
        data.joinArrivals.push({
          id: createId("join"), runId: run.id, scopeId: scope.id, joinNodeId: node.id, branchId,
          tokenId: token.id, sourceExecutionId: source.id, stateSnapshotId: token.stateSnapshotId,
          status: source.status === "failed" ? "failed" : source.status === "canceled" ? "canceled" : "succeeded",
          outputJson: source.outputJson, arrivedAt: nowIso()
        });
      }
      token.status = "consumed";
      token.consumedAt = nowIso();
      const arrivals = data.joinArrivals.filter((item) => item.scopeId === scope.id && item.joinNodeId === node.id);
      const expected = scope.branchIds?.length ?? 0;
      const waitFor = String(node.config.waitFor ?? "all");
      const winner = arrivals.find((item) => item.status === "succeeded");
      const release = waitFor === "any" ? Boolean(winner) || arrivals.length >= expected : arrivals.length >= expected;
      const events = [appendEvent(data, run.id, node.id, "join.arrived", { executionId: current.id, scopeId: scope.id, branchId, arrived: arrivals.length, expected })];
      if (!release) {
        current.status = "waiting";
        current.outputJson = { arrived: arrivals.length, expected };
        current.endedAt = undefined;
        projectNode(data, current, "waiting", { outputJson: current.outputJson });
        return { events, cancelIds: [] as string[] };
      }
      if (waitFor === "any" && !winner) {
        const error = { code: "JOIN_ANY_NO_SUCCESS", message: "All branches completed without a successful result." };
        failInline(data, run, current, node, error);
        events.push(appendEvent(data, run.id, node.id, "join.failed", { executionId: current.id, error }));
        return { events, cancelIds: [] as string[] };
      }
      const failed = arrivals.filter((item) => item.status === "failed");
      if (failed.length && waitFor === "all" && String(scope.metadataJson?.failPolicy ?? "waitAll") !== "continueOnError") {
        const error = { code: "PARALLEL_BRANCH_FAILED", message: `${failed.length} parallel branch(es) failed.`, details: failed };
        failInline(data, run, current, node, error);
        scope.status = "failed";
        scope.endedAt = nowIso();
        events.push(appendEvent(data, run.id, node.id, "join.failed", { executionId: current.id, error }));
        return { events, cancelIds: [] as string[] };
      }
      for (const waiting of data.nodeExecutions.filter((item) => item.runId === run.id && item.workflowNodeId === node.id && item.scopeId === scope.id && item.status === "waiting")) {
        waiting.status = "skipped";
        waiting.endedAt = nowIso();
      }
      const output = mapJoinOutput(node, arrivals);
      const mergedSnapshot = mergeParallelState(data, run, workflow, scope, arrivals, current.id);
      current.outputStateSnapshotId = mergedSnapshot.id;
      completeInline(data, run, workflow, current, node, output, ["default"], scope.parentScopeId, mergedSnapshot.id, scope.metadataJson?.parentBranchId as string | undefined);
      scope.status = "completed";
      scope.endedAt = nowIso();
      const cancelIds: string[] = [];
      if (waitFor === "any") {
        for (const tokenItem of data.flowTokens.filter((item) => item.runId === run.id && item.scopeId === scope.id && ["available", "claimed"].includes(item.status))) tokenItem.status = "canceled";
        for (const active of data.nodeExecutions.filter((item) => item.runId === run.id && item.scopeId === scope.id && activeExecutionStatuses.has(item.status) && item.id !== current.id)) {
          active.status = "canceling";
          cancelIds.push(active.id);
        }
      }
      events.push(appendEvent(data, run.id, node.id, "join.released", { executionId: current.id, scopeId: scope.id, waitFor, winnerBranchId: winner?.branchId, arrivals: arrivals.length }));
      events.push(appendEvent(data, run.id, node.id, "node.completed", { executionId: current.id, outputJson: output, selectedOutlets: ["default"] }));
      return { events, cancelIds };
    });
    this.publishEvents(result.events);
    await Promise.all(result.cancelIds.map((id) => this.nodeExecutors.cancelExecution(id, "Join released")));
  }

  private async executeLoop(execution: NodeExecutionRecord, node: WorkflowNode, graph: RunGraphSnapshot, input: JsonValue) {
    const events = await this.store.mutate((data) => {
      const current = requireExecution(data, execution.id);
      const run = requireRun(data, current.runId);
      const workflow = requireVersion(data, run.workflowVersionId).dslJson;
      let scope = data.controlScopes.find((item) => item.id === current.scopeId && item.kind === "loop" && item.gatewayNodeId === node.id);
      if (!scope) {
        scope = { id: createId("scope"), runId: run.id, parentScopeId: current.scopeId, kind: "loop", gatewayNodeId: node.id, status: "open", iteration: 0, maxIterations: Number(node.config.maxIterations ?? 10), metadataJson: {}, createdAt: nowIso() };
        data.controlScopes.push(scope);
        const parent = requireStateSnapshot(data, current.stateSnapshotId);
        const loopSnapshot: StateSnapshotRecord = { id: createId("state"), runId: run.id, scopeId: scope.id, version: 1, valueJson: structuredClone(parent.valueJson), parentSnapshotId: parent.id, createdByExecutionId: current.id, createdAt: nowIso() };
        data.stateSnapshots.push(loopSnapshot);
        current.outputStateSnapshotId = loopSnapshot.id;
      }
      const activeSnapshotId = current.outputStateSnapshotId ?? current.stateSnapshotId;
      const evaluation = buildEvaluationContext(data, run, workflow, current, input, activeSnapshotId);
      const max = Number(node.config.maxIterations ?? 10);
      const shouldContinue = evaluateExpressionCondition(node.config.condition, evaluation);
      const iteration = scope.iteration ?? 0;
      if (shouldContinue && iteration >= max) {
        const error = { code: "LOOP_LIMIT_EXCEEDED", message: `Loop ${node.id} exceeded ${max} iterations.` };
        failInline(data, run, current, node, error);
        scope.status = "failed";
        scope.endedAt = nowIso();
        return [appendEvent(data, run.id, node.id, "loop.failed", { executionId: current.id, error })];
      }
      if (shouldContinue && iteration < max) {
        scope.iteration = iteration + 1;
        const edge = workflow.edges.find((item) => item.from === node.id && item.outlet === "body");
        if (!edge) throw new Error("LOOP_BODY_OUTLET_MISSING");
        const output = {};
        completeInline(data, run, workflow, current, node, output, [], undefined, activeSnapshotId);
        current.selectedOutlets = ["body"];
        data.flowTokens.push(newToken(run, edge, current, scope.id, activeSnapshotId, "body", scope.iteration));
        return [
          appendEvent(data, run.id, node.id, "loop.iteration.started", { executionId: current.id, scopeId: scope.id, iteration: scope.iteration, maxIterations: max }),
          appendEvent(data, run.id, node.id, "node.completed", { executionId: current.id, outputJson: output, selectedOutlets: ["body"] })
        ];
      }
      const edge = workflow.edges.find((item) => item.from === node.id && item.outlet === "done");
      if (!edge || !scope.parentScopeId) throw new Error("LOOP_DONE_OUTLET_MISSING");
      const loopSnapshot = requireStateSnapshot(data, activeSnapshotId);
      const parentSnapshot: StateSnapshotRecord = {
        id: createId("state"), runId: run.id, scopeId: scope.parentScopeId, version: nextStateVersion(data, run.id, scope.parentScopeId),
        valueJson: structuredClone(loopSnapshot.valueJson), parentSnapshotId: loopSnapshot.id, createdByExecutionId: current.id, createdAt: nowIso()
      };
      data.stateSnapshots.push(parentSnapshot);
      const output = {};
      completeInline(data, run, workflow, current, node, output, [], undefined, parentSnapshot.id);
      current.selectedOutlets = ["done"];
      data.flowTokens.push(newToken(run, edge, current, scope.parentScopeId, parentSnapshot.id, "done", undefined));
      scope.status = "completed";
      scope.endedAt = nowIso();
      return [
        appendEvent(data, run.id, node.id, "loop.completed", { executionId: current.id, scopeId: scope.id, iterations: iteration }),
        appendEvent(data, run.id, node.id, "node.completed", { executionId: current.id, outputJson: output, selectedOutlets: ["done"] })
      ];
    });
    this.publishEvents(events);
  }

  private async finish(executionId: string, outcome: NodeExecutionOutcome) {
    const events = await this.store.mutate((data) => {
      const execution = requireExecution(data, executionId);
      const run = requireRun(data, execution.runId);
      if (execution.status === "canceling" || run.status === "canceling" || run.status === "canceled") {
        execution.status = "canceled";
        execution.endedAt = nowIso();
        projectNode(data, execution, "canceled");
        return [appendEvent(data, run.id, execution.workflowNodeId, "node.canceled", { executionId })];
      }
      const workflow = requireVersion(data, run.workflowVersionId).dslJson;
      const node = requireWorkflowNode(workflow, execution.workflowNodeId);
      const input = requirePacket(data, execution.inputPacketId).valueJson;
      const output = toJson(outcome.output ?? {});
      const resultMode = String((node.config.result as Record<string, unknown> | undefined)?.mode ?? "structuredRequired");
      const unstructuredOptionalResult = node.type === "agent" && resultMode === "structuredOptional" && outcome.agentReport?.structured === false;
      const packetSchema = outcome.output === undefined || unstructuredOptionalResult ? {} : node.io.outputSchema;
      const packet = persistOutput(data, execution, node, output, packetSchema);
      execution.outputPacketId = packet.id;
      execution.outputJson = packet.valueJson;
      consumeInputToken(data, execution);
      const transitionEvents: RunEvent[] = [];
      const agentPatch = outcome.agentReport ? {
        agentReportedOutcome: reportedOutcome(outcome.agentReport.status),
        processStatus: outcome.agentReport.processStatus
      } : {};

      if (outcome.status === "waiting") {
        execution.status = "waiting";
        execution.selectedOutlets = [];
        projectNode(data, execution, "waiting", { outputJson: packet.valueJson, ...agentPatch });
        run.status = "waiting";
        transitionEvents.push(appendEvent(data, run.id, node.id, "node.waiting", { executionId, reason: outcome.reason, details: outcome.details, outputJson: packet.valueJson }));
        return transitionEvents;
      }
      if (outcome.status === "canceled") {
        execution.status = "canceled";
        execution.selectedOutlets = [];
        execution.errorJson = outcome.error;
        execution.endedAt = nowIso();
        projectNode(data, execution, "canceled", { outputJson: packet.valueJson, errorJson: outcome.error, ...agentPatch });
        transitionEvents.push(appendEvent(data, run.id, node.id, "node.canceled", { executionId }));
        return transitionEvents;
      }
      if (outcome.status === "failed") {
        execution.status = "failed";
        execution.errorJson = outcome.error;
        execution.selectedOutlets = ["failure"];
        execution.endedAt = nowIso();
        if (shouldRetry(node, execution, outcome)) {
          createRetryExecution(data, execution, node);
          projectNode(data, execution, "ready", { outputJson: packet.valueJson, errorJson: outcome.error, ...agentPatch });
          transitionEvents.push(appendEvent(data, run.id, node.id, "node.retry.scheduled", { executionId, attempt: execution.attempt + 1, error: outcome.error }));
          return transitionEvents;
        }
        const nextSnapshotId = applyStateWrites(data, run, workflow, node, execution, input, packet.valueJson, "failure");
        execution.outputStateSnapshotId = nextSnapshotId;
        const routed = routeEdges(data, run, workflow, execution, ["failure"], execution.scopeId, nextSnapshotId);
        if (routed > 0) execution.failureDisposition = "routed";
        else if (routeParallelFailure(data, run, workflow, execution, nextSnapshotId)) execution.failureDisposition = "routed";
        else {
          execution.failureDisposition = "unhandled";
          failRunState(data, run, outcome.error);
        }
        projectNode(data, execution, "failed", { outputJson: packet.valueJson, errorJson: outcome.error, ...agentPatch });
        transitionEvents.push(appendEvent(data, run.id, node.id, "node.failed", { executionId, error: outcome.error, outputJson: packet.valueJson, failureDisposition: execution.failureDisposition }));
        return transitionEvents;
      }

      const nextSnapshotId = applyStateWrites(data, run, workflow, node, execution, input, packet.valueJson, "success");
      execution.outputStateSnapshotId = nextSnapshotId;
      execution.status = "succeeded";
      execution.selectedOutlets = outcome.selectedOutlets;
      execution.endedAt = nowIso();
      routeEdges(data, run, workflow, execution, outcome.selectedOutlets, execution.scopeId, nextSnapshotId);
      projectNode(data, execution, "succeeded", { outputJson: packet.valueJson, errorJson: undefined, ...agentPatch });
      transitionEvents.push(appendEvent(data, run.id, node.id, "node.completed", { executionId, outputJson: packet.valueJson, selectedOutlets: outcome.selectedOutlets }));
      return transitionEvents;
    });
    this.publishEvents(events);
    const runId = await this.executionRunId(executionId);
    const run = (await this.store.load()).runs.find((item) => item.id === runId);
    if (run?.status === "failed") await this.nodeExecutors.cancelRun(runId, "run failed");
    this.schedulePump(runId);
  }

  private async reconcileRun(runId: string) {
    const result = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      if (terminalRunStatuses.has(run.status) || run.status === "canceling") return { events: [] as RunEvent[] };
      const available = data.flowTokens.some((item) => item.runId === runId && item.status === "available" && Date.parse(item.createdAt) <= Date.now());
      const future = data.flowTokens.filter((item) => item.runId === runId && item.status === "available" && Date.parse(item.createdAt) > Date.now());
      const active = data.nodeExecutions.some((item) => item.runId === runId && activeExecutionStatuses.has(item.status));
      const waiting = data.nodeExecutions.filter((item) => item.runId === runId && item.status === "waiting");
      if (available || active || future.length) {
        if (run.status === "waiting") run.status = "running";
        return { events: [] as RunEvent[], nextWakeAt: future.length ? Math.min(...future.map((item) => Date.parse(item.createdAt))) : undefined };
      }
      if (waiting.length) {
        run.status = "waiting";
        return { events: [] as RunEvent[] };
      }
      const unhandled = data.nodeExecutions.find((item) => item.runId === runId && item.status === "failed" && item.failureDisposition === "unhandled");
      if (unhandled) {
        failRunState(data, run, unhandled.errorJson);
        return { events: [appendEvent(data, runId, unhandled.workflowNodeId, "run.failed", { executionId: unhandled.id, error: unhandled.errorJson })] };
      }
      run.status = "succeeded";
      run.endedAt = nowIso();
      const terminal = data.nodeExecutions.filter((item) => item.runId === runId && item.status === "succeeded" && !data.flowTokens.some((token) => token.sourceExecutionId === item.id));
      run.terminalExecutionIds = terminal.map((item) => item.id);
      run.resultJson = terminal.map((item) => item.outputJson);
      for (const scope of data.controlScopes.filter((item) => item.runId === runId && item.status === "open")) { scope.status = "completed"; scope.endedAt = nowIso(); }
      for (const node of data.runNodes.filter((item) => item.runId === runId && ["pending", "ready"].includes(item.status))) { node.status = "skipped"; node.endedAt = nowIso(); }
      return { events: [appendEvent(data, runId, undefined, "run.completed", { terminalExecutionIds: run.terminalExecutionIds, result: run.resultJson })] };
    });
    this.publishEvents(result.events);
    if (result.nextWakeAt) setTimeout(() => this.schedulePump(runId), Math.max(1, result.nextWakeAt - Date.now())).unref();
  }

  private async restartFromNode(runId: string, nodeId: string, eventType: string) {
    const event = await this.store.mutate((data) => {
      const run = requireRun(data, runId);
      const latest = [...data.nodeExecutions].reverse().find((item) => item.runId === runId && item.workflowNodeId === nodeId);
      if (!latest) throw new Error(`No previous execution found for node: ${nodeId}`);
      const workflow = requireVersion(data, run.workflowVersionId).dslJson;
      createRetryExecution(data, latest, requireWorkflowNode(workflow, nodeId), true);
      run.status = "running";
      run.endedAt = undefined;
      run.errorJson = undefined;
      return appendEvent(data, runId, nodeId, eventType, { attempt: latest.attempt + 1 });
    });
    this.publishEvents([event]);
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

  private async executionRunId(executionId: string) { return requireExecution(await this.store.load(), executionId).runId; }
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

function createExecutionFromToken(data: HarnessStoreShape, run: RunRecord, workflow: WorkflowDsl, token: FlowTokenRecord) {
  const node = requireWorkflowNode(workflow, token.targetNodeId);
  const id = createId("nex");
  const shell: NodeExecutionRecord = {
    id, runId: run.id, workflowNodeId: node.id, inputTokenId: token.id, inputPacketId: "",
    activationKey: `${token.edgeId}:${token.sourceExecutionId}:${token.scopeId}:${token.loopIteration ?? "_"}`,
    scopeId: token.scopeId, branchId: token.branchId, iteration: token.loopIteration, attempt: 1,
    stateSnapshotId: token.stateSnapshotId, status: "ready", createdAt: nowIso()
  };
  const context = buildEvaluationContext(data, run, workflow, shell, undefined, token.stateSnapshotId);
  const input = validateJsonValue(node.io.inputSchema, resolveBindings(node.io.bindings, context), "NODE_INPUT_INVALID");
  const packet = createPacket(run.id, id, token.scopeId, "nodeInput", input, node.io.inputSchema, { tokenId: token.id, sourceExecutionId: token.sourceExecutionId });
  shell.inputPacketId = packet.id;
  token.status = "claimed";
  token.claimedByExecutionId = id;
  token.claimedAt = nowIso();
  data.dataPackets.push(packet);
  data.nodeExecutions.push(shell);
  return shell;
}

function resolveInitialNodeInput(node: WorkflowNode, payload: JsonValue, runtimeRoot: string) {
  let resolved = structuredClone(payload);
  for (const binding of node.io.bindings) {
    if (binding.value.kind !== "literal") continue;
    if (jsonPointerHasValue(resolved, binding.target)) continue;
    resolved = setJsonPointer(resolved, binding.target, binding.value.value);
  }
  const cwd = resolved && typeof resolved === "object" && !Array.isArray(resolved) ? resolved.cwd : undefined;
  if (node.type === "agent" && (typeof cwd !== "string" || !cwd.trim())) {
    resolved = setJsonPointer(resolved, "/cwd", runtimeRoot);
  }
  return validateJsonValue(node.io.inputSchema, resolved, "INITIAL_NODE_INPUT_INVALID");
}

function jsonPointerHasValue(value: JsonValue, pointer: string) {
  if (pointer === "") return value !== null && (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 0);
  if (!pointer.startsWith("/")) return false;
  let current: unknown = value;
  for (const segment of jsonPointerSegments(pointer)) {
    if (!current || typeof current !== "object" || Array.isArray(current) || !(segment in current)) return false;
    current = (current as Record<string, unknown>)[segment];
  }
  return current !== undefined;
}

function setJsonPointer(root: JsonValue, pointer: string, value: JsonValue): JsonValue {
  if (pointer === "") return structuredClone(value);
  const result = root && typeof root === "object" && !Array.isArray(root) ? structuredClone(root) : {};
  const segments = jsonPointerSegments(pointer);
  let current = result as Record<string, JsonValue>;
  for (const segment of segments.slice(0, -1)) {
    const next = current[segment];
    if (!next || typeof next !== "object" || Array.isArray(next)) current[segment] = {};
    current = current[segment] as Record<string, JsonValue>;
  }
  current[segments.at(-1)!] = structuredClone(value);
  return result;
}

function jsonPointerSegments(pointer: string) {
  if (!pointer.startsWith("/")) throw new Error(`INVALID_JSON_POINTER: ${pointer}`);
  return pointer.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function markStarted(data: HarnessStoreShape, execution: NodeExecutionRecord, events: RunEvent[]) {
  execution.status = "running";
  execution.startedAt = nowIso();
  projectNode(data, execution, "running");
  events.push(appendEvent(data, execution.runId, execution.workflowNodeId, "node.started", executionContext(execution)));
}

function completeInline(
  data: HarnessStoreShape,
  run: RunRecord,
  workflow: WorkflowDsl,
  execution: NodeExecutionRecord,
  node: WorkflowNode,
  output: unknown,
  outlets: string[],
  scopeId = execution.scopeId,
  snapshotId = execution.outputStateSnapshotId ?? execution.stateSnapshotId,
  branchId = execution.branchId
) {
  const packet = persistOutput(data, execution, node, output);
  execution.outputPacketId = packet.id;
  execution.outputJson = packet.valueJson;
  execution.outputStateSnapshotId = snapshotId;
  execution.status = "succeeded";
  execution.selectedOutlets = outlets;
  execution.endedAt = nowIso();
  consumeInputToken(data, execution);
  routeEdges(data, run, workflow, execution, outlets, scopeId, snapshotId, branchId);
  projectNode(data, execution, "succeeded", { outputJson: packet.valueJson });
}

function failInline(data: HarnessStoreShape, run: RunRecord, execution: NodeExecutionRecord, node: WorkflowNode, error: { code: string; message: string; details?: unknown }) {
  const output = { status: "failure", summary: error.message, error: { code: error.code, message: error.message, retryable: false } };
  const packet = persistOutput(data, execution, node, output);
  execution.outputPacketId = packet.id;
  execution.outputJson = packet.valueJson;
  execution.status = "failed";
  execution.errorJson = error;
  execution.failureDisposition = "unhandled";
  execution.endedAt = nowIso();
  consumeInputToken(data, execution);
  projectNode(data, execution, "failed", { outputJson: packet.valueJson, errorJson: error });
  failRunState(data, run, error);
}

function persistOutput(data: HarnessStoreShape, execution: NodeExecutionRecord, node: WorkflowNode, output: unknown, outputSchema = node.io.outputSchema) {
  const value = validateJsonValue(outputSchema, toJson(output), "NODE_OUTPUT_INVALID");
  const existing = data.dataPackets.find((item) => item.executionId === execution.id && item.port === "nodeOutput");
  const packet = createPacket(execution.runId, execution.id, execution.scopeId, "nodeOutput", value, outputSchema, {
    attempt: execution.attempt,
    ...(existing ? { supersedesPacketId: existing.id } : {})
  });
  data.dataPackets.push(packet);
  return packet;
}

function applyStateWrites(
  data: HarnessStoreShape,
  run: RunRecord,
  workflow: WorkflowDsl,
  node: WorkflowNode,
  execution: NodeExecutionRecord,
  input: JsonValue,
  output: JsonValue,
  route: "success" | "failure"
) {
  let snapshot = requireStateSnapshot(data, execution.stateSnapshotId);
  for (const write of node.io.stateWrites ?? []) {
    if (!(write.applyOn ?? ["success"]).includes(route)) continue;
    const channel = workflow.state?.channels[write.channel];
    if (!channel) throw new Error(`STATE_CHANNEL_NOT_FOUND: ${write.channel}`);
    const context = buildEvaluationContext(data, run, workflow, execution, input, snapshot.id, output);
    if (write.when && !evaluateCondition(write.when.source, context)) continue;
    const patch = evaluateBinding(write.value, context);
    if (patch === undefined) continue;
    const nextValue = reduceState(channel, snapshot.valueJson[write.channel], patch);
    validateJsonValue(channel.schema, nextValue, "STATE_CHANNEL_INVALID");
    const next: StateSnapshotRecord = {
      id: createId("state"), runId: run.id, scopeId: execution.scopeId, version: nextStateVersion(data, run.id, execution.scopeId),
      valueJson: { ...structuredClone(snapshot.valueJson), [write.channel]: nextValue }, parentSnapshotId: snapshot.id,
      createdByExecutionId: execution.id, createdAt: nowIso()
    };
    data.stateSnapshots.push(next);
    data.stateUpdates.push({
      id: createId("state_update"), runId: run.id, scopeId: execution.scopeId, executionId: execution.id, channel: write.channel,
      valueJson: patch, previousSnapshotId: snapshot.id, nextSnapshotId: next.id, createdAt: nowIso()
    });
    snapshot = next;
  }
  return snapshot.id;
}

function reduceState(contract: StateChannelContract, previous: JsonValue | undefined, patch: JsonValue): JsonValue {
  const reducer = contract.reducer;
  if (reducer.kind === "replace") return structuredClone(patch);
  if (reducer.kind === "append") {
    const before = Array.isArray(previous) ? previous : [];
    return reducer.input === "items" ? [...before, ...asArray(patch)] : [...before, patch];
  }
  if (reducer.kind === "sum") return Number(previous ?? 0) + Number(patch);
  if (reducer.kind === "min") return Math.min(Number(previous ?? patch), Number(patch));
  if (reducer.kind === "max") return Math.max(Number(previous ?? patch), Number(patch));
  if (reducer.kind === "mergeObject") return mergeObjects(asObject(previous), asObject(patch), reducer.collision);
  if (reducer.kind !== "setByKey") throw new Error(`STATE_REDUCER_UNSUPPORTED: ${reducer.kind}`);
  const before = Array.isArray(previous) ? previous : [];
  const incoming = Array.isArray(patch) ? patch : [patch];
  const byKey = new Map<string, JsonValue>();
  for (const item of before) byKey.set(String(asObject(item)[reducer.key]), item);
  for (const item of incoming) {
    const key = String(asObject(item)[reducer.key]);
    if (byKey.has(key) && reducer.collision === "reject") throw new Error(`STATE_REDUCER_COLLISION: ${key}`);
    if (!byKey.has(key) || reducer.collision === "last") byKey.set(key, item);
  }
  return [...byKey.values()];
}

function mergeObjects(previous: Record<string, JsonValue>, patch: Record<string, JsonValue>, collision: "reject" | "first" | "last") {
  const result = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    if (key in result && JSON.stringify(result[key]) !== JSON.stringify(value)) {
      if (collision === "reject") throw new Error(`STATE_REDUCER_COLLISION: ${key}`);
      if (collision === "first") continue;
    }
    result[key] = value;
  }
  return result;
}

function routeEdges(
  data: HarnessStoreShape,
  run: RunRecord,
  workflow: WorkflowDsl,
  execution: NodeExecutionRecord,
  outlets: string[],
  scopeId: string,
  snapshotId: string,
  branchId = execution.branchId
) {
  let count = 0;
  for (const edge of workflow.edges.filter((item) => item.from === execution.workflowNodeId && outlets.includes(item.outlet))) {
    data.flowTokens.push(newToken(run, edge, execution, scopeId, snapshotId, edge.outlet, execution.iteration, branchId));
    count += 1;
  }
  return count;
}

function routeParallelFailure(data: HarnessStoreShape, run: RunRecord, workflow: WorkflowDsl, execution: NodeExecutionRecord, snapshotId: string) {
  const scope = data.controlScopes.find((item) => item.id === execution.scopeId && item.kind === "parallel");
  if (!scope?.joinNodeId || execution.workflowNodeId === scope.joinNodeId || String(scope.metadataJson?.failPolicy ?? "failFast") === "failFast") return false;
  const synthetic = { id: `parallel-failure:${execution.id}`, from: execution.workflowNodeId, to: scope.joinNodeId, outlet: "failure" };
  data.flowTokens.push(newToken(run, synthetic, execution, scope.id, snapshotId, "failure", execution.iteration));
  void workflow;
  return true;
}

function newToken(
  run: RunRecord,
  edge: { id: string; to: string; outlet: string },
  source: NodeExecutionRecord,
  scopeId: string,
  stateSnapshotId: string,
  sourceOutlet: string,
  loopIteration?: number,
  branchId = source.branchId
): FlowTokenRecord {
  return {
    id: createId("tok"), runId: run.id, workflowVersionId: run.workflowVersionId, edgeId: edge.id,
    sourceExecutionId: source.id, sourceOutlet, targetNodeId: edge.to, scopeId, branchId,
    loopIteration, stateSnapshotId, status: "available", attempt: 1, createdAt: nowIso()
  };
}

function buildEvaluationContextFromGraph(graph: RunGraphSnapshot, execution: NodeExecutionRecord, input?: JsonValue, output?: JsonValue): EvaluationContext {
  const data = {
    runs: [graph.run], versions: [{ id: graph.run.workflowVersionId, dslJson: graph.workflow }],
    nodeExecutions: graph.executions, dataPackets: graph.packets, stateSnapshots: graph.stateSnapshots,
    controlScopes: graph.scopes, flowTokens: graph.tokens
  } as unknown as HarnessStoreShape;
  return buildEvaluationContext(data, graph.run, graph.workflow, execution, input, execution.stateSnapshotId, output);
}

function buildEvaluationContext(
  data: HarnessStoreShape,
  run: RunRecord,
  workflow: WorkflowDsl,
  execution: NodeExecutionRecord,
  input?: JsonValue,
  snapshotId = execution.stateSnapshotId,
  output?: JsonValue
): EvaluationContext {
  const token = execution.inputTokenId ? data.flowTokens.find((item) => item.id === execution.inputTokenId) : undefined;
  const sourceExecution = token ? data.nodeExecutions.find((item) => item.id === token.sourceExecutionId) : undefined;
  const sourceOutput = sourceExecution?.outputPacketId ? requirePacket(data, sourceExecution.outputPacketId).valueJson : undefined;
  const steps: Record<string, { executionId: string; status: string; output: JsonValue }> = {};
  for (const item of data.nodeExecutions.filter((candidate) => candidate.runId === run.id && candidate.outputPacketId && ["succeeded", "failed"].includes(candidate.status))) {
    const existing = steps[item.workflowNodeId];
    if (!existing || item.createdAt > data.nodeExecutions.find((candidate) => candidate.id === existing.executionId)!.createdAt) {
      steps[item.workflowNodeId] = { executionId: item.id, status: item.status, output: requirePacket(data, item.outputPacketId!).valueJson };
    }
  }
  const snapshot = requireStateSnapshot(data, snapshotId);
  const scope = data.controlScopes.find((item) => item.id === execution.scopeId);
  return {
    source: sourceExecution && sourceOutput !== undefined ? { executionId: sourceExecution.id, nodeId: sourceExecution.workflowNodeId, output: sourceOutput } : undefined,
    steps,
    state: { run: snapshot.valueJson, scope: snapshot.valueJson },
    input,
    output,
    branch: execution.branchId ? { id: execution.branchId } : undefined,
    loop: execution.iteration !== undefined ? { iteration: execution.iteration, item: scope?.metadataJson?.currentItem as JsonValue | undefined } : undefined,
    runtime: { runId: run.id, nodeId: execution.workflowNodeId, executionId: execution.id, attempt: execution.attempt, workspaceRoot: run.workspaceRoot }
  };
}

function mergeParallelState(data: HarnessStoreShape, run: RunRecord, workflow: WorkflowDsl, scope: ControlScopeRecord, arrivals: JoinArrivalRecord[], executionId: string) {
  const parentScopeId = scope.parentScopeId;
  if (!parentScopeId) throw new Error("Parallel scope has no parent scope.");
  const baseSnapshotId = String(scope.metadataJson?.baseSnapshotId ?? "");
  const base = baseSnapshotId ? requireStateSnapshot(data, baseSnapshotId) : requireStateSnapshot(data, arrivals[0].stateSnapshotId);
  let values = structuredClone(base.valueJson);
  const branchOrder = scope.branchIds ?? [];
  for (const [channelName, contract] of Object.entries(workflow.state?.channels ?? {})) {
    const branchUpdates = branchOrder.map((branchId) => ({
      branchId,
      updates: data.stateUpdates.filter((update) => {
        if (update.runId !== run.id || update.scopeId !== scope.id || update.channel !== channelName) return false;
        return data.nodeExecutions.find((item) => item.id === update.executionId)?.branchId === branchId;
      })
    })).filter((item) => item.updates.length > 0);
    if (contract.reducer.kind === "replace" && branchUpdates.length > 1) {
      const finalValues = new Set(branchUpdates.map((item) => JSON.stringify(item.updates.at(-1)!.valueJson)));
      if (finalValues.size > 1) throw new Error(`STATE_CONCURRENT_REPLACE: ${channelName}`);
    }
    for (const branch of branchUpdates) {
      for (const update of branch.updates) values[channelName] = reduceState(contract, values[channelName], update.valueJson);
    }
  }
  const snapshot: StateSnapshotRecord = {
    id: createId("state"), runId: run.id, scopeId: parentScopeId, version: nextStateVersion(data, run.id, parentScopeId),
    valueJson: values, parentSnapshotId: base.id, createdByExecutionId: executionId, createdAt: nowIso()
  };
  data.stateSnapshots.push(snapshot);
  return snapshot;
}

function mapJoinOutput(node: WorkflowNode, arrivals: JoinArrivalRecord[]): JsonValue {
  const mapping = (node.config.mapping as { mode?: string; expression?: { source?: string } } | undefined) ?? {};
  const ordered = [...arrivals].sort((a, b) => a.branchId.localeCompare(b.branchId));
  if (mapping.mode === "array") return ordered.map((item) => item.outputJson as JsonValue);
  if (mapping.mode === "select") return ordered.find((item) => item.status === "succeeded")?.outputJson as JsonValue ?? null;
  if (mapping.mode === "expression" && mapping.expression?.source) {
    const context = { arrivals: ordered.map((item) => ({ branchId: item.branchId, status: item.status, output: item.outputJson })) };
    return evaluateExpression(mapping.expression.source, context as unknown as EvaluationContext);
  }
  return Object.fromEntries(ordered.map((item) => [item.branchId, item.outputJson as JsonValue]));
}

function evaluateExpressionCondition(config: unknown, context: EvaluationContext) {
  const condition = (config as { expression?: { source?: string } } | undefined) ?? {};
  return evaluateCondition(condition.expression?.source ?? "false", context);
}

function createInitialStateSnapshot(runId: string, scopeId: string, workflow: WorkflowDsl, createdAt: string): StateSnapshotRecord {
  const valueJson: Record<string, JsonValue> = {};
  for (const [name, channel] of Object.entries(workflow.state?.channels ?? {})) {
    if (channel.initial !== undefined) valueJson[name] = validateJsonValue(channel.schema, channel.initial, "STATE_INITIAL_INVALID");
  }
  return { id: createId("state"), runId, scopeId, version: 1, valueJson, createdAt };
}

function createPacket(runId: string, executionId: string, scopeId: string, port: DataPacketRecord["port"], value: JsonValue, schema: Record<string, unknown>, metadata: Record<string, JsonValue>): DataPacketRecord {
  return { id: createId("packet"), runId, executionId, scopeId, port, valueJson: structuredClone(value), schemaHash: schemaHash(schema), metadataJson: metadata, createdAt: nowIso() };
}

function createRetryExecution(data: HarnessStoreShape, previous: NodeExecutionRecord, node: WorkflowNode, manual = false) {
  const input = requirePacket(data, previous.inputPacketId);
  const id = createId("nex");
  const packet = createPacket(previous.runId, id, previous.scopeId, "nodeInput", input.valueJson, node.io.inputSchema, { retryOfExecutionId: previous.id });
  const execution: NodeExecutionRecord = {
    id, runId: previous.runId, workflowNodeId: previous.workflowNodeId, inputPacketId: packet.id,
    activationKey: `${previous.activationKey}:retry:${previous.attempt + 1}:${manual ? "manual" : "auto"}`,
    scopeId: previous.scopeId, branchId: previous.branchId, iteration: previous.iteration, attempt: previous.attempt + 1,
    stateSnapshotId: previous.stateSnapshotId, status: "ready", createdAt: nowIso()
  };
  data.dataPackets.push(packet);
  data.nodeExecutions.push(execution);
  projectNode(data, execution, "ready", { errorJson: previous.errorJson });
  return execution;
}

function shouldRetry(node: WorkflowNode, execution: NodeExecutionRecord, outcome: Extract<NodeExecutionOutcome, { status: "failed" }>) {
  if (!node.retry || !outcome.retryable || execution.attempt >= node.retry.maxAttempts) return false;
  if (node.retry.retryOnErrorCodes?.length && !node.retry.retryOnErrorCodes.includes(outcome.error.code)) return false;
  const exitCode = (outcome.error.details as { exitCode?: number } | undefined)?.exitCode;
  if (node.retry.retryOnExitCodes?.length && (exitCode === undefined || !node.retry.retryOnExitCodes.includes(exitCode))) return false;
  return true;
}

function consumeInputToken(data: HarnessStoreShape, execution: NodeExecutionRecord) {
  if (!execution.inputTokenId) return;
  const token = data.flowTokens.find((item) => item.id === execution.inputTokenId);
  if (token) { token.status = "consumed"; token.consumedAt = nowIso(); }
}

function scopeAllowsClaim(data: HarnessStoreShape, token: FlowTokenRecord) {
  const scope = data.controlScopes.find((item) => item.id === token.scopeId);
  if (!scope || scope.status !== "open") return false;
  if (scope.kind !== "parallel") return true;
  const max = Number(scope.metadataJson?.maxConcurrency ?? scope.branchIds?.length ?? 1);
  return data.nodeExecutions.filter((item) => item.runId === token.runId && item.scopeId === scope.id && item.status === "running").length < max;
}

function projectNode(data: HarnessStoreShape, execution: NodeExecutionRecord, status: RunNodeRecord["status"], patch: Partial<RunNodeRecord> = {}) {
  const node = data.runNodes.find((item) => item.runId === execution.runId && item.workflowNodeId === execution.workflowNodeId);
  if (!node) return;
  const envelope = (patch.outputJson ?? execution.outputJson ?? {}) as Record<string, unknown>;
  const runtime = (envelope.runtime as Record<string, unknown> | undefined) ?? {};
  Object.assign(node, patch, {
    status, attempt: execution.attempt, latestExecutionId: execution.id,
    startedAt: execution.startedAt ?? node.startedAt, endedAt: execution.endedAt,
    processStatus: patch.processStatus ?? runtime.processStatus ?? (typeof envelope.processStatus === "string" ? envelope.processStatus : undefined) ?? node.processStatus,
    agentReportedOutcome: patch.agentReportedOutcome ?? node.agentReportedOutcome
  });
  node.qualityStatus = node.status === "failed" ? "failed" : node.agentReportedOutcome === "partial" || node.agentReportedOutcome === "blocked" ? "needs_review" : "unknown";
}

function reportedOutcome(status: "pass" | "failure" | "partial" | "blocked" | "unknown"): RunNodeRecord["agentReportedOutcome"] {
  if (status === "pass") return "success";
  if (status === "failure") return "failed";
  return status;
}

function failRunState(data: HarnessStoreShape, run: RunRecord, error: unknown) {
  run.status = "failed";
  run.errorJson = error;
  run.endedAt = nowIso();
  for (const token of data.flowTokens.filter((item) => item.runId === run.id && ["available", "claimed"].includes(item.status))) token.status = "canceled";
  for (const scope of data.controlScopes.filter((item) => item.runId === run.id && item.status === "open")) { scope.status = "failed"; scope.endedAt = nowIso(); }
  for (const node of data.runNodes.filter((item) => item.runId === run.id && ["pending", "ready"].includes(item.status))) {
    node.status = "skipped";
    node.endedAt = nowIso();
  }
}

function cancelPersistedRun(data: HarnessStoreShape, runId: string, reason: string) {
  const now = nowIso();
  const run = data.runs.find((item) => item.id === runId);
  if (run && !terminalRunStatuses.has(run.status)) {
    run.status = "canceled";
    run.endedAt = now;
  }
  for (const execution of data.nodeExecutions.filter((item) => item.runId === runId && !["succeeded", "failed", "skipped", "canceled"].includes(item.status))) {
    execution.status = "canceled";
    execution.errorJson = { code: "RUN_CANCELED", message: reason };
    execution.endedAt = now;
    projectNode(data, execution, "canceled", { errorJson: execution.errorJson });
  }
  for (const node of data.runNodes.filter((item) => item.runId === runId && !["succeeded", "failed", "skipped", "canceled"].includes(item.status))) {
    node.status = "canceled";
    node.endedAt = now;
  }
  for (const token of data.flowTokens.filter((item) => item.runId === runId && ["available", "claimed"].includes(item.status))) token.status = "canceled";
  for (const scope of data.controlScopes.filter((item) => item.runId === runId && ["open", "closing"].includes(item.status))) {
    scope.status = "canceled";
    scope.endedAt = now;
  }
  for (const session of data.agentSessions.filter((item) => item.runId === runId && ["created", "running"].includes(item.status))) {
    session.status = "canceled";
    session.endedAt = now;
    session.metadataJson = { ...(session.metadataJson ?? {}), reason };
  }
  for (const request of data.agentServerRequests.filter((item) => item.runId === runId && item.status === "pending")) {
    request.status = "canceled";
    request.errorJson = { code: "RUN_CANCELED", message: reason };
    request.resolvedAt = now;
  }
  for (const binding of data.agentRuntimeBindings.filter((item) => item.runId === runId && item.status !== "closed")) {
    binding.status = "closed";
    binding.closedAt = now;
  }
}

function repairOrphanedRuntimeRecords(data: HarnessStoreShape, reason: string) {
  const runIds = new Set(data.runs.map((run) => run.id));
  const orphanRunIds = new Set<string>();
  for (const execution of data.nodeExecutions) if (!runIds.has(execution.runId)) orphanRunIds.add(execution.runId);
  for (const session of data.agentSessions) if (!runIds.has(session.runId)) orphanRunIds.add(session.runId);
  for (const binding of data.agentRuntimeBindings) if (!runIds.has(binding.runId)) orphanRunIds.add(binding.runId);
  for (const runId of orphanRunIds) cancelPersistedRun(data, runId, reason);
}

function appendEvent(data: HarnessStoreShape, runId: string, nodeId: string | undefined, type: string, payload: unknown): RunEvent {
  const sequence = Math.max(0, ...data.events.filter((item) => item.runId === runId).map((item) => item.sequence)) + 1;
  const event = { id: createId("evt"), runId, nodeId, type, payload, sequence, createdAt: nowIso() };
  data.events.push(event);
  return event;
}

function requireRun(data: HarnessStoreShape, id: string) { const value = data.runs.find((item) => item.id === id); if (!value) throw new Error(`Run not found: ${id}`); return value; }
function requireVersion(data: HarnessStoreShape, id: string) { const value = data.versions.find((item) => item.id === id); if (!value) throw new Error(`Workflow version not found: ${id}`); return value; }
function requireExecution(data: HarnessStoreShape, id: string) { const value = data.nodeExecutions.find((item) => item.id === id); if (!value) throw new Error(`Execution not found: ${id}`); return value; }
function requireWorkflowNode(workflow: WorkflowDsl, id: string) { const value = workflow.nodes.find((item) => item.id === id); if (!value) throw new Error(`Workflow node not found: ${id}`); return value; }
function requirePacket(data: Pick<HarnessStoreShape, "dataPackets">, id: string) { const value = data.dataPackets.find((item) => item.id === id); if (!value) throw new Error(`Data packet not found: ${id}`); return value; }
function requirePacketValue(packets: DataPacketRecord[], id: string) { const value = packets.find((item) => item.id === id); if (!value) throw new Error(`Data packet not found: ${id}`); return value.valueJson; }
function requireStateSnapshot(data: Pick<HarnessStoreShape, "stateSnapshots">, id: string) { const value = data.stateSnapshots.find((item) => item.id === id); if (!value) throw new Error(`State snapshot not found: ${id}`); return value; }
function requireInputToken(data: HarnessStoreShape, execution: NodeExecutionRecord) { if (!execution.inputTokenId) throw new Error("Execution has no input token."); const value = data.flowTokens.find((item) => item.id === execution.inputTokenId); if (!value) throw new Error(`Token not found: ${execution.inputTokenId}`); return value; }
function nextStateVersion(data: HarnessStoreShape, runId: string, scopeId: string) { return Math.max(0, ...data.stateSnapshots.filter((item) => item.runId === runId && item.scopeId === scopeId).map((item) => item.version)) + 1; }
function executionContext(execution: NodeExecutionRecord) { return { executionId: execution.id, attempt: execution.attempt, scopeId: execution.scopeId, branchId: execution.branchId, iteration: execution.iteration, tokenId: execution.inputTokenId, inputPacketId: execution.inputPacketId, stateSnapshotId: execution.stateSnapshotId }; }
function toJson(value: unknown): JsonValue { return JSON.parse(JSON.stringify(value ?? null)) as JsonValue; }
function asArray(value: JsonValue) { if (!Array.isArray(value)) throw new Error("STATE_REDUCER_EXPECTED_ARRAY"); return value; }
function asObject(value: JsonValue | undefined): Record<string, JsonValue> { if (!value || typeof value !== "object" || Array.isArray(value)) return {}; return value; }
function objectPayload(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : { value }; }
function messageOf(error: unknown) { return error instanceof Error ? error.message : String(error); }

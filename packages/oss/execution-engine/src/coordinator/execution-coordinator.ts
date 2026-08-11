import { DomainError, type CapabilityId, type Clock, type IdGenerator, type JsonValue } from "@any-harness/core";
import { BUILTIN_NODE_KINDS, schemaHash, validateJsonValue, type WorkflowNodeSpec } from "@any-harness/node-schema";
import type { CompiledWorkflow, StateChannelContract, WorkflowVersion } from "@any-harness/workflow";
import type {
  ExecutionScope,
  DataPacket,
  ActivationToken,
  JoinArrival,
  NodeAttempt,
  ExecutionEvent,
  ExecutionSnapshot,
  NodeRunSummary,
  ExecutionRun,
  ExecutionControlState,
  NodeExecutionActions,
  StateSnapshot,
  StateUpdate,
} from "../model";
import type { ExecutionStore } from "../store";
import { replacementPlan } from "../planner";
import type { NodeOutcome, NodeExecutorRegistryPort } from "../executors/node-executor";
import { evaluateBinding, evaluateCondition, resolveBindings, type EvaluationContext, type ExpressionEvaluator } from "../evaluation/evaluator";

export interface WorkflowVersionProvider {
  getRunnableVersion(workflowId: string): Promise<WorkflowVersion>;
}

export interface WakeScheduler {
  schedule(at: string, task: () => void): void;
}

export interface StartExecutionInput {
  workflowId: string;
  startNodeId: string;
  payload: JsonValue;
  submittedInput?: JsonValue;
  inputSource?: "manual" | "node";
  agentThreadId?: string;
}

type RunnableWorkflowVersion = Pick<WorkflowVersion, "id" | "workflowId" | "compiledWorkflow">;

type EventName = "event" | "updated";

class ExecutionEventStream {
  private readonly eventListeners = new Set<(event: ExecutionEvent) => void>();
  private readonly updateListeners = new Set<(runId: string) => void>();

  on(eventName: "event", listener: (event: ExecutionEvent) => void): this;
  on(eventName: "updated", listener: (runId: string) => void): this;
  on(eventName: EventName, listener: ((event: ExecutionEvent) => void) | ((runId: string) => void)) {
    if (eventName === "event") this.eventListeners.add(listener as (event: ExecutionEvent) => void);
    else this.updateListeners.add(listener as (runId: string) => void);
    return this;
  }

  emit(eventName: "event", event: ExecutionEvent): void;
  emit(eventName: "updated", runId: string): void;
  emit(eventName: EventName, payload: ExecutionEvent | string) {
    if (eventName === "event") for (const listener of this.eventListeners) listener(payload as ExecutionEvent);
    else for (const listener of this.updateListeners) listener(payload as string);
  }

  subscribe(listener: (event: ExecutionEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  subscribeUpdates(listener: (runId: string) => void): () => void {
    this.updateListeners.add(listener);
    return () => this.updateListeners.delete(listener);
  }
}

interface MutableExecutionData {
  readonly now: string;
  readonly nextId: (prefix: string) => string;
  readonly expressions: ExpressionEvaluator;
  runs: ExecutionRun[];
  versions: Array<Pick<WorkflowVersion, "id" | "workflowId" | "compiledWorkflow">>;
  runNodes: NodeRunSummary[];
  nodeExecutions: NodeAttempt[];
  flowTokens: ActivationToken[];
  controlScopes: ExecutionScope[];
  joinArrivals: JoinArrival[];
  dataPackets: DataPacket[];
  stateSnapshots: StateSnapshot[];
  stateUpdates: StateUpdate[];
  events: ExecutionEvent[];
}

const terminalRunStatuses = new Set(["succeeded", "failed", "canceled"]);
const activeExecutionStatuses = new Set(["ready", "running", "retrying", "canceling"]);
const cancellableExecutionStatuses = new Set(["ready", "running", "waiting", "retrying", "canceling"]);
const recoverableRunStatuses = new Set(["created", "preparing", "running", "waiting", "canceling"]);

export class ExecutionCoordinator {
  readonly events = new ExecutionEventStream();
  private readonly pumping = new Set<string>();
  private readonly pumpRequested = new Set<string>();
  private readonly mutationQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly store: ExecutionStore,
    private readonly workflows: WorkflowVersionProvider,
    private readonly nodeExecutors: NodeExecutorRegistryPort,
    private readonly expressions: ExpressionEvaluator,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly workspaceRoot: () => string,
    private readonly wakeScheduler: WakeScheduler,
    capabilities: readonly CapabilityId[] = [],
  ) { this.capabilities = new Set(capabilities); }

  private readonly capabilities: ReadonlySet<CapabilityId>;

  async createAndStart(input: StartExecutionInput) {
    const version = await this.workflows.getRunnableVersion(input.workflowId);
    return this.createFromVersion(version, input, { creationMode: "start" });
  }

  private async createFromVersion(
    version: RunnableWorkflowVersion,
    input: StartExecutionInput,
    lineage: { creationMode: "start" | "rerun" | "fork"; sourceRunId?: string; sourceAttemptId?: string; rootRunId?: string },
    inheritAgentThreads = true,
    agentThreadIdsOverride?: Record<string, string>,
  ) {
    const workflow = version.compiledWorkflow;
    const missingCapabilities = workflow.requiredCapabilities.filter((capability) => !this.capabilities.has(capability));
    if (missingCapabilities.length) {
      throw new DomainError(
        "CAPABILITY_NOT_AVAILABLE",
        `Workflow requires unavailable capabilities: ${missingCapabilities.join(", ")}`,
        { missingCapabilities },
      );
    }
    const initialNode = workflow.nodes.find((node) => node.id === input.startNodeId);
    if (!initialNode) throw new Error(`Run start node not found: ${input.startNodeId}`);
    if (initialNode.kind !== BUILTIN_NODE_KINDS.agent && initialNode.kind !== BUILTIN_NODE_KINDS.shell) {
      throw new Error(`Run can only start from an Agent or Shell node: ${input.startNodeId}`);
    }
    const runtimeRoot = this.workspaceRoot();
    const initialInput = resolveInitialNodeInput(initialNode, input.payload, runtimeRoot);
    const now = this.clock.now();
    const previousRuns = inheritAgentThreads && agentThreadIdsOverride === undefined
      ? (await this.store.listRuns())
        .filter((run) => run.workflowId === version.workflowId)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      : [];
    const agentThreadIds = agentThreadIdsOverride === undefined
      ? inheritAgentThreads ? inheritedAgentThreadIds(previousRuns) : {}
      : { ...agentThreadIdsOverride };
    if (initialNode.kind === BUILTIN_NODE_KINDS.agent) {
      if (input.agentThreadId) agentThreadIds[initialNode.id] = input.agentThreadId;
      else delete agentThreadIds[initialNode.id];
    }
    const runId = this.ids.next("run");
    const run: ExecutionRun = {
      id: runId,
      revision: 0,
      workflowId: version.workflowId,
      workflowVersionId: version.id,
      startNodeId: initialNode.id,
      agentThreadIds,
      agentThreadId: initialNode.kind === BUILTIN_NODE_KINDS.agent ? input.agentThreadId : undefined,
      status: "created",
      initialInput,
      control: { mode: "continuous" },
      entry: {
        nodeId: initialNode.id,
        inputSource: input.inputSource ?? (input.submittedInput === undefined ? "node" : "manual"),
        submittedInput: input.submittedInput === undefined ? undefined : structuredClone(input.submittedInput),
        resolvedInput: structuredClone(initialInput),
      },
      lineage: {
        creationMode: lineage.creationMode,
        sourceRunId: lineage.sourceRunId,
        sourceAttemptId: lineage.sourceAttemptId,
        rootRunId: lineage.rootRunId ?? runId,
      },
      workspaceRoot: runtimeRoot,
      createdAt: now,
    };
    const data = emptyMutable(run, version, now, (prefix) => this.ids.next(prefix), this.expressions);
    const rootScope: ExecutionScope = { id: data.nextId("scope"), runId: run.id, kind: "root", status: "open", createdAt: now };
    const stateSnapshot = createInitialStateSnapshot(data, run.id, rootScope.id, workflow);
    const attemptId = data.nextId("attempt");
    const attempt: NodeAttempt = {
      id: attemptId,
      runId: run.id,
      workflowNodeId: initialNode.id,
      inputPacketId: "",
      activationKey: `run:${run.id}:${initialNode.id}`,
      scopeId: rootScope.id,
      attempt: 1,
      stateSnapshotId: stateSnapshot.id,
      status: "ready",
      createdAt: now,
    };
    const packet = createPacket(data, run.id, attemptId, rootScope.id, "nodeInput", initialInput, initialNode.io.inputSchema, {
      source: "run.input",
      startNodeId: initialNode.id,
    });
    attempt.inputPacketId = packet.id;
    data.controlScopes.push(rootScope);
    data.stateSnapshots.push(stateSnapshot);
    data.dataPackets.push(packet);
    data.nodeExecutions.push(attempt);
    for (const node of workflow.nodes) {
      data.runNodes.push({
        id: data.nextId("node-summary"),
        runId: run.id,
        workflowNodeId: node.id,
        name: node.name,
        kind: node.kind,
        status: node.id === initialNode.id ? "ready" : "pending",
        attemptCount: 0,
        activeAttemptCount: 0,
      });
    }
    const event = appendEvent(data, run.id, initialNode.id, "run.created", {
      rootScopeId: rootScope.id,
      startNodeId: initialNode.id,
      initialAttemptId: attempt.id,
    });
    await this.store.create(snapshotFromMutable(data));
    this.publishEvents([event]);
    void this.startRun(run.id);
    return run;
  }

  async recoverActiveRuns() {
    for (const active of await this.store.listActiveRuns()) {
      const recovered = await this.mutate(active.id, (data) => {
        const events: ExecutionEvent[] = [];
        for (const run of data.runs.filter((item) => recoverableRunStatuses.has(item.status))) {
          const safelyPaused = controlOf(run).mode === "paused"
            && !data.nodeExecutions.some((item) => item.runId === run.id && item.status === "running");
          if (safelyPaused) {
            events.push(appendEvent(data, run.id, undefined, "run.recovered.paused", {}));
            continue;
          }
          cancelPersistedRun(data, run.id, "Application restarted before the workflow completed");
          events.push(appendEvent(data, run.id, undefined, "run.recovered.canceled", {
            reason: "Application restarted before the workflow completed"
          }));
        }
        return events;
      });
      this.publishEvents(recovered);
    }
  }

  async listRuns() { return this.store.listRuns(); }

  async getRunGraph(runId: string): Promise<ExecutionSnapshot> {
    return this.store.load(runId);
  }

  async resolveApproval(runId: string, nodeId: string, decision: "approved" | "rejected") {
    void runId;
    void nodeId;
    void decision;
    throw new DomainError("CAPABILITY_NOT_AVAILABLE", "Approval resolution requires execution.approval@1");
  }

  async retryNode(runId: string, nodeId: string) { await this.restartFromNode(runId, nodeId, "node.retry.requested"); }
  async resumeFromNode(runId: string, nodeId: string) { await this.restartFromNode(runId, nodeId, "run.resume_from_node.requested"); }

  async getNodeExecutionActions(input: { workflowId: string; nodeId: string; runId?: string }): Promise<NodeExecutionActions> {
    let start: NodeExecutionActions["start"];
    let selectedKind: string | undefined;
    try {
      const version = await this.workflows.getRunnableVersion(input.workflowId);
      const node = version.compiledWorkflow.nodes.find((item) => item.id === input.nodeId);
      selectedKind = node?.kind;
      if (!node || (node.kind !== BUILTIN_NODE_KINDS.agent && node.kind !== BUILTIN_NODE_KINDS.shell)) {
        start = { enabled: false, reason: "Select an Agent or Shell node" };
      } else {
        resolveInitialNodeInput(node, {}, this.workspaceRoot());
        start = { enabled: true };
      }
    } catch (error) {
      start = {
        enabled: false,
        reason: selectedKind === BUILTIN_NODE_KINDS.agent
          ? "Agent requires a prompt in the interaction area"
          : selectedKind === BUILTIN_NODE_KINDS.shell
            ? "Shell requires a command in the interaction area"
            : startReason(error),
      };
    }

    if (!input.runId) return { start, retry: { enabled: false, reason: "Select a run with a failed node" } };
    try {
      const graph = await this.store.load(input.runId);
      if (graph.run.workflowId !== input.workflowId) {
        return { start, retry: { enabled: false, reason: "The selected run belongs to another workflow" } };
      }
      const attempt = latestRetryableAttempt(graph, input.nodeId);
      if (!attempt) return { start, retry: { enabled: false, reason: "The selected node has no failed attempt" } };
      const unsafe = retryDescendantReason(graph, attempt.id);
      return unsafe
        ? { start, retry: { enabled: false, reason: unsafe } }
        : { start, retry: { enabled: true, attemptId: attempt.id } };
    } catch (error) {
      return { start, retry: { enabled: false, reason: messageOf(error) } };
    }
  }

  async pauseRun(runId: string) {
    const events = await this.mutate(runId, (data) => {
      const run = requireRun(data, runId);
      if (terminalRunStatuses.has(run.status) || run.status === "canceling") {
        throw new DomainError("RUN_NOT_PAUSABLE", `Run cannot be paused from ${run.status}`);
      }
      const control = controlOf(run);
      if (control.mode === "paused" || control.mode === "pause_requested") return [] as ExecutionEvent[];
      const running = data.nodeExecutions.some((item) => item.runId === runId && item.status === "running");
      run.control = { mode: running ? "pause_requested" : "paused", requestedAt: data.now };
      const requested = appendEvent(data, runId, undefined, "run.pause.requested", {});
      return running
        ? [requested]
        : [requested, appendEvent(data, runId, undefined, "run.paused", {})];
    });
    this.publishEvents(events);
    this.schedulePump(runId);
    return (await this.store.load(runId)).run;
  }

  async continueRun(runId: string) {
    const event = await this.mutate(runId, (data) => {
      const run = requireRun(data, runId);
      if (terminalRunStatuses.has(run.status) || run.status === "canceling") {
        throw new DomainError("RUN_NOT_ACTIVE", `Run cannot continue from ${run.status}`);
      }
      if (controlOf(run).mode === "continuous") return undefined;
      run.control = { mode: "continuous", requestedAt: data.now };
      if (run.status === "waiting" && !data.nodeExecutions.some((item) => item.runId === runId && item.status === "waiting")) {
        run.status = "running";
      }
      return appendEvent(data, runId, undefined, "run.continued", {});
    });
    if (event) this.publishEvents([event]);
    this.schedulePump(runId);
    return (await this.store.load(runId)).run;
  }

  async stepRun(runId: string) {
    const event = await this.mutate(runId, (data) => {
      const run = requireRun(data, runId);
      if (terminalRunStatuses.has(run.status) || run.status === "canceling") {
        throw new DomainError("RUN_NOT_ACTIVE", `Run cannot step from ${run.status}`);
      }
      if (controlOf(run).mode !== "paused") throw new DomainError("RUN_NOT_PAUSED", "Pause the run before stepping");
      const workflow = requireVersion(data, run.workflowVersionId).compiledWorkflow;
      const nowMs = Date.parse(data.now);
      for (const token of [...data.flowTokens].filter((item) => item.runId === runId && item.status === "available" && Date.parse(item.createdAt) <= nowMs)) {
        if (scopeAllowsClaim(data, token)) createExecutionFromToken(data, run, workflow, token);
      }
      const frontier = data.nodeExecutions
        .filter((item) => item.runId === runId && item.status === "ready")
        .sort(compareAttempts)
        .map((item) => item.id);
      if (!frontier.length) throw new DomainError("RUN_STEP_NOT_READY", "No nodes are ready to execute");
      run.control = {
        mode: "stepping",
        requestedAt: data.now,
        step: {
          id: data.nextId("step"),
          status: "dispatching",
          frontierAttemptIds: frontier,
          pendingAttemptIds: frontier,
          startedAt: data.now,
        },
      };
      return appendEvent(data, runId, undefined, "run.step.started", { attemptIds: frontier });
    });
    this.publishEvents([event]);
    this.schedulePump(runId);
    return (await this.store.load(runId)).run;
  }

  async rerun(runId: string, clearedAgentThreadIds: Record<string, string> = {}) {
    let source = await this.store.load(runId);
    if (!terminalRunStatuses.has(source.run.status)) {
      await this.cancelRun(runId, "Restarted by user");
      source = await this.store.load(runId);
    }
    const entry = source.run.entry;
    const agentThreadIds = runAgentThreadIds(source.run);
    for (const [nodeId, clearedThreadId] of Object.entries(clearedAgentThreadIds)) {
      if (agentThreadIds[nodeId] === clearedThreadId) delete agentThreadIds[nodeId];
    }
    return this.createFromVersion(
      { id: source.run.workflowVersionId, workflowId: source.run.workflowId, compiledWorkflow: source.workflow },
      {
        workflowId: source.run.workflowId,
        startNodeId: source.run.startNodeId,
        payload: structuredClone(entry?.resolvedInput ?? source.run.initialInput),
        submittedInput: entry?.submittedInput === undefined ? undefined : structuredClone(entry.submittedInput),
        inputSource: entry?.inputSource ?? "node",
        agentThreadId: agentThreadIds[source.run.startNodeId],
      },
      {
        creationMode: "rerun",
        sourceRunId: source.run.id,
        rootRunId: source.run.lineage?.rootRunId ?? source.run.id,
      },
      true,
      agentThreadIds,
    );
  }

  async retryAttempt(runId: string, attemptId: string) {
    const event = await this.mutate(runId, (data) => {
      const run = requireRun(data, runId);
      const previous = requireExecution(data, attemptId);
      if (previous.runId !== runId || previous.status !== "failed") {
        throw new DomainError("RETRY_ATTEMPT_NOT_AVAILABLE", "Only a failed attempt can be retried");
      }
      const graph = snapshotFromMutable(data);
      const unsafe = retryDescendantReason(graph, attemptId);
      if (unsafe) throw new DomainError("RETRY_DESCENDANTS_ALREADY_EXECUTED", unsafe);
      for (const token of data.flowTokens.filter((item) => item.sourceAttemptId === attemptId && item.status === "available")) token.status = "canceled";
      const workflow = requireVersion(data, run.workflowVersionId).compiledWorkflow;
      const node = requireWorkflowNodeSpec(workflow, previous.workflowNodeId);
      const retry = createRecomputedRetryExecution(data, run, workflow, previous, node);
      previous.failureDisposition = "superseded";
      run.status = "running";
      run.endedAt = undefined;
      run.error = undefined;
      run.terminalAttemptIds = undefined;
      const scope = data.controlScopes.find((item) => item.id === retry.scopeId);
      if (scope && ["failed", "canceled", "completed"].includes(scope.status)) {
        scope.status = "open";
        scope.endedAt = undefined;
      }
      if (controlOf(run).mode === "paused") {
        run.control = {
          mode: "stepping",
          requestedAt: data.now,
          step: {
            id: data.nextId("step"), status: "dispatching", frontierAttemptIds: [retry.id], pendingAttemptIds: [retry.id], startedAt: data.now,
          },
        };
      }
      return appendEvent(data, runId, previous.workflowNodeId, "node.retry.requested", { attemptId, retryAttemptId: retry.id });
    });
    this.publishEvents([event]);
    this.schedulePump(runId);
    return (await this.store.load(runId)).run;
  }

  async cancelRun(runId: string, reason = "User requested cancel") {
    const requested = await this.mutate(runId, (data) => {
      const run = data.runs.find((item) => item.id === runId);
      const events: ExecutionEvent[] = [];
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
      return { attemptIds: ids, events };
    });
    this.publishEvents(requested.events);

    await Promise.allSettled([
      ...requested.attemptIds.map((id) => this.nodeExecutors.cancelAttempt(id, reason)),
      this.nodeExecutors.cancelRun(runId, reason)
    ]);

    const completed = await this.mutate(runId, (data) => {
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
    const runIds: string[] = [];
    for (const run of await this.store.listActiveRuns()) {
      const graph = await this.store.load(run.id);
      const safelyPaused = controlOf(graph.run).mode === "paused"
        && !graph.attempts.some((attempt) => attempt.status === "running");
      if (!safelyPaused) runIds.push(run.id);
    }
    await Promise.allSettled(runIds.map((runId) => this.cancelRun(runId, reason)));
  }

  private async startRun(runId: string) {
    try {
      const event = await this.mutate(runId, (data) => {
        const run = requireRun(data, runId);
        run.status = "running";
        run.startedAt = data.now;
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
          let claimed: NodeAttempt[];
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
    const result = await this.mutate(runId, (data) => {
      const run = requireRun(data, runId);
      if (run.status !== "running") return { executions: [] as NodeAttempt[], events: [] as ExecutionEvent[] };
      const control = controlOf(run);
      if (control.mode === "paused" || control.mode === "pause_requested") {
        return { executions: [] as NodeAttempt[], events: [] as ExecutionEvent[] };
      }
      const workflow = requireVersion(data, run.workflowVersionId).compiledWorkflow;
      const running = data.nodeExecutions.filter((item) => item.runId === runId && item.status === "running").length;
      let capacity = Math.max(0, workflow.settings.maxConcurrency - running);
      const executions: NodeAttempt[] = [];
      const events: ExecutionEvent[] = [];

      const stepFrontier = control.mode === "stepping" ? new Set(control.step?.frontierAttemptIds ?? []) : undefined;
      for (const execution of data.nodeExecutions
        .filter((item) => item.runId === runId && item.status === "ready" && (!stepFrontier || stepFrontier.has(item.id)))
        .sort(compareAttempts)) {
        if (!capacity) break;
        markStarted(data, execution, events);
        executions.push(structuredClone(execution));
        capacity -= 1;
      }
      for (const token of data.flowTokens.filter((item) => !stepFrontier && item.runId === runId && item.status === "available" && Date.parse(item.createdAt) <= Date.parse(data.now))) {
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

  private async execute(execution: NodeAttempt) {
    const graph = await this.getRunGraph(execution.runId);
    const live = graph.attempts.find((item) => item.id === execution.id);
    if (!live || live.status !== "running") return;
    const node = requireWorkflowNodeSpec(graph.workflow, execution.workflowNodeId);
    const input = requirePacketValue(graph.packets, execution.inputPacketId);
    try {
      if (node.kind === BUILTIN_NODE_KINDS.if) return void await this.executeIf(execution, node, graph, input);
      const outcome = await this.nodeExecutors.execute({
        runId: execution.runId, attemptId: execution.id, attempt: execution.attempt,
        scopeId: execution.scopeId, branchId: execution.branchId, iteration: execution.iteration,
        node, input, snapshot: graph,
        emit: (type, payload) => this.addEvent(execution.runId, node.id, type, { attemptId: execution.id, ...objectPayload(payload) }).then(() => undefined)
      });
      await this.finish(execution.id, outcome);
    } catch (error) {
      const message = messageOf(error);
      await this.finish(execution.id, {
        status: "failed",
        output: node.kind === BUILTIN_NODE_KINDS.shell
          ? { exitCode: null, processStatus: "failed", stdout: "", stderr: message }
          : { status: "failure", summary: message, error: { code: "NODE_EXECUTION_ERROR", message, retryable: false } },
        error: { code: "NODE_EXECUTION_ERROR", message }, retryable: false, outlets: ["failure"]
      });
    }
  }

  private async executeIf(execution: NodeAttempt, node: WorkflowNodeSpec, graph: ExecutionSnapshot, input: JsonValue) {
    const context = buildEvaluationContextFromGraph(graph, execution, this.expressions, input);
    const matched = evaluateExpressionCondition(node.config.condition, context, this.expressions);
    await this.finish(execution.id, { status: "succeeded", output: {}, outlets: [matched ? "true" : "false"] });
  }

  private async finish(attemptId: string, outcome: NodeOutcome) {
    const runId = await this.executionRunId(attemptId);
    const events = await this.mutate(runId, (data) => {
      const execution = requireExecution(data, attemptId);
      const run = requireRun(data, execution.runId);
      if (execution.status === "canceling" || run.status === "canceling" || run.status === "canceled") {
        execution.status = "canceled";
        execution.endedAt = data.now;
        projectNode(data, execution, "canceled");
        return [appendEvent(data, run.id, execution.workflowNodeId, "node.canceled", { attemptId })];
      }
      const workflow = requireVersion(data, run.workflowVersionId).compiledWorkflow;
      const node = requireWorkflowNodeSpec(workflow, execution.workflowNodeId);
      const input = requirePacket(data, execution.inputPacketId).value;
      const output = toJson(outcome.output ?? {});
      const resultMode = String((node.config.result as Record<string, unknown> | undefined)?.mode ?? "structuredRequired");
      const unstructuredOptionalResult = node.kind === BUILTIN_NODE_KINDS.agent && resultMode === "structuredOptional" && outcome.agentReport?.structured === false;
      const packetSchema = outcome.output === undefined || unstructuredOptionalResult ? {} : node.io.outputSchema;
      const packet = persistOutput(data, execution, node, output, packetSchema);
      execution.outputPacketId = packet.id;
      execution.output = packet.value;
      consumeInputToken(data, execution);
      const transitionEvents: ExecutionEvent[] = [];
      const agentPatch = outcome.agentReport ? {
        agentReportedOutcome: reportedOutcome(outcome.agentReport.status),
        processStatus: outcome.agentReport.processStatus
      } : {};

      if (outcome.status === "waiting") {
        execution.status = "waiting";
        execution.selectedOutlets = [];
        projectNode(data, execution, "waiting", { latestOutput: packet.value, ...agentPatch });
        run.status = "waiting";
        transitionEvents.push(appendEvent(data, run.id, node.id, "node.waiting", { attemptId, reason: outcome.reason, details: outcome.details, output: packet.value }));
        return transitionEvents;
      }
      if (outcome.status === "canceled") {
        execution.status = "canceled";
        execution.selectedOutlets = [];
        execution.error = outcome.error ? toJson(outcome.error) : undefined;
        execution.endedAt = data.now;
        projectNode(data, execution, "canceled", { latestOutput: packet.value, latestError: outcome.error ? toJson(outcome.error) : undefined, ...agentPatch });
        transitionEvents.push(appendEvent(data, run.id, node.id, "node.canceled", { attemptId }));
        return transitionEvents;
      }
      if (outcome.status === "failed") {
        execution.status = "failed";
        execution.error = toJson(outcome.error);
        execution.selectedOutlets = ["failure"];
        execution.endedAt = data.now;
        if (shouldRetry(node, execution, outcome)) {
          createRetryExecution(data, execution, node);
          projectNode(data, execution, "ready", { latestOutput: packet.value, latestError: toJson(outcome.error), ...agentPatch });
          transitionEvents.push(appendEvent(data, run.id, node.id, "node.retry.scheduled", { attemptId, attempt: execution.attempt + 1, error: outcome.error }));
          return transitionEvents;
        }
        const nextSnapshotId = applyStateWrites(data, run, workflow, node, execution, input, packet.value, "failure");
        execution.outputStateSnapshotId = nextSnapshotId;
        const routed = routeEdges(data, run, workflow, execution, ["failure"], execution.scopeId, nextSnapshotId);
        if (routed > 0) execution.failureDisposition = "routed";
        else {
          execution.failureDisposition = "unhandled";
          failRunState(data, run, outcome.error);
        }
        projectNode(data, execution, "failed", { latestOutput: packet.value, latestError: toJson(outcome.error), ...agentPatch });
        transitionEvents.push(appendEvent(data, run.id, node.id, "node.failed", { attemptId, error: outcome.error, output: packet.value, failureDisposition: execution.failureDisposition }));
        return transitionEvents;
      }

      const nextSnapshotId = applyStateWrites(data, run, workflow, node, execution, input, packet.value, "success");
      execution.outputStateSnapshotId = nextSnapshotId;
      execution.status = "succeeded";
      execution.selectedOutlets = outcome.outlets;
      execution.endedAt = data.now;
      routeEdges(data, run, workflow, execution, outcome.outlets, execution.scopeId, nextSnapshotId);
      projectNode(data, execution, "succeeded", { latestOutput: packet.value, latestError: undefined, ...agentPatch });
      transitionEvents.push(appendEvent(data, run.id, node.id, "node.completed", { attemptId, output: packet.value, selectedOutlets: outcome.outlets }));
      return transitionEvents;
    });
    this.publishEvents(events);
    const run = (await this.store.load(runId)).run;
    if (run?.status === "failed") await this.nodeExecutors.cancelRun(runId, "run failed");
    this.schedulePump(runId);
  }

  private async reconcileRun(runId: string) {
    const result = await this.mutate(runId, (data) => {
      const run = requireRun(data, runId);
      if (terminalRunStatuses.has(run.status) || run.status === "canceling") return { events: [] as ExecutionEvent[] };
      const nowMs = Date.parse(data.now);
      const available = data.flowTokens.some((item) => item.runId === runId && item.status === "available" && Date.parse(item.createdAt) <= nowMs);
      const future = data.flowTokens.filter((item) => item.runId === runId && item.status === "available" && Date.parse(item.createdAt) > nowMs);
      const active = data.nodeExecutions.some((item) => item.runId === runId && activeExecutionStatuses.has(item.status));
      const waiting = data.nodeExecutions.filter((item) => item.runId === runId && item.status === "waiting");
      const ready = data.nodeExecutions.some((item) => item.runId === runId && ["ready", "retrying"].includes(item.status));
      const running = data.nodeExecutions.some((item) => item.runId === runId && item.status === "running");
      const control = controlOf(run);

      if (control.mode === "pause_requested" && !running) {
        if (available || future.length || ready || waiting.length) {
          run.control = { mode: "paused", requestedAt: control.requestedAt ?? data.now };
          return { events: [appendEvent(data, runId, undefined, "run.paused", {})] };
        }
      }

      if (control.mode === "paused") {
        return { events: [] as ExecutionEvent[] };
      }

      if (control.mode === "stepping" && control.step) {
        const pending = control.step.frontierAttemptIds.filter((attemptId) => {
          const attempt = data.nodeExecutions.find((item) => item.id === attemptId);
          return Boolean(attempt && !["succeeded", "failed", "skipped", "canceled"].includes(attempt.status));
        });
        if (pending.length) {
          const blocked = pending.every((attemptId) => data.nodeExecutions.find((item) => item.id === attemptId)?.status === "waiting");
          run.control = {
            ...control,
            step: { ...control.step, status: blocked ? "blocked" : "running", pendingAttemptIds: pending },
          };
          return { events: [] as ExecutionEvent[] };
        }
        if (available || future.length || ready || waiting.length) {
          const stepId = control.step.id;
          run.control = { mode: "paused", requestedAt: data.now };
          return { events: [appendEvent(data, runId, undefined, "run.step.completed", { stepId })] };
        }
      }
      if (available || active || future.length) {
        if (run.status === "waiting") run.status = "running";
        return { events: [] as ExecutionEvent[], nextWakeAt: future.length ? Math.min(...future.map((item) => Date.parse(item.createdAt))) : undefined };
      }
      if (waiting.length) {
        run.status = "waiting";
        return { events: [] as ExecutionEvent[] };
      }
      const unhandled = data.nodeExecutions.find((item) => item.runId === runId && item.status === "failed" && item.failureDisposition === "unhandled");
      if (unhandled) {
        failRunState(data, run, unhandled.error);
        return { events: [appendEvent(data, runId, unhandled.workflowNodeId, "run.failed", { attemptId: unhandled.id, error: unhandled.error })] };
      }
      run.status = "succeeded";
      run.control = { mode: "continuous" };
      run.endedAt = data.now;
      const terminal = data.nodeExecutions.filter((item) => item.runId === runId && item.status === "succeeded" && !data.flowTokens.some((token) => token.sourceAttemptId === item.id));
      run.terminalAttemptIds = terminal.map((item) => item.id);
      run.result = toJson(terminal.map((item) => item.output ?? null));
      for (const scope of data.controlScopes.filter((item) => item.runId === runId && item.status === "open")) { scope.status = "completed"; scope.endedAt = data.now; }
      for (const node of data.runNodes.filter((item) => item.runId === runId && ["pending", "ready"].includes(item.status))) { node.status = "skipped"; node.endedAt = data.now; }
      return { events: [appendEvent(data, runId, undefined, "run.completed", { terminalAttemptIds: run.terminalAttemptIds, result: run.result })] };
    });
    this.publishEvents(result.events);
    if (result.nextWakeAt) this.wakeScheduler.schedule(new Date(result.nextWakeAt).toISOString(), () => this.schedulePump(runId));
  }

  private async restartFromNode(runId: string, nodeId: string, eventType: string) {
    const event = await this.mutate(runId, (data) => {
      const run = requireRun(data, runId);
      const latest = [...data.nodeExecutions].reverse().find((item) => item.runId === runId && item.workflowNodeId === nodeId);
      if (!latest) throw new Error(`No previous execution found for node: ${nodeId}`);
      const workflow = requireVersion(data, run.workflowVersionId).compiledWorkflow;
      createRetryExecution(data, latest, requireWorkflowNodeSpec(workflow, nodeId), true);
      run.status = "running";
      run.endedAt = undefined;
      run.error = undefined;
      return appendEvent(data, runId, nodeId, eventType, { attempt: latest.attempt + 1 });
    });
    this.publishEvents([event]);
    this.schedulePump(runId);
  }

  private async failRun(runId: string, error: unknown) {
    const event = await this.mutate(runId, (data) => {
      const run = requireRun(data, runId);
      failRunState(data, run, error);
      return appendEvent(data, runId, undefined, "run.failed", { error });
    });
    this.publishEvents([event]);
  }

  private async executionRunId(attemptId: string) {
    const attempt = await this.store.findAttempt(attemptId);
    if (!attempt) throw new Error(`Attempt not found: ${attemptId}`);
    return attempt.runId;
  }
  private async addEvent(runId: string, nodeId: string | undefined, type: string, payload: unknown) {
    const event = await this.mutate(runId, (data) => appendEvent(data, runId, nodeId, type, payload));
    this.publishEvents([event]);
    return event;
  }

  private mutate<T>(runId: string, mutation: (data: MutableExecutionData) => T): Promise<T> {
    const previous = this.mutationQueues.get(runId) ?? Promise.resolve();
    const operation = previous.then(() => this.commitMutation(runId, mutation));
    const tail = operation.then(() => undefined, () => undefined);
    this.mutationQueues.set(runId, tail);
    return operation.finally(() => {
      if (this.mutationQueues.get(runId) === tail) this.mutationQueues.delete(runId);
    });
  }

  private async commitMutation<T>(runId: string, mutation: (data: MutableExecutionData) => T): Promise<T> {
    let conflict: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const previous = await this.store.load(runId);
      const data = mutableFromSnapshot(previous, this.clock.now(), (prefix) => this.ids.next(prefix), this.expressions);
      const result = mutation(data);
      data.runs[0].revision = previous.run.revision + 1;
      const next = snapshotFromMutable(data);
      try {
        await this.store.commit(replacementPlan(previous, next));
        return result;
      } catch (error) {
        conflict = error;
        if (!(error instanceof DomainError) || error.code !== "EXECUTION_REVISION_CONFLICT") throw error;
      }
    }
    throw conflict;
  }

  private publishEvents(events: ExecutionEvent[]) {
    for (const event of events) this.events.emit("event", event);
    if (events.length) this.events.emit("updated", events[0].runId);
  }
}

function emptyMutable(
  run: ExecutionRun,
  version: RunnableWorkflowVersion,
  now: string,
  nextId: (prefix: string) => string,
  expressions?: ExpressionEvaluator,
): MutableExecutionData {
  return {
    now,
    nextId,
    expressions: expressions ?? { evaluate: () => { throw new Error("EXPRESSION_EVALUATOR_REQUIRED"); } },
    runs: [run],
    versions: [version],
    runNodes: [],
    nodeExecutions: [],
    flowTokens: [],
    controlScopes: [],
    joinArrivals: [],
    dataPackets: [],
    stateSnapshots: [],
    stateUpdates: [],
    events: [],
  };
}

function mutableFromSnapshot(
  snapshot: ExecutionSnapshot,
  now: string,
  nextId: (prefix: string) => string,
  expressions: ExpressionEvaluator,
): MutableExecutionData {
  const clone = structuredClone(snapshot);
  return {
    now,
    nextId,
    expressions,
    runs: [clone.run],
    versions: [{ id: clone.run.workflowVersionId, workflowId: clone.run.workflowId, compiledWorkflow: clone.workflow }],
    runNodes: clone.nodeSummaries,
    nodeExecutions: clone.attempts,
    flowTokens: clone.tokens,
    controlScopes: clone.scopes,
    joinArrivals: clone.joinArrivals,
    dataPackets: clone.packets,
    stateSnapshots: clone.stateSnapshots,
    stateUpdates: clone.stateUpdates,
    events: clone.events,
  };
}

function snapshotFromMutable(data: MutableExecutionData): ExecutionSnapshot {
  const run = data.runs[0];
  const version = data.versions.find((item) => item.id === run.workflowVersionId);
  if (!run || !version) throw new Error("EXECUTION_AGGREGATE_INCOMPLETE");
  return {
    run,
    workflow: version.compiledWorkflow,
    nodeSummaries: data.runNodes,
    events: data.events,
    attempts: data.nodeExecutions,
    tokens: data.flowTokens,
    scopes: data.controlScopes,
    joinArrivals: data.joinArrivals,
    packets: data.dataPackets,
    stateSnapshots: data.stateSnapshots,
    stateUpdates: data.stateUpdates,
  };
}

function createExecutionFromToken(data: MutableExecutionData, run: ExecutionRun, workflow: CompiledWorkflow, token: ActivationToken) {
  const node = requireWorkflowNodeSpec(workflow, token.targetNodeId);
  const id = data.nextId("nex");
  const shell: NodeAttempt = {
    id, runId: run.id, workflowNodeId: node.id, inputTokenId: token.id, inputPacketId: "",
    activationKey: `${token.edgeId}:${token.sourceAttemptId}:${token.scopeId}:${token.loopIteration ?? "_"}`,
    scopeId: token.scopeId, branchId: token.branchId, iteration: token.loopIteration, attempt: 1,
    stateSnapshotId: token.stateSnapshotId, status: "ready", createdAt: data.now
  };
  const context = buildEvaluationContext(data, run, workflow, shell, undefined, token.stateSnapshotId);
  const input = validateJsonValue(node.io.inputSchema, resolveBindings(node.io.bindings, context, data.expressions), "NODE_INPUT_INVALID");
  const packet = createPacket(data, run.id, id, token.scopeId, "nodeInput", input, node.io.inputSchema, { tokenId: token.id, sourceAttemptId: token.sourceAttemptId });
  shell.inputPacketId = packet.id;
  token.status = "claimed";
  token.claimedByAttemptId = id;
  token.claimedAt = data.now;
  data.dataPackets.push(packet);
  data.nodeExecutions.push(shell);
  return shell;
}

function resolveInitialNodeInput(node: WorkflowNodeSpec, payload: JsonValue, runtimeRoot: string) {
  let resolved = structuredClone(payload);
  for (const binding of node.io.bindings) {
    if (binding.value.kind !== "literal") continue;
    if (jsonPointerHasValue(resolved, binding.target)) continue;
    resolved = setJsonPointer(resolved, binding.target, binding.value.value);
  }
  const cwd = resolved && typeof resolved === "object" && !Array.isArray(resolved) ? (resolved as Record<string, JsonValue>).cwd : undefined;
  if (node.kind === BUILTIN_NODE_KINDS.agent && (typeof cwd !== "string" || !cwd.trim())) {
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

function markStarted(data: MutableExecutionData, execution: NodeAttempt, events: ExecutionEvent[]) {
  execution.status = "running";
  execution.startedAt = data.now;
  projectNode(data, execution, "running");
  events.push(appendEvent(data, execution.runId, execution.workflowNodeId, "node.started", executionContext(execution)));
}

function persistOutput(data: MutableExecutionData, execution: NodeAttempt, node: WorkflowNodeSpec, output: unknown, outputSchema = node.io.outputSchema) {
  const value = validateJsonValue(outputSchema, toJson(output), "NODE_OUTPUT_INVALID");
  const existing = data.dataPackets.find((item) => item.attemptId === execution.id && item.port === "nodeOutput");
  const packet = createPacket(data, execution.runId, execution.id, execution.scopeId, "nodeOutput", value, outputSchema, {
    attempt: execution.attempt,
    ...(existing ? { supersedesPacketId: existing.id } : {})
  });
  data.dataPackets.push(packet);
  return packet;
}

function applyStateWrites(
  data: MutableExecutionData,
  run: ExecutionRun,
  workflow: CompiledWorkflow,
  node: WorkflowNodeSpec,
  execution: NodeAttempt,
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
    if (write.when && !evaluateCondition(write.when.source, context, data.expressions)) continue;
    const patch = evaluateBinding(write.value, context, data.expressions);
    if (patch === undefined) continue;
    const nextValue = reduceState(channel, snapshot.value[write.channel], patch);
    validateJsonValue(channel.schema, nextValue, "STATE_CHANNEL_INVALID");
    const next: StateSnapshot = {
      id: data.nextId("state"), runId: run.id, scopeId: execution.scopeId, version: nextStateVersion(data, run.id, execution.scopeId),
      value: { ...structuredClone(snapshot.value), [write.channel]: nextValue }, parentSnapshotId: snapshot.id,
      createdByAttemptId: execution.id, createdAt: data.now
    };
    data.stateSnapshots.push(next);
    data.stateUpdates.push({
      id: data.nextId("state_update"), runId: run.id, scopeId: execution.scopeId, attemptId: execution.id, channel: write.channel,
      value: patch, previousSnapshotId: snapshot.id, nextSnapshotId: next.id, createdAt: data.now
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
  data: MutableExecutionData,
  run: ExecutionRun,
  workflow: CompiledWorkflow,
  execution: NodeAttempt,
  outlets: string[],
  scopeId: string,
  snapshotId: string,
  branchId = execution.branchId
) {
  let count = 0;
  for (const edge of workflow.edges.filter((item) => item.from === execution.workflowNodeId && outlets.includes(item.outlet))) {
    data.flowTokens.push(newToken(data, run, edge, execution, scopeId, snapshotId, edge.outlet, execution.iteration, branchId));
    count += 1;
  }
  return count;
}

function newToken(
  data: MutableExecutionData,
  run: ExecutionRun,
  edge: { id: string; to: string; outlet: string },
  source: NodeAttempt,
  scopeId: string,
  stateSnapshotId: string,
  sourceOutlet: string,
  loopIteration?: number,
  branchId = source.branchId
): ActivationToken {
  return {
    id: data.nextId("tok"), runId: run.id, workflowVersionId: run.workflowVersionId, edgeId: edge.id,
    sourceAttemptId: source.id, sourceOutlet, targetNodeId: edge.to, scopeId, branchId,
    loopIteration, stateSnapshotId, status: "available", attempt: 1, createdAt: data.now
  };
}

function buildEvaluationContextFromGraph(
  graph: ExecutionSnapshot,
  execution: NodeAttempt,
  expressions: ExpressionEvaluator,
  input?: JsonValue,
  output?: JsonValue,
): EvaluationContext {
  const data = mutableFromSnapshot(graph, graph.run.startedAt ?? graph.run.createdAt, () => "unused", expressions);
  return buildEvaluationContext(data, graph.run, graph.workflow, execution, input, execution.stateSnapshotId, output);
}

function buildEvaluationContext(
  data: MutableExecutionData,
  run: ExecutionRun,
  workflow: CompiledWorkflow,
  execution: NodeAttempt,
  input?: JsonValue,
  snapshotId = execution.stateSnapshotId,
  output?: JsonValue
): EvaluationContext {
  const token = execution.inputTokenId ? data.flowTokens.find((item) => item.id === execution.inputTokenId) : undefined;
  const sourceExecution = token ? data.nodeExecutions.find((item) => item.id === token.sourceAttemptId) : undefined;
  const sourceOutput = sourceExecution?.outputPacketId ? requirePacket(data, sourceExecution.outputPacketId).value : undefined;
  const steps: Record<string, { attemptId: string; status: string; output: JsonValue }> = {};
  for (const item of data.nodeExecutions.filter((candidate) => candidate.runId === run.id && candidate.scopeId === execution.scopeId && candidate.outputPacketId && ["succeeded", "failed"].includes(candidate.status))) {
    const existing = steps[item.workflowNodeId];
    if (!existing || item.createdAt > data.nodeExecutions.find((candidate) => candidate.id === existing.attemptId)!.createdAt) {
      steps[item.workflowNodeId] = { attemptId: item.id, status: item.status, output: requirePacket(data, item.outputPacketId!).value };
    }
  }
  const snapshot = requireStateSnapshot(data, snapshotId);
  const scope = data.controlScopes.find((item) => item.id === execution.scopeId);
  return {
    source: sourceExecution && sourceOutput !== undefined ? { attemptId: sourceExecution.id, nodeId: sourceExecution.workflowNodeId, output: sourceOutput } : undefined,
    steps,
    state: { run: snapshot.value, scope: snapshot.value },
    input,
    output,
    branch: execution.branchId ? { id: execution.branchId } : undefined,
    loop: execution.iteration !== undefined ? { iteration: execution.iteration, item: scope?.metadata?.currentItem as JsonValue | undefined } : undefined,
    runtime: { runId: run.id, nodeId: execution.workflowNodeId, attemptId: execution.id, attempt: execution.attempt, workspaceRoot: run.workspaceRoot }
  };
}

function evaluateExpressionCondition(config: unknown, context: EvaluationContext, expressions: ExpressionEvaluator) {
  const condition = (config as { expression?: { source?: string } } | undefined) ?? {};
  return evaluateCondition(condition.expression?.source ?? "false", context, expressions);
}

function createInitialStateSnapshot(data: MutableExecutionData, runId: string, scopeId: string, workflow: CompiledWorkflow): StateSnapshot {
  const value: Record<string, JsonValue> = {};
  for (const [name, channel] of Object.entries(workflow.state?.channels ?? {})) {
    if (channel.initial !== undefined) value[name] = validateJsonValue(channel.schema, channel.initial, "STATE_INITIAL_INVALID");
  }
  return { id: data.nextId("state"), runId, scopeId, version: 1, value, createdAt: data.now };
}

function createPacket(data: MutableExecutionData, runId: string, attemptId: string, scopeId: string, port: DataPacket["port"], value: JsonValue, schema: Record<string, unknown>, metadata: Record<string, JsonValue>): DataPacket {
  return { id: data.nextId("packet"), runId, attemptId, scopeId, port, value: structuredClone(value), schemaHash: schemaHash(schema), metadata, createdAt: data.now };
}

function createRetryExecution(data: MutableExecutionData, previous: NodeAttempt, node: WorkflowNodeSpec, manual = false) {
  const input = requirePacket(data, previous.inputPacketId);
  const id = data.nextId("nex");
  const packet = createPacket(data, previous.runId, id, previous.scopeId, "nodeInput", input.value, node.io.inputSchema, { retryOfAttemptId: previous.id });
  const execution: NodeAttempt = {
    id, runId: previous.runId, workflowNodeId: previous.workflowNodeId, inputPacketId: packet.id,
    activationKey: `${previous.activationKey}:retry:${previous.attempt + 1}:${manual ? "manual" : "auto"}`,
    scopeId: previous.scopeId, branchId: previous.branchId, iteration: previous.iteration, attempt: previous.attempt + 1,
    stateSnapshotId: previous.stateSnapshotId, status: "ready", createdAt: data.now
  };
  data.dataPackets.push(packet);
  data.nodeExecutions.push(execution);
  projectNode(data, execution, "ready", { latestError: previous.error });
  return execution;
}

function createRecomputedRetryExecution(
  data: MutableExecutionData,
  run: ExecutionRun,
  workflow: CompiledWorkflow,
  previous: NodeAttempt,
  node: WorkflowNodeSpec,
) {
  const id = data.nextId("nex");
  const stateSnapshot = data.stateSnapshots
    .filter((item) => item.runId === run.id && item.scopeId === previous.scopeId)
    .sort((left, right) => right.version - left.version || right.createdAt.localeCompare(left.createdAt))[0]
    ?? requireStateSnapshot(data, previous.stateSnapshotId);
  const shell: NodeAttempt = {
    id,
    runId: run.id,
    workflowNodeId: previous.workflowNodeId,
    inputTokenId: previous.inputTokenId,
    inputPacketId: "",
    activationKey: `${previous.activationKey}:retry:${previous.attempt + 1}:recomputed`,
    scopeId: previous.scopeId,
    branchId: previous.branchId,
    iteration: previous.iteration,
    attempt: previous.attempt + 1,
    stateSnapshotId: stateSnapshot.id,
    status: "ready",
    createdAt: data.now,
  };
  let input: JsonValue;
  if (!previous.inputTokenId) {
    input = structuredClone(run.entry?.resolvedInput ?? run.initialInput);
  } else {
    let context = buildEvaluationContext(data, run, workflow, shell, undefined, stateSnapshot.id);
    const token = data.flowTokens.find((item) => item.id === previous.inputTokenId);
    const incoming = token ? workflow.edges.find((item) => item.id === token.edgeId) : undefined;
    const latestSource = incoming
      ? data.nodeExecutions
        .filter((item) => item.runId === run.id && item.scopeId === previous.scopeId && item.workflowNodeId === incoming.from && item.outputPacketId && ["succeeded", "failed"].includes(item.status))
        .sort(compareAttemptsNewestFirst)[0]
      : undefined;
    if (latestSource?.outputPacketId) {
      context = {
        ...context,
        source: {
          attemptId: latestSource.id,
          nodeId: latestSource.workflowNodeId,
          output: requirePacket(data, latestSource.outputPacketId).value,
        },
      };
    }
    input = validateJsonValue(node.io.inputSchema, resolveBindings(node.io.bindings, context, data.expressions), "NODE_INPUT_INVALID");
  }
  input = validateJsonValue(node.io.inputSchema, input, "NODE_INPUT_INVALID");
  const packet = createPacket(data, run.id, id, previous.scopeId, "nodeInput", input, node.io.inputSchema, {
    retryOfAttemptId: previous.id,
    recomputedFromRunRevision: run.revision,
    stateSnapshotId: stateSnapshot.id,
  });
  shell.inputPacketId = packet.id;
  data.dataPackets.push(packet);
  data.nodeExecutions.push(shell);
  projectNode(data, shell, "ready", { latestError: previous.error });
  return shell;
}

function shouldRetry(node: WorkflowNodeSpec, execution: NodeAttempt, outcome: Extract<NodeOutcome, { status: "failed" }>) {
  if (!node.retry || !outcome.retryable || execution.attempt >= node.retry.maxAttempts) return false;
  if (node.retry.retryOnErrorCodes?.length && !node.retry.retryOnErrorCodes.includes(outcome.error.code)) return false;
  const exitCode = (outcome.error.details as { exitCode?: number } | undefined)?.exitCode;
  if (node.retry.retryOnExitCodes?.length && (exitCode === undefined || !node.retry.retryOnExitCodes.includes(exitCode))) return false;
  return true;
}

function consumeInputToken(data: MutableExecutionData, execution: NodeAttempt) {
  if (!execution.inputTokenId) return;
  const token = data.flowTokens.find((item) => item.id === execution.inputTokenId);
  if (token) { token.status = "consumed"; token.consumedAt = data.now; }
}

function scopeAllowsClaim(data: MutableExecutionData, token: ActivationToken) {
  const scope = data.controlScopes.find((item) => item.id === token.scopeId);
  if (!scope || scope.status !== "open") return false;
  if (scope.kind !== "parallel") return true;
  const max = Number(scope.metadata?.maxConcurrency ?? scope.branchIds?.length ?? 1);
  return data.nodeExecutions.filter((item) => item.runId === token.runId && item.scopeId === scope.id && item.status === "running").length < max;
}

function projectNode(data: MutableExecutionData, execution: NodeAttempt, status: NodeRunSummary["status"], patch: Partial<NodeRunSummary> = {}) {
  const node = data.runNodes.find((item) => item.runId === execution.runId && item.workflowNodeId === execution.workflowNodeId);
  if (!node) return;
  const envelope = (patch.latestOutput ?? execution.output ?? {}) as Record<string, unknown>;
  const runtime = (envelope.runtime as Record<string, unknown> | undefined) ?? {};
  Object.assign(node, patch, {
    status,
    attemptCount: Math.max(node.attemptCount, execution.attempt),
    activeAttemptCount: data.nodeExecutions.filter((item) => item.runId === execution.runId && item.workflowNodeId === execution.workflowNodeId && ["ready", "running", "waiting", "retrying", "canceling"].includes(item.status)).length,
    latestAttemptId: execution.id,
    startedAt: execution.startedAt ?? node.startedAt, endedAt: execution.endedAt,
    processStatus: patch.processStatus ?? runtime.processStatus ?? (typeof envelope.processStatus === "string" ? envelope.processStatus : undefined) ?? node.processStatus,
    agentReportedOutcome: patch.agentReportedOutcome ?? node.agentReportedOutcome
  });
  node.qualityStatus = node.status === "failed" ? "failed" : node.agentReportedOutcome === "partial" || node.agentReportedOutcome === "blocked" ? "needs_review" : "unknown";
}

function reportedOutcome(status: "pass" | "failure" | "partial" | "blocked" | "unknown"): NodeRunSummary["agentReportedOutcome"] {
  if (status === "pass") return "success";
  if (status === "failure") return "failed";
  return status;
}

function failRunState(data: MutableExecutionData, run: ExecutionRun, error: unknown) {
  const retainPause = ["paused", "stepping"].includes(controlOf(run).mode);
  run.status = "failed";
  run.control = { mode: retainPause ? "paused" : "continuous" };
  run.error = toJson(error);
  run.endedAt = data.now;
  for (const token of data.flowTokens.filter((item) => item.runId === run.id && ["available", "claimed"].includes(item.status))) token.status = "canceled";
  for (const scope of data.controlScopes.filter((item) => item.runId === run.id && item.status === "open")) { scope.status = "failed"; scope.endedAt = data.now; }
  for (const node of data.runNodes.filter((item) => item.runId === run.id && ["pending", "ready"].includes(item.status))) {
    node.status = "skipped";
    node.endedAt = data.now;
  }
}

function cancelPersistedRun(data: MutableExecutionData, runId: string, reason: string) {
  const now = data.now;
  const run = data.runs.find((item) => item.id === runId);
  if (run && !terminalRunStatuses.has(run.status)) {
    run.status = "canceled";
    run.control = { mode: "continuous" };
    run.endedAt = now;
  }
  for (const execution of data.nodeExecutions.filter((item) => item.runId === runId && !["succeeded", "failed", "skipped", "canceled"].includes(item.status))) {
    execution.status = "canceled";
    execution.error = { code: "RUN_CANCELED", message: reason };
    execution.endedAt = now;
    projectNode(data, execution, "canceled", { latestError: execution.error });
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
}

function appendEvent(data: MutableExecutionData, runId: string, nodeId: string | undefined, type: string, payload: unknown): ExecutionEvent {
  const sequence = Math.max(0, ...data.events.filter((item) => item.runId === runId).map((item) => item.sequence)) + 1;
  const jsonPayload = toJson(payload);
  const run = requireRun(data, runId);
  const threadId = asObject(jsonPayload).threadId;
  if (type.startsWith("agent.") && nodeId && typeof threadId === "string" && threadId) {
    run.agentThreadIds = { ...(run.agentThreadIds ?? {}), [nodeId]: threadId };
    if (nodeId === run.startNodeId) run.agentThreadId = threadId;
  }
  const event: ExecutionEvent = { id: data.nextId("evt"), runId, nodeId, type, payload: jsonPayload, sequence, createdAt: data.now };
  data.events.push(event);
  return event;
}

function inheritedAgentThreadIds(runs: ExecutionRun[]) {
  const latestWithNodeThreads = [...runs].reverse().find((run) => run.agentThreadIds);
  if (latestWithNodeThreads?.agentThreadIds) return { ...latestWithNodeThreads.agentThreadIds };
  const result: Record<string, string> = {};
  for (const run of runs) {
    if (run.agentThreadId) result[run.startNodeId] = run.agentThreadId;
  }
  return result;
}

function runAgentThreadIds(run: ExecutionRun) {
  const result = { ...(run.agentThreadIds ?? {}) };
  if (run.agentThreadId && !result[run.startNodeId]) result[run.startNodeId] = run.agentThreadId;
  return result;
}

function controlOf(run: ExecutionRun): ExecutionControlState {
  return run.control ?? { mode: "continuous" };
}

function compareAttempts(left: NodeAttempt, right: NodeAttempt) {
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

function compareAttemptsNewestFirst(left: NodeAttempt, right: NodeAttempt) {
  return right.createdAt.localeCompare(left.createdAt) || right.attempt - left.attempt || right.id.localeCompare(left.id);
}

function latestRetryableAttempt(graph: ExecutionSnapshot, nodeId: string) {
  const latest = graph.attempts
    .filter((item) => item.workflowNodeId === nodeId)
    .sort(compareAttemptsNewestFirst)[0];
  return latest?.status === "failed" ? latest : undefined;
}

function retryDescendantReason(graph: ExecutionSnapshot, attemptId: string) {
  const tokens = graph.tokens.filter((item) => item.sourceAttemptId === attemptId);
  const consumed = tokens.some((token) => token.status === "claimed" || token.status === "consumed"
    || graph.attempts.some((attempt) => attempt.inputTokenId === token.id));
  return consumed ? "The selected attempt already has downstream execution results" : undefined;
}

function startReason(error: unknown) {
  const message = messageOf(error);
  if (message.includes("AGENT") || message.includes("INITIAL_NODE_INPUT_INVALID")) return "The selected node requires manual input";
  return message;
}

function requireRun(data: MutableExecutionData, id: string) { const value = data.runs.find((item) => item.id === id); if (!value) throw new Error(`Run not found: ${id}`); return value; }
function requireVersion(data: MutableExecutionData, id: string) { const value = data.versions.find((item) => item.id === id); if (!value) throw new Error(`Workflow version not found: ${id}`); return value; }
function requireExecution(data: MutableExecutionData, id: string) { const value = data.nodeExecutions.find((item) => item.id === id); if (!value) throw new Error(`Execution not found: ${id}`); return value; }
function requireWorkflowNodeSpec(workflow: CompiledWorkflow, id: string) { const value = workflow.nodes.find((item) => item.id === id); if (!value) throw new Error(`Workflow node not found: ${id}`); return value; }
function requirePacket(data: Pick<MutableExecutionData, "dataPackets">, id: string) { const value = data.dataPackets.find((item) => item.id === id); if (!value) throw new Error(`Data packet not found: ${id}`); return value; }
function requirePacketValue(packets: DataPacket[], id: string) { const value = packets.find((item) => item.id === id); if (!value) throw new Error(`Data packet not found: ${id}`); return value.value; }
function requireStateSnapshot(data: Pick<MutableExecutionData, "stateSnapshots">, id: string) { const value = data.stateSnapshots.find((item) => item.id === id); if (!value) throw new Error(`State snapshot not found: ${id}`); return value; }
function nextStateVersion(data: MutableExecutionData, runId: string, scopeId: string) { return Math.max(0, ...data.stateSnapshots.filter((item) => item.runId === runId && item.scopeId === scopeId).map((item) => item.version)) + 1; }
function executionContext(execution: NodeAttempt) { return { attemptId: execution.id, attempt: execution.attempt, scopeId: execution.scopeId, branchId: execution.branchId, iteration: execution.iteration, tokenId: execution.inputTokenId, inputPacketId: execution.inputPacketId, stateSnapshotId: execution.stateSnapshotId }; }
function toJson(value: unknown): JsonValue { return JSON.parse(JSON.stringify(value ?? null)) as JsonValue; }
function asArray(value: JsonValue) { if (!Array.isArray(value)) throw new Error("STATE_REDUCER_EXPECTED_ARRAY"); return value; }
function asObject(value: JsonValue | undefined): Record<string, JsonValue> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return { ...(value as Record<string, JsonValue>) };
}
function objectPayload(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : { value }; }
function messageOf(error: unknown) { return error instanceof Error ? error.message : String(error); }

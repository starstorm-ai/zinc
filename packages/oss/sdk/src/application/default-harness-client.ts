import { DomainError } from "@any-harness/core";
import type { NodeDefinition, NodeDefinitionRegistryPort, NodeKind } from "@any-harness/node-schema";
import type { ExecutionCoordinator } from "@any-harness/execution-engine";
import type { HarnessClient, HarnessEventListener, NodeSchemaView, WorkflowOperation } from "../api";
import { WorkflowApplicationService } from "./workflow-application-service";

interface HarnessResource { close(): Promise<void> | void }

export class DefaultHarnessClient implements HarnessClient {
  private closed = false;
  private readonly listeners = new Set<HarnessEventListener>();
  private readonly unsubscribeExecutionEvent: () => void;
  private readonly unsubscribeExecutionUpdate: () => void;

  readonly nodes = {
    list: async () => {
      this.ensureOpen();
      return this.definitions.list().map((definition) => nodeView(definition));
    },
    getSchema: async (input: { kind: NodeKind; version?: number }) => {
      this.ensureOpen();
      return nodeView(this.definitions.get(input.kind), input.version);
    },
  };

  readonly workflows = {
    create: async (input = {}) => { this.ensureOpen(); return this.workflowService.createDraft(input); },
    get: async (input: { workflowId: string }) => { this.ensureOpen(); return this.workflowService.getWorkflow(input.workflowId); },
    list: async (input = {}) => { this.ensureOpen(); return this.workflowService.listWorkflows(input); },
    apply: async (input: { workflowId: string; expectedRevision: number; operations: readonly WorkflowOperation[] }) => {
      this.ensureOpen();
      return this.workflowService.applyOperations(input.workflowId, input.expectedRevision, input.operations);
    },
    validate: async (input: { workflowId: string }) => { this.ensureOpen(); return this.workflowService.validateDraft(input.workflowId); },
    validateGraph: async (input: { graph: import("@any-harness/workflow").EditableWorkflowGraph }) => { this.ensureOpen(); return this.workflowService.validateGraph(input.graph); },
    publish: async (input: { workflowId: string; expectedRevision: number }) => { this.ensureOpen(); return this.workflowService.publish(input.workflowId, input.expectedRevision); },
    export: async (input: { workflowId: string }) => { this.ensureOpen(); return this.workflowService.serializeWorkflow(input.workflowId); },
    rename: async (input: { workflowId: string; expectedRevision: number; name?: string; description?: string }) => { this.ensureOpen(); return this.workflowService.renameWorkflow(input.workflowId, input.expectedRevision, input); },
    duplicate: async (input: { workflowId: string }) => { this.ensureOpen(); return this.workflowService.duplicate(input.workflowId); },
    archive: async (input: { workflowId: string; expectedRevision: number }) => { this.ensureOpen(); return this.workflowService.archive(input.workflowId, input.expectedRevision); },
    assignProjectFile: async (input: { workflowId: string; projectId: string; filePath: string }) => {
      this.ensureOpen();
      return this.workflowService.assignProjectFile(input.workflowId, input.projectId, input.filePath);
    },
    importProjectDocument: async (input: { projectId: string; filePath: string; document: import("@any-harness/workflow").WorkflowDocument }) => {
      this.ensureOpen();
      return this.workflowService.loadProjectDocument(input.projectId, input.filePath, input.document);
    },
    delete: async (input: { workflowId: string }) => { this.ensureOpen(); await this.workflowService.deleteWorkflow(input.workflowId); },
  };

  readonly executions = {
    start: async (input: Parameters<ExecutionCoordinator["createAndStart"]>[0]) => { this.ensureOpen(); return this.coordinator.createAndStart(input); },
    get: async (input: { runId: string }) => { this.ensureOpen(); return this.coordinator.getRunGraph(input.runId); },
    list: async () => { this.ensureOpen(); return this.coordinator.listRuns(); },
    getNodeActions: async (input: { workflowId: string; nodeId: string; runId?: string }) => { this.ensureOpen(); return this.coordinator.getNodeExecutionActions(input); },
    pause: async (input: { runId: string }) => { this.ensureOpen(); return this.coordinator.pauseRun(input.runId); },
    continueRun: async (input: { runId: string }) => { this.ensureOpen(); return this.coordinator.continueRun(input.runId); },
    step: async (input: { runId: string }) => { this.ensureOpen(); return this.coordinator.stepRun(input.runId); },
    rerun: async (input: { runId: string; clearedAgentThreadIds?: Record<string, string> }) => {
      this.ensureOpen();
      return this.coordinator.rerun(input.runId, input.clearedAgentThreadIds);
    },
    retryAttempt: async (input: { runId: string; attemptId: string }) => { this.ensureOpen(); return this.coordinator.retryAttempt(input.runId, input.attemptId); },
    cancel: async (input: { runId: string; reason?: string }) => { this.ensureOpen(); await this.coordinator.cancelRun(input.runId, input.reason); },
    retry: async (input: { runId: string; nodeId: string }) => { this.ensureOpen(); await this.coordinator.retryNode(input.runId, input.nodeId); },
    resume: async (input: { runId: string; nodeId: string }) => { this.ensureOpen(); await this.coordinator.resumeFromNode(input.runId, input.nodeId); },
    resolveWait: async (input: { runId: string; nodeId: string; decision: "approved" | "rejected" }) => {
      this.ensureOpen();
      await this.coordinator.resolveApproval(input.runId, input.nodeId, input.decision);
    },
  };

  constructor(
    private readonly workflowService: WorkflowApplicationService,
    private readonly coordinator: ExecutionCoordinator,
    private readonly definitions: NodeDefinitionRegistryPort,
    private readonly resources: readonly HarnessResource[],
  ) {
    this.unsubscribeExecutionEvent = coordinator.events.subscribe((event) => this.publish({ type: "execution.event", event }));
    this.unsubscribeExecutionUpdate = coordinator.events.subscribeUpdates((runId) => this.publish({ type: "execution.updated", runId }));
  }

  subscribe(listener: HarnessEventListener): () => void {
    this.ensureOpen();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async recover(): Promise<void> {
    this.ensureOpen();
    await this.coordinator.recoverActiveRuns();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribeExecutionEvent();
    this.unsubscribeExecutionUpdate();
    this.listeners.clear();
    await this.coordinator.shutdown();
    for (const resource of [...this.resources].reverse()) await resource.close();
  }

  private publish(event: Parameters<HarnessEventListener>[0]): void {
    for (const listener of this.listeners) listener(event);
  }

  private ensureOpen(): void {
    if (this.closed) throw new DomainError("HARNESS_CLOSED", "Harness client is closed");
  }
}

function nodeView(definition: NodeDefinition, version = definition.latestVersion): NodeSchemaView {
  const config = definition.normalizeConfig({}, version);
  return {
    kind: definition.kind,
    oldestSupportedVersion: definition.oldestSupportedVersion,
    latestVersion: definition.latestVersion,
    displayName: definition.presentation.displayName,
    description: definition.presentation.description,
    category: definition.presentation.category,
    configSchema: definition.configSchema(version),
    requiredCapabilities: definition.requiredCapabilities(config),
    defaultNode: {
      id: "node",
      kind: definition.kind,
      kindVersion: version,
      name: definition.presentation.displayName,
      config,
      io: definition.defaultIo(config),
    },
  };
}

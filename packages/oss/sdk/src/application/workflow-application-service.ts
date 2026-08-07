import { canonicalJson, DomainError, type CapabilityId, type Clock, type IdGenerator, type JsonSchema } from "@any-harness/core";
import {
  BUILTIN_NODE_KINDS,
  agentDefaultBindings,
  agentInputSchema,
  createDefaultNodeDefinitions,
  type NodeDefinitionRegistryPort,
  type NodeIoContract,
  type NodeKind,
  type WorkflowNodeSpec,
} from "@any-harness/node-schema";
import {
  DEFAULT_WORKFLOW_TIMEOUT_MS,
  applyWorkflowOperations,
  compileWorkflow,
  createDefaultWorkflowGraph,
  documentFromEditableGraph,
  editableGraphFromDocument,
  validateCompiledWorkflow,
  type EditableWorkflowGraph,
  type WorkflowDocument,
  type WorkflowEdgeSpec,
  type WorkflowEdgeOperationInput,
  type WorkflowNodeOperationInput,
  type WorkflowRecord,
  type WorkflowRepository,
  type WorkflowOperation,
  type WorkflowValidationResult,
  type WorkflowVersion,
} from "@any-harness/workflow";

export interface CreateWorkflowInput {
  name?: string;
  description?: string;
  graph?: EditableWorkflowGraph;
  projectId?: string;
}

export class WorkflowApplicationService {
  constructor(
    private readonly repository: WorkflowRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly definitions: NodeDefinitionRegistryPort = createDefaultNodeDefinitions(),
    capabilities: readonly CapabilityId[] = [],
  ) { this.capabilities = new Set(capabilities); }

  private readonly capabilities: ReadonlySet<CapabilityId>;

  async createDraft(input: CreateWorkflowInput = {}): Promise<WorkflowRecord> {
    const now = this.clock.now();
    const graph = this.normalizeGraph(input.graph ?? createDefaultWorkflowGraph());
    graph.id = this.ids.next("wf");
    graph.name = input.name?.trim() || graph.name || "Untitled workflow";
    const document = documentFromEditableGraph(graph, {
      revision: 1,
      description: input.description?.trim() || "Draft workflow",
      createdAt: now,
      updatedAt: now,
    });
    const workflow: WorkflowRecord = {
      id: graph.id,
      revision: 1,
      status: "draft",
      document,
      projectId: input.projectId,
      createdAt: now,
      updatedAt: now,
    };
    return this.repository.save(workflow);
  }

  listWorkflows(query: { includeArchived?: boolean } = {}) {
    return this.repository.list(query);
  }

  async getWorkflow(id: string): Promise<WorkflowRecord> {
    const workflow = await this.repository.get(id);
    if (!workflow) throw new DomainError("WORKFLOW_NOT_FOUND", `Workflow not found: ${id}`);
    return workflow;
  }

  async applyOperations(id: string, expectedRevision: number, operations: readonly WorkflowOperation[]): Promise<WorkflowRecord> {
    const current = await this.getWorkflow(id);
    this.assertExpectedRevision(current, expectedRevision);
    const currentGraph = editableGraphFromDocument(current.document);
    const updatedGraph = this.normalizeGraph(applyWorkflowOperations(
      currentGraph,
      operations,
      (prefix) => this.ids.next(prefix),
    ));
    if (canonicalJson(currentGraph) === canonicalJson(updatedGraph)) return current;
    return this.saveGraph(current, updatedGraph);
  }

  async renameWorkflow(id: string, expectedRevision: number, input: { name?: string; description?: string }) {
    const workflow = await this.getWorkflow(id);
    this.assertExpectedRevision(workflow, expectedRevision);
    const graph = editableGraphFromDocument(workflow.document);
    if (input.name !== undefined) graph.name = input.name.trim() || graph.name;
    const next = this.withRevision(workflow, graph, input.description ?? workflow.document.definition.description);
    return this.repository.save(next, workflow.revision);
  }

  async duplicate(id: string) {
    const source = await this.getWorkflow(id);
    return this.createDraft({
      name: `${source.document.definition.name} Copy`,
      description: source.document.definition.description,
      graph: editableGraphFromDocument(source.document),
    });
  }

  async archive(id: string, expectedRevision: number) {
    const workflow = await this.getWorkflow(id);
    this.assertExpectedRevision(workflow, expectedRevision);
    const now = this.clock.now();
    const next = { ...workflow, revision: workflow.revision + 1, status: "archived" as const, updatedAt: now };
    next.document = structuredClone(workflow.document);
    next.document.definition.revision = next.revision;
    if (next.document.metadata) next.document.metadata.updatedAt = now;
    return this.repository.save(next, workflow.revision);
  }

  async deleteWorkflow(id: string) {
    await this.getWorkflow(id);
    await this.repository.delete(id);
    return { ok: true };
  }

  validateGraph(graph: EditableWorkflowGraph): WorkflowValidationResult {
    const now = this.clock.now();
    const document = documentFromEditableGraph(this.normalizeGraph(graph), { revision: 1, createdAt: now, updatedAt: now });
    return validateCompiledWorkflow(compileWorkflow(document, this.definitions), this.definitions);
  }

  async validateDraft(id: string) {
    const workflow = await this.getWorkflow(id);
    return validateCompiledWorkflow(compileWorkflow(workflow.document, this.definitions), this.definitions);
  }

  async publish(id: string, expectedRevision: number): Promise<WorkflowVersion> {
    const workflow = await this.getWorkflow(id);
    this.assertExpectedRevision(workflow, expectedRevision);
    const compiled = compileWorkflow(workflow.document, this.definitions);
    this.assertCapabilities(compiled.requiredCapabilities);
    const validation = validateCompiledWorkflow(compiled, this.definitions);
    if (!validation.ok) throw new DomainError("WORKFLOW_INVALID", validation.errors.join("\n"));
    const versions = await this.repository.listVersions(id);
    const existing = versions.find((version) => version.compiledWorkflow.contentHash === compiled.contentHash);
    if (existing) return existing;
    const now = this.clock.now();
    const version: WorkflowVersion = {
      id: this.ids.next("wfv"),
      workflowId: id,
      version: workflow.revision,
      compiledWorkflow: compiled,
      validation,
      createdAt: now,
    };
    await this.repository.saveVersion(version);
    await this.repository.save({ ...workflow, status: "published", updatedAt: now }, workflow.revision);
    return version;
  }

  listVersions(workflowId: string) { return this.repository.listVersions(workflowId); }

  async getVersion(id: string) {
    const version = await this.repository.getVersion(id);
    if (!version) throw new DomainError("WORKFLOW_VERSION_NOT_FOUND", `Workflow version not found: ${id}`);
    return version;
  }

  async getRunnableVersion(id: string): Promise<WorkflowVersion> {
    const workflow = await this.getWorkflow(id);
    const compiled = compileWorkflow(workflow.document, this.definitions);
    this.assertCapabilities(compiled.requiredCapabilities);
    const validation = validateCompiledWorkflow(compiled, this.definitions);
    if (!validation.ok) throw new DomainError("WORKFLOW_INVALID", `Fix the workflow before running.\n${validation.errors.join("\n")}`);
    const versions = await this.repository.listVersions(id);
    const existing = versions.find((version) => version.compiledWorkflow.contentHash === compiled.contentHash);
    if (existing) return existing;
    const version: WorkflowVersion = {
      id: this.ids.next("wfv"),
      workflowId: id,
      version: workflow.revision,
      compiledWorkflow: compiled,
      validation,
      createdAt: this.clock.now(),
    };
    await this.repository.saveVersion(version);
    return version;
  }

  async serializeWorkflow(id: string) { return structuredClone((await this.getWorkflow(id)).document); }

  async assignProjectFile(id: string, projectId: string, filePath: string) {
    const workflow = await this.getWorkflow(id);
    return this.repository.save({ ...workflow, projectId, filePath }, workflow.revision);
  }

  async loadProjectDocument(projectId: string, filePath: string, document: WorkflowDocument) {
    if (document.schemaVersion !== 1) throw new DomainError("WORKFLOW_VERSION_UNSUPPORTED", `Unsupported Workflow schemaVersion: ${String(document.schemaVersion)}`);
    const id = document.definition.id;
    if (!id) throw new DomainError("WORKFLOW_ID_REQUIRED", "Workflow file must contain definition.id");
    const existing = await this.repository.get(id);
    if (existing?.projectId && existing.projectId !== projectId) {
      throw new DomainError("WORKFLOW_PROJECT_CONFLICT", `Workflow id ${id} already belongs to another project`);
    }
    const now = this.clock.now();
    const record: WorkflowRecord = {
      id,
      revision: document.definition.revision,
      status: existing?.status ?? "draft",
      document: structuredClone(document),
      projectId,
      filePath,
      createdAt: document.metadata?.createdAt ?? existing?.createdAt ?? now,
      updatedAt: document.metadata?.updatedAt ?? now,
    };
    return this.repository.save(record, existing?.revision);
  }

  private async saveGraph(workflow: WorkflowRecord, graph: EditableWorkflowGraph) {
    return this.repository.save(this.withRevision(workflow, this.normalizeGraph(graph)), workflow.revision);
  }

  private withRevision(workflow: WorkflowRecord, graph: EditableWorkflowGraph, description = workflow.document.definition.description): WorkflowRecord {
    const now = this.clock.now();
    const revision = workflow.revision + 1;
    return {
      ...workflow,
      revision,
      status: workflow.status === "archived" ? "archived" : "draft",
      document: documentFromEditableGraph(graph, { revision, description, createdAt: workflow.createdAt, updatedAt: now }),
      updatedAt: now,
    };
  }

  private normalizeGraph(graph: EditableWorkflowGraph): EditableWorkflowGraph {
    const nodes = (graph.nodes ?? []).map((node) => this.normalizeNode(node));
    const nodeIds = new Set(nodes.map((node) => node.id));
    return {
      id: String(graph.id || this.ids.next("wf")),
      name: String(graph.name || "Untitled workflow"),
      ...(graph.state ? { state: structuredClone(graph.state) } : {}),
      settings: {
        maxConcurrency: Number(graph.settings?.maxConcurrency ?? 2),
        defaultTimeoutMs: Number(graph.settings?.defaultTimeoutMs ?? DEFAULT_WORKFLOW_TIMEOUT_MS),
        workspaceMode: graph.settings?.workspaceMode ?? "isolatedPerRun",
      },
      nodes,
      edges: (graph.edges ?? []).map((edge) => this.normalizeEdge(edge)).filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to)),
    };
  }

  private normalizeNode(node: WorkflowNodeOperationInput | EditableWorkflowGraph["nodes"][number]): EditableWorkflowGraph["nodes"][number] {
    const kind = node.kind as NodeKind;
    const definition = this.definitions.get(kind);
    const normalized = this.definitions.normalize({
      id: String(node.id),
      kind,
      kindVersion: node.kindVersion ?? definition.latestVersion,
      name: String(node.name || definition.presentation.displayName),
      config: node.config ?? {},
      io: node.io,
      timeout: node.timeout,
      retry: node.retry,
    });
    const io = kind === BUILTIN_NODE_KINDS.agent
      ? { ...normalizeAgentInputContract(normalized.io), outputSchema: agentBusinessOutputSchema(normalized.io.outputSchema, normalized.config) }
      : kind === BUILTIN_NODE_KINDS.shell ? normalizeShellInputContract(normalized.io) : normalized.io;
    return { ...normalized, io, x: Number(node.x ?? 0), y: Number(node.y ?? 0) };
  }

  private normalizeEdge(edge: WorkflowEdgeOperationInput | WorkflowEdgeSpec): WorkflowEdgeSpec {
    return { id: String(edge.id || this.ids.next("edge")), from: String(edge.from), to: String(edge.to), outlet: String(edge.outlet || "default") };
  }

  private assertExpectedRevision(workflow: WorkflowRecord, expectedRevision: number): void {
    if (workflow.revision !== expectedRevision) {
      throw new DomainError("WORKFLOW_REVISION_CONFLICT", `Workflow ${workflow.id} changed concurrently`, {
        workflowId: workflow.id,
        expectedRevision,
        actualRevision: workflow.revision,
      });
    }
  }

  private assertCapabilities(required: readonly CapabilityId[]): void {
    const missingCapabilities = required.filter((capability) => !this.capabilities.has(capability));
    if (missingCapabilities.length) {
      throw new DomainError(
        "CAPABILITY_NOT_AVAILABLE",
        `Workflow requires unavailable capabilities: ${missingCapabilities.join(", ")}`,
        { missingCapabilities },
      );
    }
  }
}

function agentBusinessOutputSchema(schema: JsonSchema, config: Record<string, unknown>): JsonSchema {
  if (String((config.result as Record<string, unknown> | undefined)?.mode ?? "structuredRequired") === "textOnly") return { type: "string" };
  return structuredClone(schema);
}

function normalizeAgentInputContract(io: NodeIoContract): NodeIoContract {
  const defaults = agentInputSchema();
  const defaultProperties = defaults.properties as Record<string, unknown>;
  const existingProperties = io.inputSchema.properties && typeof io.inputSchema.properties === "object" && !Array.isArray(io.inputSchema.properties)
    ? io.inputSchema.properties as Record<string, unknown>
    : {};
  const properties = Object.fromEntries(Object.entries(existingProperties).filter(([name]) => name !== "metadata" && name !== "data" && name !== "workspace"));
  const bindings = io.bindings.filter((binding) => !["/metadata", "/data", "/workspace"].some((root) => binding.target === root || binding.target.startsWith(`${root}/`)));
  for (const binding of agentDefaultBindings()) if (!bindings.some((item) => item.target === binding.target)) bindings.push(binding);
  return {
    ...io,
    inputSchema: {
      ...io.inputSchema,
      type: "object",
      properties: { systemPrompt: defaultProperties.systemPrompt, skills: defaultProperties.skills, mcp: defaultProperties.mcp, ...properties },
      required: Array.isArray(io.inputSchema.required) ? io.inputSchema.required.map(String).filter((name) => !["metadata", "data", "workspace", "prompt"].includes(name)) : io.inputSchema.required,
      anyOf: defaults.anyOf,
      additionalProperties: false,
    },
    bindings,
  };
}

function normalizeShellInputContract(io: NodeIoContract): NodeIoContract {
  const properties = io.inputSchema.properties && typeof io.inputSchema.properties === "object" && !Array.isArray(io.inputSchema.properties)
    ? io.inputSchema.properties as Record<string, unknown>
    : {};
  return { ...io, inputSchema: { ...io.inputSchema, type: "object", properties: { commandLine: { type: "string", minLength: 1 }, ...properties } } };
}

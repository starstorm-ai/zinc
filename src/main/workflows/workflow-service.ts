import type { JsonSchema, NodeIoContract, UiWorkflowGraph, WorkflowDsl, WorkflowEdge, WorkflowNode, WorkflowRecord, WorkflowValidationResult, WorkflowVersionRecord } from "../../shared/types";
import { compileWorkflowDsl, graphFromWorkflowDsl } from "../../shared/workflow-dsl";
import { createId, nowIso } from "../util/id";
import { createDefaultWorkflowGraph } from "./default-workflow";
import type { StorePort } from "../ports";
import { validateWorkflowDslStrict } from "./workflow-validator";
import { agentDefaultBindings, agentInputSchema, createDefaultNodeDefinitions, type NodeDefinitionPort } from "../nodes/core/node-definitions";

export interface CreateWorkflowInput {
  name?: string;
  description?: string;
  graph?: UiWorkflowGraph;
}

export type WorkflowNodeDraft = Omit<WorkflowNode, "config" | "io"> & { config?: Record<string, unknown>; io?: NodeIoContract; x?: number; y?: number };
export type WorkflowEdgeDraft = Omit<WorkflowEdge, "id" | "outlet"> & { id?: string; outlet?: string };

export class WorkflowService {
  constructor(private readonly store: StorePort, private readonly definitions: NodeDefinitionPort = createDefaultNodeDefinitions()) {}

  async ensureSeed() {
    await this.store.mutate((data) => {
      for (const workflow of data.workflows) workflow.draftGraphJson = normalizeGraphContracts(workflow.draftGraphJson);
      for (const version of data.versions) {
        version.dslJson = normalizeDslContracts(version.dslJson);
        version.validationJson = validateWorkflowDsl(version.dslJson);
      }
    });
  }

  async createDraft(input: CreateWorkflowInput = {}) {
    return this.store.mutate((data) => {
      const now = nowIso();
      const graph = normalizeUiGraph(input.graph ?? createDefaultWorkflowGraph());
      graph.id = createId("wf");
      graph.name = input.name?.trim() || graph.name || "Untitled workflow";
      const workflow: WorkflowRecord = {
        id: graph.id,
        dslVersion: 1,
        name: graph.name,
        description: input.description?.trim() || "Draft workflow",
        status: "draft",
        draftGraphJson: graph,
        createdAt: now,
        updatedAt: now
      };
      data.workflows.unshift(workflow);
      return workflow;
    });
  }

  async listWorkflows(query: { includeArchived?: boolean } = {}) {
    const data = await this.store.load();
    return data.workflows.map(normalizeWorkflowRecord).filter((item) => query.includeArchived || item.status !== "archived");
  }

  async getWorkflow(id: string) {
    const data = await this.store.load();
    const workflow = data.workflows.map(normalizeWorkflowRecord).find((item) => item.id === id);
    if (!workflow) throw new Error(`Workflow not found: ${id}`);
    return workflow;
  }

  async updateDraft(id: string, graph: UiWorkflowGraph) {
    return this.store.mutate((data) => {
      const workflow = data.workflows.find((item) => item.id === id);
      if (!workflow) throw new Error(`Workflow not found: ${id}`);
      const normalizedGraph = normalizeUiGraph({ ...graph, id });
      if (stableJson(workflow.draftGraphJson) === stableJson(normalizedGraph)) return normalizeWorkflowRecord(workflow);
      workflow.name = normalizedGraph.name;
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.draftGraphJson = normalizedGraph;
      workflow.dslVersion += 1;
      workflow.updatedAt = nowIso();
      return normalizeWorkflowRecord(workflow);
    });
  }

  async addNode(workflowId: string, input: WorkflowNodeDraft) {
    return this.store.mutate((data) => {
      const workflow = findWorkflow(data.workflows, workflowId);
      const graph = normalizeUiGraph(workflow.draftGraphJson);
      if (graph.nodes.some((node) => node.id === input.id)) throw new Error(`Node already exists: ${input.id}`);
      const node = normalizeUiNode({ ...input, x: input.x ?? 80, y: input.y ?? 80 });
      graph.nodes.push(node);
      workflow.draftGraphJson = graph;
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.dslVersion += 1;
      workflow.updatedAt = nowIso();
      return node;
    });
  }

  async updateNode(workflowId: string, nodeId: string, patch: Partial<WorkflowNodeDraft>) {
    return this.store.mutate((data) => {
      const workflow = findWorkflow(data.workflows, workflowId);
      const graph = normalizeUiGraph(workflow.draftGraphJson);
      const index = graph.nodes.findIndex((node) => node.id === nodeId);
      if (index < 0) throw new Error(`Node not found: ${nodeId}`);
      if (patch.id && patch.id !== nodeId) {
        if (graph.nodes.some((node) => node.id === patch.id)) throw new Error(`Node already exists: ${patch.id}`);
        for (const edge of graph.edges) {
          if (edge.from === nodeId) edge.from = patch.id;
          if (edge.to === nodeId) edge.to = patch.id;
        }
      }
      graph.nodes[index] = normalizeUiNode({ ...graph.nodes[index], ...patch });
      workflow.draftGraphJson = graph;
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.dslVersion += 1;
      workflow.updatedAt = nowIso();
      return graph.nodes[index];
    });
  }

  async deleteNode(workflowId: string, nodeId: string) {
    return this.store.mutate((data) => {
      const workflow = findWorkflow(data.workflows, workflowId);
      const graph = normalizeUiGraph(workflow.draftGraphJson);
      const node = graph.nodes.find((item) => item.id === nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);
      if (node.type === "start") throw new Error("Start node cannot be deleted");
      graph.nodes = graph.nodes.filter((item) => item.id !== nodeId);
      graph.edges = graph.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId);
      workflow.draftGraphJson = graph;
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.dslVersion += 1;
      workflow.updatedAt = nowIso();
      return normalizeWorkflowRecord(workflow);
    });
  }

  async addEdge(workflowId: string, input: WorkflowEdgeDraft) {
    return this.store.mutate((data) => {
      const workflow = findWorkflow(data.workflows, workflowId);
      const graph = normalizeUiGraph(workflow.draftGraphJson);
      ensureNodeExists(graph, input.from);
      ensureNodeExists(graph, input.to);
      const edge = normalizeEdge({ ...input, id: input.id ?? createId("edge") });
      if (graph.edges.some((item) => item.id === edge.id)) throw new Error(`Edge already exists: ${edge.id}`);
      graph.edges.push(edge);
      workflow.draftGraphJson = graph;
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.dslVersion += 1;
      workflow.updatedAt = nowIso();
      return edge;
    });
  }

  async updateEdge(workflowId: string, edgeId: string, patch: Partial<WorkflowEdgeDraft>) {
    return this.store.mutate((data) => {
      const workflow = findWorkflow(data.workflows, workflowId);
      const graph = normalizeUiGraph(workflow.draftGraphJson);
      const index = graph.edges.findIndex((edge) => edge.id === edgeId);
      if (index < 0) throw new Error(`Edge not found: ${edgeId}`);
      const edge = normalizeEdge({ ...graph.edges[index], ...patch, id: patch.id ?? graph.edges[index].id });
      ensureNodeExists(graph, edge.from);
      ensureNodeExists(graph, edge.to);
      if (edge.id !== edgeId && graph.edges.some((item) => item.id === edge.id)) throw new Error(`Edge already exists: ${edge.id}`);
      graph.edges[index] = edge;
      workflow.draftGraphJson = graph;
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.dslVersion += 1;
      workflow.updatedAt = nowIso();
      return edge;
    });
  }

  async deleteEdge(workflowId: string, edgeId: string) {
    return this.store.mutate((data) => {
      const workflow = findWorkflow(data.workflows, workflowId);
      const graph = normalizeUiGraph(workflow.draftGraphJson);
      const existed = graph.edges.some((edge) => edge.id === edgeId);
      if (!existed) throw new Error(`Edge not found: ${edgeId}`);
      graph.edges = graph.edges.filter((edge) => edge.id !== edgeId);
      workflow.draftGraphJson = graph;
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.dslVersion += 1;
      workflow.updatedAt = nowIso();
      return normalizeWorkflowRecord(workflow);
    });
  }

  async renameWorkflow(id: string, input: { name?: string; description?: string }) {
    return this.store.mutate((data) => {
      const workflow = data.workflows.find((item) => item.id === id);
      if (!workflow) throw new Error(`Workflow not found: ${id}`);
      if (input.name !== undefined) {
        workflow.name = input.name.trim() || workflow.name;
        workflow.draftGraphJson.name = workflow.name;
      }
      if (input.description !== undefined) workflow.description = input.description.trim();
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.dslVersion += 1;
      workflow.updatedAt = nowIso();
      return normalizeWorkflowRecord(workflow);
    });
  }

  async duplicate(id: string) {
    return this.store.mutate((data) => {
      const workflow = data.workflows.find((item) => item.id === id);
      if (!workflow) throw new Error(`Workflow not found: ${id}`);
      const now = nowIso();
      const graph = structuredClone(workflow.draftGraphJson);
      graph.id = createId("wf");
      graph.name = `${workflow.name} Copy`;
      const copy: WorkflowRecord = {
        id: graph.id,
        dslVersion: 1,
        name: graph.name,
        description: workflow.description,
        status: "draft",
        draftGraphJson: graph,
        createdAt: now,
        updatedAt: now
      };
      data.workflows.unshift(copy);
      return copy;
    });
  }

  async archive(id: string) {
    return this.store.mutate((data) => {
      const workflow = data.workflows.find((item) => item.id === id);
      if (!workflow) throw new Error(`Workflow not found: ${id}`);
      workflow.status = "archived";
      workflow.dslVersion += 1;
      workflow.updatedAt = nowIso();
      return normalizeWorkflowRecord(workflow);
    });
  }

  async deleteWorkflow(id: string) {
    return this.store.mutate((data) => {
      const existed = data.workflows.some((item) => item.id === id);
      if (!existed) throw new Error(`Workflow not found: ${id}`);
      data.workflows = data.workflows.filter((item) => item.id !== id);
      data.versions = data.versions.filter((item) => item.workflowId !== id);
      data.runs = data.runs.filter((item) => item.workflowId !== id);
      const runIds = new Set(data.runs.map((item) => item.id));
      data.runNodes = data.runNodes.filter((item) => runIds.has(item.runId));
      data.events = data.events.filter((item) => runIds.has(item.runId));
      return { ok: true };
    });
  }

  async validateGraph(graph: UiWorkflowGraph): Promise<WorkflowValidationResult> {
    const now = nowIso();
    return validateWorkflowDsl(compileWorkflowDsl({
      id: graph.id,
      dslVersion: 1,
      name: graph.name,
      description: "",
      status: "draft",
      draftGraphJson: normalizeUiGraph(graph),
      createdAt: now,
      updatedAt: now
    }));
  }

  async validateDraft(id: string): Promise<WorkflowValidationResult> {
    const workflow = await this.getWorkflow(id);
    return validateWorkflowDsl(compileWorkflowDsl(workflow));
  }

  async publish(id: string): Promise<WorkflowVersionRecord> {
    return this.store.mutate((data) => {
      const workflow = data.workflows.find((item) => item.id === id);
      if (!workflow) throw new Error(`Workflow not found: ${id}`);
      const latest = data.versions.filter((item) => item.workflowId === id).sort((a, b) => b.version - a.version)[0];
      const currentDsl = compileWorkflowDsl(normalizeWorkflowRecord(workflow));
      if (latest && stableJson(latest.dslJson) === stableJson(currentDsl)) return latest;
      const publishedAt = nowIso();
      const published: WorkflowRecord = {
        ...normalizeWorkflowRecord(workflow),
        status: "published",
        dslVersion: workflow.dslVersion + 1,
        updatedAt: publishedAt
      };
      const dsl = compileWorkflowDsl(published);
      const validation = validateWorkflowDsl(dsl);
      if (!validation.ok) throw new Error(validation.errors.join("\n"));
      const version: WorkflowVersionRecord = {
        id: createId("wfv"),
        workflowId: id,
        version: dsl.version,
        dslJson: dsl,
        validationJson: validation,
        createdAt: publishedAt
      };
      data.versions.push(version);
      Object.assign(workflow, published);
      return version;
    });
  }

  async listVersions(workflowId: string) {
    const data = await this.store.load();
    return data.versions.filter((item) => item.workflowId === workflowId).map(normalizeWorkflowVersion).sort((a, b) => b.version - a.version);
  }

  async getVersion(id: string) {
    const data = await this.store.load();
    const version = data.versions.find((item) => item.id === id);
    if (!version) throw new Error(`Workflow version not found: ${id}`);
    return normalizeWorkflowVersion(version);
  }

  async getRunnableVersion(id: string) {
    const workflow = await this.getWorkflow(id);
    const versions = await this.listVersions(id);
    const latest = versions[0];
    if (!latest) throw new Error("WORKFLOW_DSL_NOT_PUBLISHED: Publish or import a published DSL before running.");
    const currentDsl = compileWorkflowDsl(workflow);
    if (latest.version !== currentDsl.version || stableJson(latest.dslJson) !== stableJson(currentDsl)) {
      throw new Error(`WORKFLOW_DSL_VERSION_CONFLICT: database version ${latest.version} does not match DSL version ${currentDsl.version}. Publish the current DSL or delete the database workflow and import it again.`);
    }
    return latest;
  }

  async exportDsl(id: string) {
    return compileWorkflowDsl(await this.getWorkflow(id));
  }

  async importDsl(file: WorkflowDsl) {
    return this.store.mutate((data) => {
      const validation = validateWorkflowDsl(file);
      if (!validation.ok) throw new Error(validation.errors.join("\n"));
      const dsl = structuredClone(file);
      const existing = data.workflows.find((item) => item.id === dsl.id);
      if (existing) {
        const databaseDsl = compileWorkflowDsl(normalizeWorkflowRecord(existing));
        if (stableJson(databaseDsl) === stableJson(dsl)) return normalizeWorkflowRecord(existing);
        throw new Error(`WORKFLOW_DSL_VERSION_CONFLICT: database version ${databaseDsl.version} does not match imported DSL version ${dsl.version}. Delete the existing workflow before importing this DSL.`);
      }
      const graph = structuredClone(graphFromWorkflowDsl(dsl));
      const workflow: WorkflowRecord = {
        id: dsl.id,
        dslVersion: dsl.version,
        name: graph.name,
        description: dsl.description,
        status: dsl.status,
        draftGraphJson: graph,
        createdAt: dsl.createdAt,
        updatedAt: dsl.updatedAt
      };
      data.workflows.unshift(workflow);
      if (dsl.status === "published") {
        data.versions.push({
          id: createId("wfv"),
          workflowId: dsl.id,
          version: dsl.version,
          dslJson: dsl,
          validationJson: validation,
          createdAt: dsl.updatedAt
        });
      }
      return workflow;
    });
  }
}

export function validateWorkflowDsl(dsl: WorkflowDsl): WorkflowValidationResult {
  return validateWorkflowDslStrict(dsl);
}

function normalizeWorkflowRecord(workflow: WorkflowRecord): WorkflowRecord {
  return { ...workflow, draftGraphJson: normalizeGraphContracts(workflow.draftGraphJson) };
}

function normalizeWorkflowVersion(version: WorkflowVersionRecord): WorkflowVersionRecord {
  const dslJson = normalizeDslContracts(version.dslJson);
  return { ...version, dslJson, validationJson: validateWorkflowDsl(dslJson) };
}

function normalizeDslContracts(dsl: WorkflowDsl): WorkflowDsl {
  const graph = normalizeGraphContracts(graphFromWorkflowDsl(dsl));
  return { ...dsl, nodes: graph.nodes, edges: graph.edges };
}

function normalizeGraphContracts(graph: UiWorkflowGraph): UiWorkflowGraph {
  const next = structuredClone(graph);
  for (const node of next.nodes ?? []) {
    if (node.type === "start") {
      node.io.inputSchema = stripSchemaProperty(node.io.inputSchema, "folder");
      node.io.outputSchema = stripSchemaProperty(node.io.outputSchema, "folder");
      node.io.bindings = node.io.bindings.filter((binding) => binding.target !== "/folder" && !binding.target.startsWith("/folder/"));
    }
    if (node.type === "agent") {
      node.io = normalizeAgentInputContract(node.io);
      node.io.outputSchema = agentBusinessOutputSchema(node.io.outputSchema, node.config);
    }
  }
  return next;
}

function stripSchemaProperty(schema: JsonSchema, property: string): JsonSchema {
  const next = structuredClone(schema);
  if (next.properties && typeof next.properties === "object" && !Array.isArray(next.properties)) delete (next.properties as Record<string, unknown>)[property];
  if (Array.isArray(next.required)) next.required = next.required.map(String).filter((name) => name !== property);
  return next;
}

function agentBusinessOutputSchema(schema: JsonSchema, config: Record<string, unknown>): JsonSchema {
  if (String((config.result as Record<string, unknown> | undefined)?.mode ?? "structuredRequired") === "textOnly") return { type: "string" };
  const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
    ? schema.properties as Record<string, unknown>
    : undefined;
  const result = properties?.result;
  const legacyEnvelope = properties && "status" in properties && "summary" in properties && result && typeof result === "object" && !Array.isArray(result);
  return legacyEnvelope ? structuredClone(result as JsonSchema) : schema;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function normalizeUiGraph(graph: UiWorkflowGraph): UiWorkflowGraph {
  const definitions = createDefaultNodeDefinitions();
  const nodes = (graph.nodes ?? []).filter(isSupportedNodeDraft).map((node) => normalizeUiNode(node, definitions));
  if (!nodes.some((node) => node.type === "start")) {
    const start = createDefaultWorkflowGraph().nodes[0];
    nodes.unshift(start);
  }
  const nodeIds = new Set(nodes.map((node) => node.id));
  return {
    id: String(graph.id || createId("wf")),
    name: String(graph.name || "Untitled workflow"),
    state: graph.state,
    settings: {
      maxConcurrency: Number(graph.settings?.maxConcurrency ?? 2),
      defaultTimeoutSec: Number(graph.settings?.defaultTimeoutSec ?? 600),
      workspaceMode: graph.settings?.workspaceMode ?? "isolatedPerRun"
    },
    nodes,
    edges: (graph.edges ?? []).map(normalizeEdge).filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to))
  };
}

function normalizeUiNode(node: WorkflowNodeDraft, definitions: NodeDefinitionPort = createDefaultNodeDefinitions()): UiWorkflowGraph["nodes"][number] {
  const normalized = definitions.normalize({
    id: String(node.id),
    type: node.type,
    name: String(node.name || labelForNodeType(node.type)),
    config: node.config ?? {},
    io: node.io,
    timeoutSec: node.timeoutSec,
    retry: node.retry
  });
  const io = normalized.type === "start" ? {
    ...normalized.io,
    inputSchema: stripSchemaProperty(normalized.io.inputSchema, "folder"),
    outputSchema: stripSchemaProperty(normalized.io.outputSchema, "folder"),
    bindings: normalized.io.bindings.filter((binding) => binding.target !== "/folder" && !binding.target.startsWith("/folder/"))
  } : normalized.type === "agent" ? {
    ...normalizeAgentInputContract(normalized.io),
    outputSchema: agentBusinessOutputSchema(normalized.io.outputSchema, normalized.config)
  } : normalized.io;
  return {
    ...normalized,
    io,
    x: Number(node.x ?? 0),
    y: Number(node.y ?? 0)
  };
}

function normalizeAgentInputContract(io: NodeIoContract): NodeIoContract {
  const defaults = agentInputSchema();
  const defaultProperties = defaults.properties as Record<string, unknown>;
  const addedProperties = Object.fromEntries(["systemPrompt", "skills", "mcp"].map((name) => [name, defaultProperties[name]]));
  const existingProperties = io.inputSchema.properties && typeof io.inputSchema.properties === "object" && !Array.isArray(io.inputSchema.properties)
    ? io.inputSchema.properties as Record<string, unknown>
    : {};
  const properties = Object.fromEntries(Object.entries(existingProperties).filter(([name]) => name !== "metadata"));
  const bindings = io.bindings.filter((binding) => binding.target !== "/metadata" && !binding.target.startsWith("/metadata/"));
  for (const binding of agentDefaultBindings().filter((item) => item.target !== "/prompt")) {
    if (!bindings.some((item) => item.target === binding.target)) bindings.push(binding);
  }
  return {
    ...io,
    inputSchema: {
      ...io.inputSchema,
      type: "object",
      properties: { ...addedProperties, ...properties },
      required: Array.isArray(io.inputSchema.required) ? io.inputSchema.required.map(String).filter((name) => name !== "metadata") : io.inputSchema.required,
      additionalProperties: false
    },
    bindings
  };
}

function normalizeEdge(edge: WorkflowEdgeDraft): WorkflowEdge {
  return {
    id: String(edge.id || createId("edge")),
    from: String(edge.from),
    to: String(edge.to),
    outlet: String(edge.outlet || "default")
  };
}

function isSupportedNodeDraft(node: WorkflowNodeDraft): node is WorkflowNodeDraft {
  return ["start", "agent", "shell", "if", "parallel", "join", "loop", "approval", "report", "verify"].includes(String(node.type));
}

function findWorkflow(workflows: WorkflowRecord[], workflowId: string) {
  const workflow = workflows.find((item) => item.id === workflowId);
  if (!workflow) throw new Error(`Workflow not found: ${workflowId}`);
  return workflow;
}

function ensureNodeExists(graph: UiWorkflowGraph, nodeId: string) {
  if (!graph.nodes.some((node) => node.id === nodeId)) throw new Error(`Node not found: ${nodeId}`);
}

function labelForNodeType(type: WorkflowNode["type"]) {
  return type.charAt(0).toUpperCase() + type.slice(1);
}

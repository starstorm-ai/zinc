import type { UiWorkflowGraph, WorkflowDsl, WorkflowEdge, WorkflowNode, WorkflowRecord, WorkflowValidationResult, WorkflowVersionRecord } from "../../shared/types";
import { createId, nowIso } from "../util/id";
import { createDefaultWorkflowGraph } from "./default-workflow";
import type { StorePort } from "../ports";
import { validateWorkflowDslStrict } from "./workflow-validator";

export interface CreateWorkflowInput {
  name?: string;
  description?: string;
  graph?: UiWorkflowGraph;
}

export type WorkflowNodeDraft = Omit<WorkflowNode, "config"> & { config?: Record<string, unknown>; x?: number; y?: number };
export type WorkflowEdgeDraft = Omit<WorkflowEdge, "id"> & { id?: string };

export interface WorkflowExportFile {
  workflow: WorkflowRecord;
  versions: WorkflowVersionRecord[];
}

export class WorkflowService {
  constructor(private readonly store: StorePort) {}

  async ensureSeed() {
    await this.store.mutate((data) => {
      data.workflows = data.workflows.map(normalizeWorkflowRecord);
    });
  }

  async createDraft(input: CreateWorkflowInput = {}) {
    return this.store.mutate((data) => {
      const now = nowIso();
      const graph = structuredClone(input.graph ?? createDefaultWorkflowGraph());
      graph.id = createId("wf");
      graph.name = input.name?.trim() || graph.name || "Untitled workflow";
      const workflow: WorkflowRecord = {
        id: graph.id,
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
      workflow.name = normalizedGraph.name;
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.draftGraphJson = normalizedGraph;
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
    return validateWorkflowDsl(compileUiGraphToDsl(graph));
  }

  async validateDraft(id: string): Promise<WorkflowValidationResult> {
    const workflow = await this.getWorkflow(id);
    return this.validateGraph(workflow.draftGraphJson);
  }

  async publish(id: string): Promise<WorkflowVersionRecord> {
    return this.store.mutate((data) => {
      const workflow = data.workflows.find((item) => item.id === id);
      if (!workflow) throw new Error(`Workflow not found: ${id}`);
      const dsl = compileUiGraphToDsl(workflow.draftGraphJson);
      const validation = validateWorkflowDsl(dsl);
      if (!validation.ok) throw new Error(validation.errors.join("\n"));
      const versionCount = data.versions.filter((item) => item.workflowId === id).length;
      const version: WorkflowVersionRecord = {
        id: createId("wfv"),
        workflowId: id,
        version: versionCount + 1,
        graphJson: workflow.draftGraphJson,
        dslJson: dsl,
        validationJson: validation,
        createdAt: nowIso()
      };
      data.versions.push(version);
      workflow.status = "published";
      workflow.updatedAt = nowIso();
      return version;
    });
  }

  async listVersions(workflowId: string) {
    const data = await this.store.load();
    return data.versions.filter((item) => item.workflowId === workflowId).sort((a, b) => b.version - a.version);
  }

  async getVersion(id: string) {
    const data = await this.store.load();
    const version = data.versions.find((item) => item.id === id);
    if (!version) throw new Error(`Workflow version not found: ${id}`);
    return version;
  }

  async exportWorkflow(id: string): Promise<WorkflowExportFile> {
    const workflow = await this.getWorkflow(id);
    const versions = await this.listVersions(id);
    return { workflow, versions };
  }

  async importWorkflow(file: WorkflowExportFile | WorkflowRecord | UiWorkflowGraph) {
    return this.store.mutate((data) => {
      const source = "workflow" in file ? file.workflow : "draftGraphJson" in file ? file : undefined;
      const graph = structuredClone(source?.draftGraphJson ?? (file as UiWorkflowGraph));
      const now = nowIso();
      graph.id = createId("wf");
      graph.name = graph.name || source?.name || "Imported workflow";
      const workflow: WorkflowRecord = {
        id: graph.id,
        name: graph.name,
        description: source?.description ?? "Imported workflow",
        status: "draft",
        draftGraphJson: graph,
        createdAt: now,
        updatedAt: now
      };
      data.workflows.unshift(workflow);
      return workflow;
    });
  }
}

export function compileUiGraphToDsl(graph: UiWorkflowGraph): WorkflowDsl {
  const normalized = normalizeUiGraph(graph);
  return {
    schemaVersion: "0.2",
    id: normalized.id,
    name: normalized.name,
    inputs: normalized.inputs,
    settings: normalized.settings,
    nodes: normalized.nodes.map(({ x: _x, y: _y, ...node }) => node),
    edges: normalized.edges
  };
}

export function validateWorkflowDsl(dsl: WorkflowDsl): WorkflowValidationResult {
  return validateWorkflowDslStrict(dsl);
}

function normalizeWorkflowRecord(workflow: WorkflowRecord): WorkflowRecord {
  return {
    ...workflow,
    status: workflow.status ?? "draft",
    draftGraphJson: normalizeUiGraph(workflow.draftGraphJson)
  };
}

function normalizeUiGraph(graph: UiWorkflowGraph): UiWorkflowGraph {
  const nodes = (graph.nodes ?? []).filter(isSupportedNodeDraft).map(normalizeUiNode);
  if (!nodes.some((node) => node.type === "start")) {
    nodes.unshift({ id: "start", type: "start", name: "Start", config: { mode: "manual" }, x: 80, y: 180 });
  }
  const nodeIds = new Set(nodes.map((node) => node.id));
  return {
    id: String(graph.id || createId("wf")),
    name: String(graph.name || "Untitled workflow"),
    inputs: graph.inputs ?? {},
    settings: {
      maxConcurrency: Number(graph.settings?.maxConcurrency ?? 2),
      defaultTimeoutSec: Number(graph.settings?.defaultTimeoutSec ?? 600),
      workspaceMode: graph.settings?.workspaceMode ?? "isolatedPerRun"
    },
    nodes,
    edges: (graph.edges ?? []).map(normalizeEdge).filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to))
  };
}

function normalizeUiNode(node: WorkflowNodeDraft): UiWorkflowGraph["nodes"][number] {
  return {
    id: String(node.id),
    type: node.type,
    name: String(node.name || labelForNodeType(node.type)),
    config: normalizeNodeConfig(node.type, node.config ?? {}),
    timeoutSec: node.timeoutSec,
    retry: node.retry,
    x: Number(node.x ?? 0),
    y: Number(node.y ?? 0)
  };
}

function normalizeNodeConfig(type: WorkflowNode["type"], config: Record<string, unknown>) {
  if (type === "agent") {
    const prompt = typeof config.prompt === "string" ? { template: config.prompt } : ((config.prompt as Record<string, unknown> | undefined) ?? {});
    const result = (config.result as Record<string, unknown> | undefined) ?? {};
    const evidence = (result.evidence as Record<string, unknown> | undefined) ?? {};
    return {
      executionMode: config.executionMode ?? "oneshot",
      ...config,
      prompt,
      result: {
        submission: "optional",
        maxBytes: 256000,
        allowRevisions: true,
        ...result,
        evidence: { artifacts: true, metrics: true, issues: true, ...evidence }
      }
    };
  }
  if (type === "shell" || type === "verify") {
    return {
      shell: { kind: "bash", ...((config.shell as Record<string, unknown> | undefined) ?? {}) },
      cwdStrategy: config.cwdStrategy ?? "workspaceRoot",
      ...config
    };
  }
  if (type === "if") return { expression: "true", ...config };
  if (type === "loop") return { condition: "false", maxIterations: 1, onLimit: "fail", ...config };
  if (type === "parallel") return { maxConcurrency: 2, failPolicy: "waitAll", ...config };
  if (type === "join") return { waitFor: "all", ...config };
  if (type === "approval") return { options: ["approved", "rejected"], ...config };
  return config;
}

function normalizeEdge(edge: WorkflowEdgeDraft): WorkflowEdge {
  return {
    id: String(edge.id || createId("edge")),
    from: String(edge.from),
    to: String(edge.to),
    outlet: edge.outlet || "default"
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

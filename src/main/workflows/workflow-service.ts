import type { UiWorkflowGraph, WorkflowDsl, WorkflowRecord, WorkflowValidationResult, WorkflowVersionRecord } from "../../shared/types";
import { createId, nowIso } from "../util/id";
import { createDefaultWorkflowGraph } from "./default-workflow";
import type { StorePort } from "../ports";
import { validateWorkflowDslStrict } from "./workflow-validator";

export interface CreateWorkflowInput {
  name?: string;
  description?: string;
  graph?: UiWorkflowGraph;
}

export interface WorkflowExportFile {
  workflow: WorkflowRecord;
  versions: WorkflowVersionRecord[];
}

export class WorkflowService {
  constructor(private readonly store: StorePort) {}

  async ensureSeed() {
    await this.store.mutate((data) => {
      data.workflows = data.workflows.map(normalizeWorkflowRecord);
      if (data.workflows.length > 0) return;
      const now = nowIso();
      const graph = createDefaultWorkflowGraph();
      data.workflows.push({
        id: graph.id,
        name: graph.name,
        description: "Built-in executable workflow for the Electron prototype.",
        status: "draft",
        draftGraphJson: graph,
        createdAt: now,
        updatedAt: now
      });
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
      workflow.name = graph.name;
      workflow.status = workflow.status === "archived" ? "archived" : "draft";
      workflow.draftGraphJson = graph;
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
  return {
    schemaVersion: "0.1",
    id: graph.id,
    name: graph.name,
    inputs: graph.inputs,
    settings: graph.settings,
    nodes: graph.nodes.map(({ x: _x, y: _y, ...node }) => node),
    edges: graph.edges
  };
}

export function validateWorkflowDsl(dsl: WorkflowDsl): WorkflowValidationResult {
  return validateWorkflowDslStrict(dsl);
}

function normalizeWorkflowRecord(workflow: WorkflowRecord): WorkflowRecord {
  return {
    ...workflow,
    status: workflow.status ?? "draft"
  };
}

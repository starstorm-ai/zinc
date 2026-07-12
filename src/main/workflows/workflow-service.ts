import type { UiWorkflowGraph, WorkflowDsl, WorkflowRecord, WorkflowValidationResult, WorkflowVersionRecord } from "../../shared/types";
import { createId, nowIso } from "../util/id";
import { createDefaultWorkflowGraph } from "./default-workflow";
import type { JsonStore } from "../store/json-store";

export class WorkflowService {
  constructor(private readonly store: JsonStore) {}

  async ensureSeed() {
    await this.store.mutate((data) => {
      if (data.workflows.length > 0) return;
      const now = nowIso();
      const graph = createDefaultWorkflowGraph();
      data.workflows.push({
        id: graph.id,
        name: graph.name,
        description: "Built-in executable workflow for the Electron prototype.",
        draftGraphJson: graph,
        createdAt: now,
        updatedAt: now
      });
    });
  }

  async listWorkflows() {
    const data = await this.store.load();
    return data.workflows;
  }

  async getWorkflow(id: string) {
    const data = await this.store.load();
    const workflow = data.workflows.find((item) => item.id === id);
    if (!workflow) throw new Error(`Workflow not found: ${id}`);
    return workflow;
  }

  async updateDraft(id: string, graph: UiWorkflowGraph) {
    return this.store.mutate((data) => {
      const workflow = data.workflows.find((item) => item.id === id);
      if (!workflow) throw new Error(`Workflow not found: ${id}`);
      workflow.name = graph.name;
      workflow.draftGraphJson = graph;
      workflow.updatedAt = nowIso();
      return workflow;
    });
  }

  async validateGraph(graph: UiWorkflowGraph): Promise<WorkflowValidationResult> {
    return validateWorkflowDsl(compileUiGraphToDsl(graph));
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
      return version;
    });
  }

  async getVersion(id: string) {
    const data = await this.store.load();
    const version = data.versions.find((item) => item.id === id);
    if (!version) throw new Error(`Workflow version not found: ${id}`);
    return version;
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
  const errors: string[] = [];
  const warnings: string[] = [];
  const nodeIds = new Set<string>();
  for (const node of dsl.nodes) {
    if (nodeIds.has(node.id)) errors.push(`Duplicate node id: ${node.id}`);
    nodeIds.add(node.id);
    if (node.type === "agent") {
      if (!node.config.agentProfileId) errors.push(`${node.id}: agentProfileId is required`);
      const prompt = node.config.prompt as { template?: string } | undefined;
      if (!prompt?.template) errors.push(`${node.id}: prompt.template is required`);
    }
    if ((node.type === "shell" || node.type === "verify") && !(node.config.command as { command?: string } | undefined)?.command) {
      errors.push(`${node.id}: shell command is required`);
    }
    if (node.type === "loop") {
      const maxIterations = Number(node.config.maxIterations ?? 0);
      if (!maxIterations) errors.push(`${node.id}: loop requires maxIterations`);
      if (!node.config.condition) errors.push(`${node.id}: loop requires condition`);
    }
    if (node.type === "parallel" && dsl.edges.filter((edge) => edge.from === node.id).length < 2) {
      warnings.push(`${node.id}: parallel nodes are most useful with two or more outgoing branches`);
    }
    if (node.type === "join" && dsl.edges.filter((edge) => edge.to === node.id).length < 2) {
      warnings.push(`${node.id}: join nodes are most useful with two or more incoming branches`);
    }
  }
  const startNodes = dsl.nodes.filter((node) => node.type === "start");
  if (startNodes.length !== 1) errors.push("Workflow must have exactly one start node");
  for (const edge of dsl.edges) {
    if (!nodeIds.has(edge.from)) errors.push(`Edge ${edge.id} has unknown from node ${edge.from}`);
    if (!nodeIds.has(edge.to)) errors.push(`Edge ${edge.id} has unknown to node ${edge.to}`);
  }
  for (const node of dsl.nodes.filter((item) => item.type === "if")) {
    const outlets = dsl.edges.filter((edge) => edge.from === node.id).map((edge) => edge.outlet);
    if (!outlets.includes("true") || !outlets.includes("false")) errors.push(`${node.id}: if node requires true and false outlets`);
  }
  if (dsl.settings.workspaceMode === "shared" && dsl.nodes.some((node) => node.type === "parallel")) {
    warnings.push("Parallel workflows should use isolatedPerBranch workspaces.");
  }
  return { ok: errors.length === 0, errors, warnings };
}

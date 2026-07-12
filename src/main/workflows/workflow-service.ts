import type { UiWorkflowGraph, WorkflowDsl, WorkflowRecord, WorkflowValidationResult, WorkflowVersionRecord } from "../../shared/types";
import { createId, nowIso } from "../util/id";
import { createDefaultWorkflowGraph } from "./default-workflow";
import type { StorePort } from "../ports";
import { validateWorkflowDslStrict } from "./workflow-validator";

export class WorkflowService {
  constructor(private readonly store: StorePort) {}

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
  return validateWorkflowDslStrict(dsl);
}

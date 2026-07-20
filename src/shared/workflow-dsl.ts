import type { JsonSchema, WorkflowDsl, WorkflowRecord } from "./types";

/** Compile the editable graph into the canonical execution contract. */
export function compileWorkflowDsl(workflow: WorkflowRecord): WorkflowDsl {
  const graph = workflow.draftGraphJson;
  return {
    schemaVersion: "0.3",
    version: workflow.dslVersion,
    id: graph.id,
    name: graph.name,
    description: workflow.description ?? "",
    status: workflow.status,
    createdAt: workflow.createdAt,
    updatedAt: workflow.updatedAt,
    ...(graph.state ? { state: graph.state } : {}),
    settings: graph.settings,
    nodes: graph.nodes,
    edges: graph.edges
  };
}

export function graphFromWorkflowDsl(dsl: WorkflowDsl) {
  return {
    id: dsl.id,
    name: dsl.name,
    state: dsl.state,
    settings: dsl.settings,
    nodes: dsl.nodes,
    edges: dsl.edges
  };
}

/** Return a property schema from an object schema. */
export function schemaProperty(schema: JsonSchema, property: string): JsonSchema | undefined {
  const properties = isRecord(schema.properties) ? schema.properties : undefined;
  const value = properties?.[property];
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

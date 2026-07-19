import type { JsonSchema, UiWorkflowGraph, WorkflowDsl } from "./types";

/** Compile the editable graph into the canonical execution contract. */
export function compileWorkflowGraph(graph: UiWorkflowGraph): WorkflowDsl {
  return {
    schemaVersion: "0.3",
    id: graph.id,
    name: graph.name,
    state: graph.state,
    settings: graph.settings,
    nodes: graph.nodes.map(({ x: _x, y: _y, ...node }) => node),
    edges: graph.edges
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

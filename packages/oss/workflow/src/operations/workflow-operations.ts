import { DomainError } from "@any-harness/core";
import type { NodeIoContract, WorkflowNodeSpec } from "@any-harness/node-schema";
import type { EditableWorkflowGraph, WorkflowEdgeSpec } from "../model/workflow";

export type WorkflowNodeOperationInput = Omit<WorkflowNodeSpec, "kindVersion" | "config" | "io"> & {
  kindVersion?: number;
  config?: Record<string, unknown>;
  io?: NodeIoContract;
  x?: number;
  y?: number;
};

export type WorkflowEdgeOperationInput = Omit<WorkflowEdgeSpec, "id" | "outlet"> & {
  id?: string;
  outlet?: string;
};

export type WorkflowOperation =
  | { type: "node.add"; node: WorkflowNodeOperationInput }
  | { type: "node.update"; nodeId: string; patch: Partial<WorkflowNodeOperationInput> }
  | { type: "node.remove"; nodeId: string }
  | { type: "edge.add"; edge: WorkflowEdgeOperationInput }
  | { type: "edge.update"; edgeId: string; patch: Partial<WorkflowEdgeOperationInput> }
  | { type: "edge.remove"; edgeId: string }
  | { type: "layout.update"; nodeId: string; x: number; y: number }
  | { type: "settings.update"; patch: Partial<EditableWorkflowGraph["settings"]> }
  | { type: "definition.update"; patch: { name?: string } }
  | { type: "graph.replace"; graph: EditableWorkflowGraph };

/** Applies authoring operations without I/O, revision changes, normalization, or validation. */
export function applyWorkflowOperations(
  source: EditableWorkflowGraph,
  operations: readonly WorkflowOperation[],
  createId: (prefix: string) => string,
): EditableWorkflowGraph {
  let graph = structuredClone(source);
  for (const operation of operations) {
    if (operation.type === "graph.replace") {
      graph = { ...structuredClone(operation.graph), id: source.id };
      continue;
    }
    if (operation.type === "node.add") {
      if (graph.nodes.some((node) => node.id === operation.node.id)) conflict("NODE_ALREADY_EXISTS", operation.node.id);
      graph.nodes.push({ ...structuredClone(operation.node), x: operation.node.x ?? 0, y: operation.node.y ?? 0 } as EditableWorkflowGraph["nodes"][number]);
      continue;
    }
    if (operation.type === "node.update") {
      const index = graph.nodes.findIndex((node) => node.id === operation.nodeId);
      if (index < 0) conflict("NODE_NOT_FOUND", operation.nodeId);
      const nextId = operation.patch.id ?? operation.nodeId;
      if (nextId !== operation.nodeId && graph.nodes.some((node) => node.id === nextId)) conflict("NODE_ALREADY_EXISTS", nextId);
      graph.nodes[index] = { ...graph.nodes[index], ...structuredClone(operation.patch), id: nextId };
      if (nextId !== operation.nodeId) {
        graph.edges = graph.edges.map((edge) => ({
          ...edge,
          from: edge.from === operation.nodeId ? nextId : edge.from,
          to: edge.to === operation.nodeId ? nextId : edge.to,
        }));
      }
      continue;
    }
    if (operation.type === "node.remove") {
      if (!graph.nodes.some((node) => node.id === operation.nodeId)) conflict("NODE_NOT_FOUND", operation.nodeId);
      graph.nodes = graph.nodes.filter((node) => node.id !== operation.nodeId);
      graph.edges = graph.edges.filter((edge) => edge.from !== operation.nodeId && edge.to !== operation.nodeId);
      continue;
    }
    if (operation.type === "edge.add") {
      requireNode(graph, operation.edge.from);
      requireNode(graph, operation.edge.to);
      const edge = { ...structuredClone(operation.edge), id: operation.edge.id ?? createId("edge"), outlet: operation.edge.outlet ?? "default" };
      if (graph.edges.some((candidate) => candidate.id === edge.id)) conflict("EDGE_ALREADY_EXISTS", edge.id);
      graph.edges.push(edge);
      continue;
    }
    if (operation.type === "edge.update") {
      const index = graph.edges.findIndex((edge) => edge.id === operation.edgeId);
      if (index < 0) conflict("EDGE_NOT_FOUND", operation.edgeId);
      const edge = { ...graph.edges[index], ...structuredClone(operation.patch) };
      requireNode(graph, edge.from);
      requireNode(graph, edge.to);
      if (edge.id !== operation.edgeId && graph.edges.some((candidate) => candidate.id === edge.id)) conflict("EDGE_ALREADY_EXISTS", edge.id);
      graph.edges[index] = edge;
      continue;
    }
    if (operation.type === "edge.remove") {
      if (!graph.edges.some((edge) => edge.id === operation.edgeId)) conflict("EDGE_NOT_FOUND", operation.edgeId);
      graph.edges = graph.edges.filter((edge) => edge.id !== operation.edgeId);
      continue;
    }
    if (operation.type === "layout.update") {
      const node = graph.nodes.find((candidate) => candidate.id === operation.nodeId);
      if (!node) conflict("NODE_NOT_FOUND", operation.nodeId);
      node.x = operation.x;
      node.y = operation.y;
      continue;
    }
    if (operation.type === "settings.update") {
      graph.settings = { ...graph.settings, ...structuredClone(operation.patch) };
      continue;
    }
    graph.name = operation.patch.name?.trim() || graph.name;
  }
  return graph;
}

function requireNode(graph: EditableWorkflowGraph, nodeId: string): void {
  if (!graph.nodes.some((node) => node.id === nodeId)) conflict("NODE_NOT_FOUND", nodeId);
}

function conflict(code: string, id: string): never {
  throw new DomainError(code, `${code}: ${id}`);
}

import { canonicalJson } from "@any-harness/core";
import { BUILTIN_NODE_KINDS, createDefaultNodeDefinitions, type NodeDefinitionRegistryPort, type WorkflowNodeSpec } from "@any-harness/node-schema";
import type {
  CompiledWorkflow,
  EditableWorkflowGraph,
  WorkflowDocument,
  WorkflowRecord,
} from "../model/workflow";
import { WORKFLOW_SCHEMA_VERSION } from "../model/workflow";

export function compileWorkflow(document: WorkflowDocument, definitions: NodeDefinitionRegistryPort = createDefaultNodeDefinitions()): CompiledWorkflow {
  const definition = document.definition;
  const compiled: Omit<CompiledWorkflow, "contentHash"> = {
    schemaVersion: WORKFLOW_SCHEMA_VERSION,
    revision: definition.revision,
    id: definition.id,
    name: definition.name,
    description: definition.description ?? "",
    ...(definition.state ? { state: structuredClone(definition.state) } : {}),
    settings: structuredClone(definition.settings),
    nodes: definition.nodes.map((node) => normalizeCompiledNode(node, definitions)),
    edges: structuredClone(definition.edges),
    requiredCapabilities: [...new Set(definition.nodes.flatMap((node) =>
      definitions.get(node.kind).requiredCapabilities(node.config)
    ))].sort(),
  };
  return { ...compiled, contentHash: stableContentHash(compiled) };
}

function normalizeCompiledNode(node: WorkflowNodeSpec, definitions: NodeDefinitionRegistryPort): WorkflowNodeSpec {
  const compiled = structuredClone(node);
  if (compiled.kind !== BUILTIN_NODE_KINDS.agent) return compiled;
  const defaultInputSchema = definitions.get(compiled.kind).inputSchema(compiled.config);
  const required = Array.isArray(compiled.io.inputSchema.required)
    ? compiled.io.inputSchema.required.map(String).filter((name) => name !== "prompt")
    : compiled.io.inputSchema.required;
  compiled.io.inputSchema = {
    ...compiled.io.inputSchema,
    required,
    anyOf: defaultInputSchema.anyOf,
  };
  return compiled;
}

export function editableGraphFromDocument(document: WorkflowDocument): EditableWorkflowGraph {
  const layout = document.layout?.nodes ?? {};
  return {
    id: document.definition.id,
    name: document.definition.name,
    nodes: document.definition.nodes.map((node) => ({
      ...structuredClone(node),
      x: layout[node.id]?.x ?? 0,
      y: layout[node.id]?.y ?? 0,
    })),
    edges: structuredClone(document.definition.edges),
    ...(document.definition.state ? { state: structuredClone(document.definition.state) } : {}),
    settings: structuredClone(document.definition.settings),
  };
}

export function documentFromEditableGraph(
  graph: EditableWorkflowGraph,
  input: { revision: number; description?: string; createdAt: string; updatedAt: string },
): WorkflowDocument {
  return {
    schemaVersion: WORKFLOW_SCHEMA_VERSION,
    definition: {
      id: graph.id,
      revision: input.revision,
      name: graph.name,
      description: input.description,
      nodes: graph.nodes.map(({ x: _x, y: _y, ...node }) => structuredClone(node)),
      edges: structuredClone(graph.edges),
      ...(graph.state ? { state: structuredClone(graph.state) } : {}),
      settings: structuredClone(graph.settings),
    },
    layout: { nodes: Object.fromEntries(graph.nodes.map((node) => [node.id, { x: node.x, y: node.y }])) },
    metadata: { createdAt: input.createdAt, updatedAt: input.updatedAt },
  };
}

export function editableGraphFromRecord(record: WorkflowRecord): EditableWorkflowGraph {
  return editableGraphFromDocument(record.document);
}

function stableContentHash(value: unknown): string {
  const input = canonicalJson(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `wf-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

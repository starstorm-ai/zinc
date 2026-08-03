import { createDefaultNodeDefinitions, type NodeKind } from "@any-harness/node-schema";
import { createDefaultWorkflowGraph, type EditableWorkflowGraph } from "@any-harness/workflow";

export class WorkflowBuilder {
  private readonly definitions = createDefaultNodeDefinitions();
  private readonly graph: EditableWorkflowGraph = createDefaultWorkflowGraph();

  constructor() {
    this.graph.nodes = [];
    this.graph.edges = [];
  }

  named(name: string): this {
    this.graph.name = name;
    return this;
  }

  node(id: string, kind: NodeKind, config: Record<string, unknown> = {}): this {
    const definition = this.definitions.get(kind);
    const normalized = this.definitions.normalize({
      id,
      kind,
      kindVersion: definition.latestVersion,
      name: id,
      config,
    });
    this.graph.nodes.push({ ...normalized, x: this.graph.nodes.length * 180, y: 0 });
    return this;
  }

  connect(from: string, outlet: string, to: string): this {
    this.graph.edges.push({ id: `edge_${this.graph.edges.length + 1}`, from, to, outlet });
    return this;
  }

  build(): EditableWorkflowGraph {
    return structuredClone(this.graph);
  }
}

export function workflowBuilder(): WorkflowBuilder {
  return new WorkflowBuilder();
}

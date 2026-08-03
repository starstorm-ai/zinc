import type { AgentProfile } from "@any-harness/sdk/api";
import { BUILTIN_NODE_KINDS, createDefaultNodeDefinitions, type NodeIoContract, type NodeKind } from "@any-harness/node-schema";
import type { EditableWorkflowGraph } from "@any-harness/workflow";

export const fakeProfile: AgentProfile = {
  id: "fake-default",
  type: "fake",
  runtimeKind: "fake",
  name: "Fake Agent",
  commandPath: "fake",
  appServerArgs: [],
  defaultEnv: {},
  supportedModes: ["oneshot"],
};

export function workflowGraph(input: {
  id?: string;
  name?: string;
  nodes: Array<{ id: string; kind: NodeKind; name?: string; config?: Record<string, unknown>; io?: Partial<NodeIoContract>; timeoutMs?: number; retry?: { maxAttempts: number } }>;
  edges: Array<{ id?: string; from: string; to: string; outlet: string }>;
  state?: EditableWorkflowGraph["state"];
  maxConcurrency?: number;
}): EditableWorkflowGraph {
  const definitions = createDefaultNodeDefinitions();
  const nodes = input.nodes.map((draft, index) => {
    const definition = definitions.get(draft.kind);
    const normalized = definitions.normalize({
      id: draft.id,
      kind: draft.kind,
      kindVersion: definition.latestVersion,
      name: draft.name ?? draft.id,
      config: draft.config ?? {},
      timeout: draft.timeoutMs ? { durationMs: draft.timeoutMs } : undefined,
      retry: draft.retry,
      io: draft.io ? { ...definition.defaultIo(draft.config ?? {}), ...draft.io } : undefined,
    });
    return { ...normalized, x: index * 180, y: 0 };
  });
  return {
    id: input.id ?? "wf_test",
    name: input.name ?? "Test workflow",
    nodes,
    edges: input.edges.map((edge, index) => ({ id: edge.id ?? `edge_${index}`, ...edge })),
    state: input.state,
    settings: { maxConcurrency: input.maxConcurrency ?? 4, defaultTimeoutMs: 5_000, workspaceMode: "shared" },
  };
}

export { BUILTIN_NODE_KINDS };

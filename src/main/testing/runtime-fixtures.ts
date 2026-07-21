import type { AgentProfile, JsonSchema, NodeIoContract, UiWorkflowGraph, WorkflowNodeType } from "../../shared/types";
import { createDefaultNodeDefinitions } from "../nodes/core/node-definitions";
import { createEmptyStoreShape, type HarnessStoreShape } from "../store/json-store";

export function createMemoryStore(agentProfiles: AgentProfile[] = []) {
  const data: HarnessStoreShape = { ...createEmptyStoreShape(), agentProfiles };
  return {
    async load() { return data; },
    async mutate<T>(fn: (shape: HarnessStoreShape) => T | Promise<T>) { return fn(data); }
  };
}

export const fakeProfile: AgentProfile = {
  id: "fake-default", type: "fake", runtimeKind: "fake", name: "Fake Agent", commandPath: "fake",
  appServerArgs: [], defaultEnv: {}, supportedModes: ["oneshot"]
};

export function workflowGraph(input: {
  id?: string;
  name?: string;
  nodes: Array<{ id: string; type: WorkflowNodeType; name?: string; config?: Record<string, unknown>; io?: Partial<NodeIoContract>; timeoutSec?: number; retry?: { maxAttempts: number } }>;
  edges: Array<{ id?: string; from: string; to: string; outlet: string }>;
  state?: UiWorkflowGraph["state"];
  maxConcurrency?: number;
}): UiWorkflowGraph {
  const definitions = createDefaultNodeDefinitions();
  const nodes = input.nodes.map((draft, index) => {
    const normalized = definitions.normalize({
      id: draft.id, type: draft.type, name: draft.name ?? draft.id, config: draft.config ?? {},
      timeoutSec: draft.timeoutSec, retry: draft.retry,
      io: draft.io ? { ...definitions.get(draft.type).defaultIo(draft.config ?? {}), ...draft.io } : undefined
    });
    return { ...normalized, x: index * 180, y: 0 };
  });
  return {
    id: input.id ?? "wf_test", name: input.name ?? "Test workflow", nodes,
    edges: input.edges.map((edge, index) => ({ id: edge.id ?? `edge_${index}`, ...edge })),
    state: input.state,
    settings: { maxConcurrency: input.maxConcurrency ?? 4, defaultTimeoutSec: 5, workspaceMode: "shared" }
  };
}

export function startNode(inputSchema: JsonSchema = { type: "object", additionalProperties: true }) {
  return {
    id: "start", type: "start" as const, name: "Start",
    config: { trigger: "manual", output: { mode: "passthrough" } },
    io: { inputSchema, bindings: [], outputSchema: inputSchema }
  };
}

export async function waitFor(read: () => Promise<boolean>, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await read()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for test state.");
}

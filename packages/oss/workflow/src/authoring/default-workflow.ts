import { BUILTIN_NODE_KINDS, agentInputSchema } from "@any-harness/node-schema";
import type { EditableWorkflowGraph } from "../model/workflow";
import { DEFAULT_WORKFLOW_TIMEOUT_MS } from "../model/defaults";

export function createDefaultWorkflowGraph(): EditableWorkflowGraph {
  return {
    id: "wf_blank",
    name: "Untitled workflow",
    settings: {
      maxConcurrency: 2,
      defaultTimeoutMs: DEFAULT_WORKFLOW_TIMEOUT_MS,
      workspaceMode: "isolatedPerRun"
    },
    nodes: [{
      id: "agent",
      kind: BUILTIN_NODE_KINDS.agent,
      kindVersion: 1,
      name: "Agent node",
      config: {
        agentProfileId: "codex-default",
        executionMode: "oneshot",
        result: { mode: "structuredRequired" },
        permissions: { access: "full" }
      },
      io: {
        inputSchema: agentInputSchema(),
        bindings: [
          { target: "/systemPrompt", value: { kind: "literal", value: "" } },
          { target: "/skills", value: { kind: "literal", value: [] } },
          { target: "/mcp", value: { kind: "literal", value: {} } }
        ],
        outputSchema: {}
      },
      x: 80,
      y: 180
    }],
    edges: []
  };
}

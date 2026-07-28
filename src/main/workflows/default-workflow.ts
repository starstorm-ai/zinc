import type { UiWorkflowGraph } from "../../shared/types";
import { agentInputSchema } from "../nodes/core/node-definitions";

export function createDefaultWorkflowGraph(): UiWorkflowGraph {
  return {
    id: "wf_blank",
    name: "Untitled workflow",
    settings: {
      maxConcurrency: 2,
      defaultTimeoutSec: 60,
      workspaceMode: "isolatedPerRun"
    },
    nodes: [{
      id: "agent",
      type: "agent",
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

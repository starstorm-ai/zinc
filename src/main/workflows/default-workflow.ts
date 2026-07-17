import type { UiWorkflowGraph } from "../../shared/types";

export function createDefaultWorkflowGraph(): UiWorkflowGraph {
  const startSchema = {
    type: "object",
    properties: {
      task: { type: "string", title: "Task" },
      repoPath: { type: "string", title: "Project folder", default: process.cwd() }
    },
    required: ["task", "repoPath"],
    additionalProperties: false
  };
  return {
    id: "wf_blank",
    name: "Untitled workflow",
    settings: {
      maxConcurrency: 2,
      defaultTimeoutSec: 60,
      workspaceMode: "isolatedPerRun"
    },
    nodes: [{
      id: "start",
      type: "start",
      name: "Start",
      config: { trigger: "manual", inputSchema: startSchema, output: { mode: "passthrough" } },
      io: { inputSchema: startSchema, bindings: [], outputSchema: startSchema },
      x: 80,
      y: 180
    }],
    edges: []
  };
}

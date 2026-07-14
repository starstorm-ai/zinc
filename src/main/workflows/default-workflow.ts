import type { UiWorkflowGraph } from "../../shared/types";

export function createDefaultWorkflowGraph(): UiWorkflowGraph {
  return {
    id: "wf_blank",
    name: "Untitled workflow",
    inputs: {
      task: { type: "string", required: true, default: "" },
      repoPath: { type: "string", required: true, default: process.cwd() }
    },
    settings: {
      maxConcurrency: 2,
      defaultTimeoutSec: 60,
      workspaceMode: "isolatedPerRun"
    },
    nodes: [{ id: "start", type: "start", name: "Start", config: { mode: "manual" }, x: 80, y: 180 }],
    edges: []
  };
}

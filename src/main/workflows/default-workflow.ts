import type { UiWorkflowGraph } from "../../shared/types";

export function createDefaultWorkflowGraph(): UiWorkflowGraph {
  return {
    id: "wf_demo",
    name: "Test Fix Loop Demo",
    inputs: {
      task: { type: "string", required: true, default: "Add a retry guard and summarize the changed files" },
      repoPath: { type: "string", required: true, default: process.cwd() }
    },
    settings: {
      maxConcurrency: 2,
      defaultTimeoutSec: 60,
      workspaceMode: "isolatedPerRun"
    },
    nodes: [
      { id: "start", type: "start", name: "Start", config: {}, x: 60, y: 160 },
      {
        id: "plan",
        type: "agent",
        name: "Plan with Fake Agent",
        x: 260,
        y: 160,
        config: {
          agentProfileId: "fake-default",
          executionMode: "oneshot",
          prompt: { template: "Plan the task: {{ inputs.task }}", appendHarnessInstructions: true }
        }
      },
      {
        id: "verify",
        type: "verify",
        name: "Verify Workspace",
        x: 500,
        y: 160,
        config: {
          shell: { kind: "powershell" },
          command: { mode: "argv", command: "node", args: ["--version"] },
          success: { successExitCodes: [0], markVerificationStatus: true }
        }
      },
      {
        id: "approval",
        type: "approval",
        name: "Human Approval",
        x: 730,
        y: 160,
        config: { message: "Approve generated report?", options: ["approved", "rejected"] }
      },
      {
        id: "report",
        type: "report",
        name: "Markdown Report",
        x: 960,
        y: 160,
        config: { title: "Run Summary" }
      }
    ],
    edges: [
      { id: "e_start_plan", from: "start", to: "plan" },
      { id: "e_plan_verify", from: "plan", to: "verify" },
      { id: "e_verify_approval", from: "verify", to: "approval" },
      { id: "e_approval_report", from: "approval", to: "report" }
    ]
  };
}

import type { BuiltinNodeKind } from "@zinc/node-schema";

export interface NodeTemplate {
  kind: BuiltinNodeKind;
  name: string;
  description: string;
  config: Record<string, unknown>;
  disabled?: boolean;
}

export const nodeTemplates: NodeTemplate[] = [
  {
    kind: "zinc:agent",
    name: "Agent node",
    description: "Define role, model, instructions",
    config: {
      agentProfileId: "codex-default",
      executionMode: "oneshot",
      result: { mode: "structuredRequired" },
      permissions: { access: "full" },
    },
  },
  {
    kind: "zinc:shell",
    name: "Shell node",
    description: "Run a scoped command",
    config: {
      output: { maxOutputBytes: 256000, stripAnsi: true },
      successPolicy: { exitCodes: [0], failOnStderr: false },
      permissions: { requiresApproval: false, destructiveCommands: "ask" },
    },
  },
  { kind: "zinc:parallel", name: "Parallel node", description: "Fan out and merge", config: { branches: ["branch-1", "branch-2"], maxConcurrency: 2, failPolicy: "waitAll", joinId: "" }, disabled: true },
  { kind: "zinc:join", name: "Join node", description: "Wait for branches", config: { waitFor: "all", gatewayId: "" }, disabled: true },
  { kind: "zinc:if", name: "If node", description: "Route by condition", config: { condition: { mode: "expression", expression: { language: "javascript", source: "" } } } },
  { kind: "zinc:loop", name: "Loop node", description: "Repeat a bounded region", config: { condition: { mode: "expression", expression: { language: "javascript", source: "" } }, maxIterations: 3 } },
  { kind: "zinc:approval", name: "Approval node", description: "Pause for decision", config: { message: "Approve this step?", options: ["approved", "rejected"] }, disabled: true },
];


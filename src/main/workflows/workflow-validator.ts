import { z } from "zod";
import type { WorkflowDsl, WorkflowValidationResult } from "../../shared/types";

const retrySchema = z
  .object({
    maxAttempts: z.number().int().min(1).max(20),
    backoffMs: z.number().int().min(0).max(300000).optional(),
    backoffMultiplier: z.number().min(1).max(10).optional(),
    retryOnExitCodes: z.array(z.number().int()).optional(),
    retryOnErrorCodes: z.array(z.string()).optional()
  })
  .optional();

const baseNodeSchema = z.object({
  id: z.string().min(1).regex(/^[a-zA-Z0-9_-]+$/),
  type: z.enum(["start", "agent", "shell", "if", "parallel", "join", "loop", "approval", "report", "verify"]),
  name: z.string().min(1),
  config: z.record(z.unknown()),
  timeoutSec: z.number().int().positive().max(86400).optional(),
  retry: retrySchema
});

const edgeSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  outlet: z.string().optional()
});

const workflowDslSchema = z.object({
  schemaVersion: z.literal("0.1"),
  id: z.string().min(1),
  name: z.string().min(1),
  inputs: z.record(z.object({ type: z.string().min(1), required: z.boolean().optional(), default: z.unknown().optional() })),
  nodes: z.array(baseNodeSchema).min(1),
  edges: z.array(edgeSchema),
  settings: z.object({
    maxConcurrency: z.number().int().min(1).max(32),
    defaultTimeoutSec: z.number().int().positive().max(86400),
    workspaceMode: z.enum(["shared", "isolatedPerRun", "isolatedPerBranch"])
  })
});

export function validateWorkflowDslStrict(dsl: WorkflowDsl): WorkflowValidationResult {
  const parsed = workflowDslSchema.safeParse(dsl);
  const errors = parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  const warnings: string[] = [];
  if (!parsed.success) return { ok: false, errors, warnings };

  const nodeIds = new Set<string>();
  for (const node of dsl.nodes) {
    if (nodeIds.has(node.id)) errors.push(`Duplicate node id: ${node.id}`);
    nodeIds.add(node.id);
    validateNodeConfig(node, errors, warnings);
  }
  const startNodes = dsl.nodes.filter((node) => node.type === "start");
  if (startNodes.length !== 1) errors.push("Workflow must have exactly one start node");
  for (const edge of dsl.edges) {
    if (!nodeIds.has(edge.from)) errors.push(`Edge ${edge.id} has unknown from node ${edge.from}`);
    if (!nodeIds.has(edge.to)) errors.push(`Edge ${edge.id} has unknown to node ${edge.to}`);
    const source = dsl.nodes.find((node) => node.id === edge.from);
    if (source?.type === "if" && !["true", "false"].includes(edge.outlet ?? "")) {
      errors.push(`Edge ${edge.id}: if node edge requires true/false outlet`);
    }
    if (source?.type === "loop" && edge.outlet && !["loop", "done", "default"].includes(edge.outlet)) {
      errors.push(`Edge ${edge.id}: loop node edge outlet must be loop/done/default`);
    }
  }
  const start = startNodes[0];
  if (start) {
    const reachable = collectReachable(dsl, start.id);
    for (const node of dsl.nodes) {
      if (!reachable.has(node.id)) warnings.push(`${node.id}: node is not reachable from start`);
    }
  }
  for (const node of dsl.nodes.filter((item) => item.type === "if")) {
    const outlets = dsl.edges.filter((edge) => edge.from === node.id).map((edge) => edge.outlet);
    if (!outlets.includes("true") || !outlets.includes("false")) errors.push(`${node.id}: if node requires true and false outlets`);
  }
  const cycle = findIllegalCycle(dsl);
  if (cycle) errors.push(`Illegal cycle detected: ${cycle.join(" -> ")}. Use a loop node for controlled cycles.`);
  if (dsl.settings.workspaceMode === "shared" && dsl.nodes.some((node) => node.type === "parallel" || node.type === "agent")) {
    warnings.push("Agent or parallel workflows should use isolatedPerRun/isolatedPerBranch workspaces.");
  }
  return { ok: errors.length === 0, errors, warnings };
}

function validateNodeConfig(node: WorkflowDsl["nodes"][number], errors: string[], warnings: string[]) {
  if (node.type === "agent") {
    if (!node.config.agentProfileId) errors.push(`${node.id}: agentProfileId is required`);
    const prompt = node.config.prompt as { template?: string } | undefined;
    if (!prompt?.template) errors.push(`${node.id}: prompt.template is required`);
  }
  if ((node.type === "shell" || node.type === "verify") && !(node.config.command as { command?: string } | undefined)?.command) {
    errors.push(`${node.id}: shell command is required`);
  }
  if (node.type === "loop") {
    const maxIterations = Number(node.config.maxIterations ?? 0);
    if (!maxIterations || maxIterations < 1 || maxIterations > 100) errors.push(`${node.id}: loop requires maxIterations between 1 and 100`);
    if (!node.config.condition) errors.push(`${node.id}: loop requires condition`);
  }
  if (node.type === "parallel" && Number(node.config.maxConcurrency ?? 2) < 1) errors.push(`${node.id}: parallel maxConcurrency must be >= 1`);
  if (node.type === "approval" && !node.config.message) warnings.push(`${node.id}: approval nodes should define a message`);
}

function collectReachable(dsl: WorkflowDsl, startId: string) {
  const seen = new Set<string>();
  const queue = [startId];
  while (queue.length) {
    const current = queue.shift();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    for (const edge of dsl.edges.filter((item) => item.from === current)) queue.push(edge.to);
  }
  return seen;
}

function findIllegalCycle(dsl: WorkflowDsl) {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];
  const visit = (nodeId: string): string[] | undefined => {
    if (visiting.has(nodeId)) return [...stack.slice(stack.indexOf(nodeId)), nodeId];
    if (visited.has(nodeId)) return undefined;
    visiting.add(nodeId);
    stack.push(nodeId);
    const node = dsl.nodes.find((item) => item.id === nodeId);
    for (const edge of dsl.edges.filter((item) => item.from === nodeId)) {
      if (node?.type === "loop") continue;
      const cycle = visit(edge.to);
      if (cycle) return cycle;
    }
    stack.pop();
    visiting.delete(nodeId);
    visited.add(nodeId);
    return undefined;
  };
  for (const node of dsl.nodes) {
    const cycle = visit(node.id);
    if (cycle) return cycle;
  }
  return undefined;
}

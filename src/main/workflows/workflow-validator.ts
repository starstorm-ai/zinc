import { z } from "zod";
import type { WorkflowDsl, WorkflowNode, WorkflowValidationResult } from "../../shared/types";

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
    if (!node.config.expression) errors.push(`${node.id}: if node requires expression`);
  }
  for (const node of dsl.nodes.filter((item) => item.type === "parallel")) {
    const outgoing = dsl.edges.filter((edge) => edge.from === node.id);
    const branches = node.config.branches as unknown[] | undefined;
    if (outgoing.length < 2 && (!branches || branches.length < 2)) errors.push(`${node.id}: parallel node requires at least two outgoing branches or config.branches`);
  }
  for (const node of dsl.nodes.filter((item) => item.type === "loop")) {
    const outgoing = dsl.edges.filter((edge) => edge.from === node.id);
    const outlets = outgoing.map((edge) => edge.outlet ?? "default");
    if (!node.config.loopTarget && outgoing.length === 0 && !outlets.includes("loop")) {
      errors.push(`${node.id}: loop node requires loopTarget or a loop outlet`);
    }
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
    if (!["oneshot", "interactive"].includes(String(node.config.executionMode ?? ""))) errors.push(`${node.id}: executionMode must be oneshot or interactive`);
    const prompt = node.config.prompt as { template?: string } | undefined;
    if (!prompt?.template) errors.push(`${node.id}: prompt.template is required`);
    validateTemplateReferences(node, prompt?.template, errors);
  }
  if (node.type === "shell" || node.type === "verify") {
    const command = node.config.command as { mode?: "argv" | "script"; command?: string; args?: string[]; script?: string } | undefined;
    const mode = command?.mode ?? "argv";
    if (mode === "argv" && !command?.command) errors.push(`${node.id}: shell command.command is required in argv mode`);
    if (mode === "script" && !command?.script) errors.push(`${node.id}: shell command.script is required in script mode`);
    if (!node.config.cwdStrategy) errors.push(`${node.id}: cwdStrategy is required`);
    const commandLine = mode === "script" ? command?.script ?? "" : [command?.command, ...(command?.args ?? [])].filter(Boolean).join(" ");
    if (mode === "script" || isDestructiveCommand(commandLine)) {
      const permissions = node.config.permissions as { requiresApproval?: boolean; destructiveCommands?: string } | undefined;
      if (!permissions?.requiresApproval && permissions?.destructiveCommands !== "allow") warnings.push(`${node.id}: script or destructive command should require approval`);
    }
  }
  if (node.type === "loop") {
    const maxIterations = Number(node.config.maxIterations ?? 0);
    if (!maxIterations || maxIterations < 1 || maxIterations > 100) errors.push(`${node.id}: loop requires maxIterations between 1 and 100`);
    if (!node.config.condition) errors.push(`${node.id}: loop requires condition`);
  }
  if (node.type === "parallel" && Number(node.config.maxConcurrency ?? 2) < 1) errors.push(`${node.id}: parallel maxConcurrency must be >= 1`);
  if (node.type === "join" && !["all", "any"].includes(String(node.config.waitFor ?? ""))) errors.push(`${node.id}: join waitFor must be all or any`);
  if (node.type === "approval") {
    if (!node.config.message) warnings.push(`${node.id}: approval nodes should define a message`);
    const options = node.config.options;
    if (options !== undefined && (!Array.isArray(options) || options.length < 2)) errors.push(`${node.id}: approval options must include at least two choices`);
  }
}

function validateTemplateReferences(node: WorkflowNode, template: string | undefined, errors: string[]) {
  if (!template) return;
  for (const match of template.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
    const ref = match[1].trim();
    if (/^(inputs|nodes|system|env)\./.test(ref)) continue;
    errors.push(`${node.id}: unsupported template reference ${ref}`);
  }
}

function isDestructiveCommand(commandLine: string) {
  return [
    /\brm\s+(-[a-zA-Z]*r|-[a-zA-Z]*f|-[a-zA-Z]*rf|-[a-zA-Z]*fr)/i,
    /\bRemove-Item\b.*\b-Recurse\b/i,
    /\bdel\b.*\/s/i,
    /\bgit\s+reset\s+--hard\b/i,
    /\bgit\s+clean\b.*-[a-zA-Z]*f/i,
    /\bgit\s+push\b/i,
    /\bnpm\s+publish\b/i
  ].some((pattern) => pattern.test(commandLine));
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

import type { JsonSchema, NodeIoContract, WorkflowNode, WorkflowNodeType } from "../../../shared/types";
import { assertValidSchema, schemaHash } from "./json-schema";

export interface NodeDefinition {
  readonly type: WorkflowNodeType;
  normalizeConfig(config: Record<string, unknown>): Record<string, unknown>;
  defaultIo(config: Record<string, unknown>): NodeIoContract;
  outlets(config: Record<string, unknown>): readonly string[];
  validate(node: WorkflowNode): string[];
}

export interface NodeDefinitionPort {
  get(type: WorkflowNodeType): NodeDefinition;
  normalize(node: Omit<WorkflowNode, "io"> & { io?: NodeIoContract }): WorkflowNode;
}

const objectSchema = (properties: Record<string, unknown> = {}, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: true
});

export const shellOutputSchema = (): JsonSchema => ({
  type: "object",
  properties: {
    exitCode: { type: ["integer", "null"] },
    processStatus: { enum: ["completed", "failed", "canceled", "timed_out"] },
    stdout: { type: "string" },
    stderr: { type: "string" }
  },
  required: ["exitCode", "processStatus", "stdout", "stderr"],
  additionalProperties: false
});

export const agentInputSchema = (): JsonSchema => ({
  ...objectSchema({
    systemPrompt: { type: "string" },
    prompt: { type: "string", minLength: 1 },
    cwd: { type: "string", minLength: 1 },
    skills: { type: "array", items: { type: "string", minLength: 1 } },
    mcp: { type: "object", additionalProperties: true }
  }, ["prompt", "cwd"]),
  additionalProperties: false
});

export const agentDefaultBindings = (): NodeIoContract["bindings"] => [
  { target: "/systemPrompt", value: { kind: "literal", value: "" } },
  { target: "/prompt", value: { kind: "path", source: "source.output.task" } },
  { target: "/skills", value: { kind: "literal", value: [] } },
  { target: "/mcp", value: { kind: "literal", value: {} } }
];

const shellKinds = new Set(["direct", "bash", "git-bash", "cmd", "powershell"]);
const agentAccessModes = new Set(["project", "full"]);

function validateAgentConfig(node: WorkflowNode) {
  const errors: string[] = [];
  if (!node.config.agentProfileId) errors.push(`${node.id}: agentProfileId is required`);
  const permissions = node.config.permissions;
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) {
    errors.push(`${node.id}: Agent permissions must be configured`);
  } else if (!agentAccessModes.has(String((permissions as { access?: unknown }).access))) {
    errors.push(`${node.id}: Agent permissions access must be project or full`);
  }
  return errors;
}

function validateShellConfig(node: WorkflowNode) {
  const errors: string[] = [];
  const shell = node.config.shell;
  if (shell !== undefined) {
    if (!shell || typeof shell !== "object" || Array.isArray(shell)) errors.push(`${node.id}: shell configuration must be an object`);
    else {
      const kind = (shell as { kind?: unknown }).kind;
      if (typeof kind !== "string" || !shellKinds.has(kind)) errors.push(`${node.id}: unsupported shell kind ${String(kind)}`);
    }
  }
  const output = node.config.output;
  if (output && typeof output === "object" && !Array.isArray(output) && "parse" in output) {
    errors.push(`${node.id}: Shell stdout parsing is not supported; consume stdout downstream`);
  }
  if (schemaHash(node.io.outputSchema) !== schemaHash(shellOutputSchema())) {
    errors.push(`${node.id}: Shell outputSchema is fixed and cannot be customized`);
  }
  return errors;
}

function validateExpressionControlConfig(node: WorkflowNode, label: "If" | "Loop") {
  const errors: string[] = [];
  if (schemaHash(node.io.outputSchema) !== schemaHash({})) {
    errors.push(`${node.id}: ${label} outputSchema must be empty`);
  }
  const condition = node.config.condition;
  if (!condition || typeof condition !== "object" || Array.isArray(condition)) {
    errors.push(`${node.id}: ${label} condition must be a JavaScript expression`);
    return errors;
  }
  const value = condition as Record<string, unknown>;
  if (value.mode !== "expression") errors.push(`${node.id}: ${label} condition only supports expression mode`);
  const expression = value.expression;
  if (!expression || typeof expression !== "object" || Array.isArray(expression)) {
    errors.push(`${node.id}: ${label} condition expression is required`);
    return errors;
  }
  const source = (expression as Record<string, unknown>).source;
  const language = (expression as Record<string, unknown>).language;
  if (language !== "javascript") errors.push(`${node.id}: ${label} condition expression language must be javascript`);
  if (typeof source !== "string" || !source.trim()) errors.push(`${node.id}: ${label} condition expression source is required`);
  return errors;
}

function validateIfConfig(node: WorkflowNode) {
  return validateExpressionControlConfig(node, "If");
}

function validateLoopConfig(node: WorkflowNode) {
  const errors = validateExpressionControlConfig(node, "Loop");
  for (const field of ["mode", "items", "onLimit"]) {
    if (field in node.config) errors.push(`${node.id}: Loop config.${field} is not supported`);
  }
  const max = Number(node.config.maxIterations);
  if (!Number.isInteger(max) || max < 1 || max > 1000) errors.push(`${node.id}: maxIterations must be between 1 and 1000`);
  return errors;
}

class BuiltinDefinition implements NodeDefinition {
  constructor(
    readonly type: WorkflowNodeType,
    private readonly normalize: (config: Record<string, unknown>) => Record<string, unknown>,
    private readonly ioFactory: (config: Record<string, unknown>) => NodeIoContract,
    private readonly outletFactory: (config: Record<string, unknown>) => readonly string[],
    private readonly validateConfig: (node: WorkflowNode) => string[] = () => []
  ) {}

  normalizeConfig(config: Record<string, unknown>) { return this.normalize(config); }
  defaultIo(config: Record<string, unknown>) { return this.ioFactory(config); }
  outlets(config: Record<string, unknown>) { return this.outletFactory(config); }
  validate(node: WorkflowNode) { return this.validateConfig(node); }
}

export class NodeDefinitionRegistry implements NodeDefinitionPort {
  private readonly definitions = new Map<WorkflowNodeType, NodeDefinition>();

  constructor(definitions: NodeDefinition[]) {
    for (const definition of definitions) this.definitions.set(definition.type, definition);
  }

  get(type: WorkflowNodeType) {
    const definition = this.definitions.get(type);
    if (!definition) throw new Error(`NODE_DEFINITION_NOT_FOUND: ${type}`);
    return definition;
  }

  normalize(node: Omit<WorkflowNode, "io"> & { io?: NodeIoContract }): WorkflowNode {
    const definition = this.get(node.type);
    const config = definition.normalizeConfig(node.config ?? {});
    const io = node.io ?? definition.defaultIo(config);
    assertValidSchema(io.inputSchema);
    assertValidSchema(io.outputSchema);
    return { ...node, config, io };
  }
}

export function createDefaultNodeDefinitions(): NodeDefinitionPort {
  return new NodeDefinitionRegistry([
    new BuiltinDefinition("start", (config) => ({ trigger: "manual", output: { mode: "passthrough" }, ...config }), () => ({
      inputSchema: objectSchema(),
      bindings: [],
      outputSchema: objectSchema()
    }), () => ["default"]),
    new BuiltinDefinition("agent", (config) => ({
      agentProfileId: "codex-default",
      executionMode: "oneshot",
      result: { mode: "structuredRequired" },
      permissions: { access: "full" },
      ...config
    }), () => {
      return {
        inputSchema: agentInputSchema(),
        bindings: agentDefaultBindings(),
        outputSchema: {}
      };
    }, () => ["success", "failure"], validateAgentConfig),
    new BuiltinDefinition("shell", (config) => ({ shell: { kind: "direct" }, successPolicy: { exitCodes: [0], failOnStderr: false }, output: {}, ...config }), () => ({
      inputSchema: objectSchema({ command: { type: "string" }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" }, stdin: { type: "string" }, env: { type: "object" } }, ["command"]),
      bindings: [{ target: "/command", value: { kind: "literal", value: "node" } }, { target: "/args", value: { kind: "literal", value: ["--version"] } }],
      outputSchema: shellOutputSchema()
    }), () => ["success", "failure"], validateShellConfig),
    new BuiltinDefinition("verify", (config) => config, () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: shellOutputSchema() }), () => ["success", "failure"], validateShellConfig),
    new BuiltinDefinition("if", (config) => ({ condition: { mode: "expression", expression: { language: "javascript", source: "" } }, ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: {} }), () => ["true", "false"], validateIfConfig),
    new BuiltinDefinition("parallel", (config) => ({ maxConcurrency: 2, failPolicy: "waitAll", ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), (config) => Array.isArray(config.branches) ? (config.branches as string[]) : []),
    new BuiltinDefinition("join", (config) => ({ waitFor: "all", mapping: { mode: "objectByBranch" }, ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), () => ["default"]),
    new BuiltinDefinition("loop", (config) => ({ condition: { mode: "expression", expression: { language: "javascript", source: "" } }, maxIterations: 10, ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: {} }), () => ["body", "done"], validateLoopConfig),
    new BuiltinDefinition("approval", (config) => ({ message: "Approve this step?", options: ["approved", "rejected"], ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), () => ["approved", "rejected"]),
    new BuiltinDefinition("report", (config) => config, () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), () => ["default"])
  ]);
}

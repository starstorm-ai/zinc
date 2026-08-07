import type { JsonSchema } from "@any-harness/core";
import {
  BUILTIN_NODE_KINDS,
  type NodeDefinition,
  type NodeDefinitionRegistryPort,
  type NodeDiagnostic,
  type NodeIoContract,
  type NodeKind,
  type NodePresentation,
  type WorkflowNodeSpec,
} from "../model";
import { assertValidSchema, schemaHash } from "../schema/json-schema";

const objectSchema = (properties: Record<string, unknown> = {}, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: true,
});

export const shellOutputSchema = (): JsonSchema => ({
  type: "object",
  properties: {
    exitCode: { type: ["integer", "null"] },
    processStatus: { enum: ["completed", "failed", "canceled", "timed_out"] },
    stdout: { type: "string" },
    stderr: { type: "string" },
  },
  required: ["exitCode", "processStatus", "stdout", "stderr"],
  additionalProperties: false,
});

export const agentInputSchema = (): JsonSchema => ({
  ...objectSchema({
    systemPrompt: { type: "string" },
    prompt: { type: "string", minLength: 1 },
    cwd: { type: "string", minLength: 1 },
    skills: { type: "array", items: { type: "string", minLength: 1 } },
    mcp: { type: "object", additionalProperties: true },
  }, ["cwd"]),
  anyOf: [
    { required: ["prompt"] },
    { required: ["systemPrompt"], properties: { systemPrompt: { minLength: 1 } } },
  ],
  additionalProperties: false,
});

export const agentDefaultBindings = (): NodeIoContract["bindings"] => [
  { target: "/systemPrompt", value: { kind: "literal", value: "" } },
  { target: "/skills", value: { kind: "literal", value: [] } },
  { target: "/mcp", value: { kind: "literal", value: {} } },
];

const shellKinds = new Set(["direct", "bash", "git-bash", "cmd", "powershell"]);
const agentAccessModes = new Set(["project", "full"]);

function diagnostic(node: WorkflowNodeSpec, code: string, message: string): NodeDiagnostic {
  return { code, nodeId: node.id, message: `${node.id}: ${message}` };
}

function validateAgentConfig(node: WorkflowNodeSpec): NodeDiagnostic[] {
  const errors: NodeDiagnostic[] = [];
  if (!node.config.agentProfileId) errors.push(diagnostic(node, "AGENT_PROFILE_REQUIRED", "agentProfileId is required"));
  const permissions = node.config.permissions;
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) {
    errors.push(diagnostic(node, "AGENT_PERMISSIONS_REQUIRED", "Agent permissions must be configured"));
  } else if (!agentAccessModes.has(String((permissions as { access?: unknown }).access))) {
    errors.push(diagnostic(node, "AGENT_ACCESS_INVALID", "Agent permissions access must be project or full"));
  }
  return errors;
}

function validateShellConfig(node: WorkflowNodeSpec): NodeDiagnostic[] {
  const errors: NodeDiagnostic[] = [];
  const shell = node.config.shell;
  if (shell !== undefined) {
    if (!shell || typeof shell !== "object" || Array.isArray(shell)) {
      errors.push(diagnostic(node, "SHELL_CONFIG_INVALID", "shell configuration must be an object"));
    } else {
      const kind = (shell as { kind?: unknown }).kind;
      if (typeof kind !== "string" || !shellKinds.has(kind)) {
        errors.push(diagnostic(node, "SHELL_KIND_UNSUPPORTED", `unsupported shell kind ${String(kind)}`));
      }
    }
  }
  const output = node.config.output;
  if (output && typeof output === "object" && !Array.isArray(output) && "parse" in output) {
    errors.push(diagnostic(node, "SHELL_OUTPUT_PARSE_UNSUPPORTED", "Shell stdout parsing is not supported; consume stdout downstream"));
  }
  if (schemaHash(node.io.outputSchema) !== schemaHash(shellOutputSchema())) {
    errors.push(diagnostic(node, "SHELL_OUTPUT_SCHEMA_FIXED", "Shell outputSchema is fixed and cannot be customized"));
  }
  return errors;
}

function validateExpressionControlConfig(node: WorkflowNodeSpec, label: "If" | "Loop"): NodeDiagnostic[] {
  const errors: NodeDiagnostic[] = [];
  if (schemaHash(node.io.outputSchema) !== schemaHash({})) {
    errors.push(diagnostic(node, `${label.toUpperCase()}_OUTPUT_SCHEMA_FIXED`, `${label} outputSchema must be empty`));
  }
  const condition = node.config.condition;
  if (!condition || typeof condition !== "object" || Array.isArray(condition)) {
    errors.push(diagnostic(node, `${label.toUpperCase()}_CONDITION_REQUIRED`, `${label} condition must be a JavaScript expression`));
    return errors;
  }
  const value = condition as Record<string, unknown>;
  if (value.mode !== "expression") {
    errors.push(diagnostic(node, `${label.toUpperCase()}_MODE_INVALID`, `${label} condition only supports expression mode`));
  }
  const expression = value.expression;
  if (!expression || typeof expression !== "object" || Array.isArray(expression)) {
    errors.push(diagnostic(node, `${label.toUpperCase()}_EXPRESSION_REQUIRED`, `${label} condition expression is required`));
    return errors;
  }
  const source = (expression as Record<string, unknown>).source;
  const language = (expression as Record<string, unknown>).language;
  if (language !== "javascript") {
    errors.push(diagnostic(node, `${label.toUpperCase()}_LANGUAGE_INVALID`, `${label} condition expression language must be javascript`));
  }
  if (typeof source !== "string" || !source.trim()) {
    errors.push(diagnostic(node, `${label.toUpperCase()}_SOURCE_REQUIRED`, `${label} condition expression source is required`));
  }
  return errors;
}

function validateLoopConfig(node: WorkflowNodeSpec): NodeDiagnostic[] {
  const errors = validateExpressionControlConfig(node, "Loop");
  for (const field of ["mode", "items", "onLimit"]) {
    if (field in node.config) errors.push(diagnostic(node, "LOOP_FIELD_UNSUPPORTED", `Loop config.${field} is not supported`));
  }
  const max = Number(node.config.maxIterations);
  if (!Number.isInteger(max) || max < 1 || max > 1000) {
    errors.push(diagnostic(node, "LOOP_MAX_ITERATIONS_INVALID", "maxIterations must be between 1 and 1000"));
  }
  return errors;
}

class BuiltinDefinition implements NodeDefinition {
  readonly oldestSupportedVersion = 1;
  readonly latestVersion = 1;
  readonly upgrades = [];

  constructor(
    readonly kind: NodeKind,
    readonly presentation: NodePresentation,
    private readonly normalize: (config: Record<string, unknown>) => Record<string, unknown>,
    private readonly ioFactory: (config: Record<string, unknown>) => NodeIoContract,
    private readonly outletFactory: (config: Record<string, unknown>) => readonly string[],
    private readonly validateConfig: (node: WorkflowNodeSpec) => readonly NodeDiagnostic[] = () => [],
    private readonly capabilityFactory: (config: Record<string, unknown>) => readonly string[] = () => [],
  ) {}

  configSchema(_version: number): JsonSchema { return objectSchema(); }
  normalizeConfig(config: Record<string, unknown>) { return this.normalize(config); }
  defaultIo(config: Record<string, unknown>) { return this.ioFactory(config); }
  inputSchema(config: Record<string, unknown>) { return this.ioFactory(config).inputSchema; }
  outputSchema(config: Record<string, unknown>) { return this.ioFactory(config).outputSchema; }
  outlets(config: Record<string, unknown>) { return this.outletFactory(config); }
  requiredCapabilities(config: Record<string, unknown>) { return this.capabilityFactory(config); }
  validate(node: WorkflowNodeSpec) { return this.validateConfig(node); }
}

export class NodeDefinitionRegistry implements NodeDefinitionRegistryPort {
  private readonly definitions = new Map<NodeKind, NodeDefinition>();

  constructor(definitions: readonly NodeDefinition[]) {
    for (const definition of definitions) {
      if (this.definitions.has(definition.kind)) throw new Error(`NODE_KIND_ALREADY_REGISTERED: ${definition.kind}`);
      this.definitions.set(definition.kind, definition);
    }
  }

  get(kind: NodeKind): NodeDefinition {
    const definition = this.definitions.get(kind);
    if (!definition) throw new Error(`NODE_KIND_NOT_REGISTERED: ${kind}`);
    return definition;
  }

  has(kind: NodeKind) { return this.definitions.has(kind); }
  list() { return [...this.definitions.values()]; }

  normalize(node: Omit<WorkflowNodeSpec, "io"> & { io?: NodeIoContract }): WorkflowNodeSpec {
    const definition = this.get(node.kind);
    if (node.kindVersion !== definition.latestVersion) {
      throw new Error(`NODE_VERSION_NOT_CURRENT: ${node.kind}@${node.kindVersion}`);
    }
    const config = definition.normalizeConfig(node.config ?? {}, node.kindVersion);
    const io = node.io ?? definition.defaultIo(config);
    assertValidSchema(io.inputSchema);
    assertValidSchema(io.outputSchema);
    return { ...node, config, io };
  }
}

function presentation(displayName: string, category: string): NodePresentation {
  return { displayName, category, iconKey: displayName.toLowerCase() };
}

export function createDefaultNodeDefinitions(): NodeDefinitionRegistry {
  return new NodeDefinitionRegistry([
    new BuiltinDefinition(BUILTIN_NODE_KINDS.agent, presentation("Agent", "action"), (config) => ({
      agentProfileId: "codex-default",
      executionMode: "oneshot",
      result: { mode: "structuredRequired" },
      permissions: { access: "full" },
      ...config,
    }), () => ({ inputSchema: agentInputSchema(), bindings: agentDefaultBindings(), outputSchema: {} }), () => ["success", "failure"], validateAgentConfig),
    new BuiltinDefinition(BUILTIN_NODE_KINDS.shell, presentation("Shell", "action"), (config) => ({
      shell: { kind: "direct" },
      successPolicy: { exitCodes: [0], failOnStderr: false },
      output: {},
      ...config,
    }), () => ({
      inputSchema: objectSchema({
        command: { type: "string" },
        commandLine: { type: "string", minLength: 1 },
        args: { type: "array", items: { type: "string" } },
        cwd: { type: "string" },
        stdin: { type: "string" },
        env: { type: "object" },
      }, ["command"]),
      bindings: [
        { target: "/command", value: { kind: "literal", value: "node" } },
        { target: "/args", value: { kind: "literal", value: ["--version"] } },
      ],
      outputSchema: shellOutputSchema(),
    }), () => ["success", "failure"], validateShellConfig),
    new BuiltinDefinition(BUILTIN_NODE_KINDS.if, presentation("If", "control"), (config) => ({
      condition: { mode: "expression", expression: { language: "javascript", source: "" } },
      ...config,
    }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: {} }), () => ["true", "false"], (node) => validateExpressionControlConfig(node, "If")),
    new BuiltinDefinition(BUILTIN_NODE_KINDS.parallel, presentation("Parallel", "control"), (config) => ({ maxConcurrency: 2, failPolicy: "waitAll", ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), (config) => Array.isArray(config.branches) ? config.branches.map(String) : [], () => [], () => ["execution.parallel@1"]),
    new BuiltinDefinition(BUILTIN_NODE_KINDS.join, presentation("Join", "control"), (config) => ({ waitFor: "all", mapping: { mode: "objectByBranch" }, ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), () => ["default"], () => [], () => ["execution.parallel@1"]),
    new BuiltinDefinition(BUILTIN_NODE_KINDS.loop, presentation("Loop", "control"), (config) => ({ condition: { mode: "expression", expression: { language: "javascript", source: "" } }, maxIterations: 10, ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: {} }), () => ["body", "done"], validateLoopConfig, () => ["execution.loop@1"]),
    new BuiltinDefinition(BUILTIN_NODE_KINDS.approval, presentation("Approval", "control"), (config) => ({ message: "Approve this step?", options: ["approved", "rejected"], ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), () => ["approved", "rejected"], () => [], () => ["execution.approval@1"]),
  ]);
}

import type { JsonSchema, NodeIoContract, WorkflowNode, WorkflowNodeType } from "../../../shared/types";
import { assertValidSchema } from "./json-schema";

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

const actionOutputSchema = (resultSchema: JsonSchema = {}): JsonSchema => objectSchema({
  status: { enum: ["pass", "failure", "partial", "blocked"] },
  summary: { type: "string" },
  result: resultSchema,
  error: objectSchema({ code: { type: "string" }, message: { type: "string" }, retryable: { type: "boolean" } }, ["code", "message", "retryable"]),
  artifacts: { type: "array" },
  blocking: { type: "object" }
}, ["status", "summary"]);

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
    new BuiltinDefinition("start", (config) => ({ trigger: "manual", inputSchema: objectSchema(), output: { mode: "passthrough" }, ...config }), (config) => ({
      inputSchema: (config.inputSchema as JsonSchema | undefined) ?? objectSchema(),
      bindings: [],
      outputSchema: ((config.output as { outputSchema?: JsonSchema } | undefined)?.outputSchema) ?? (config.inputSchema as JsonSchema | undefined) ?? objectSchema()
    }), () => ["default"]),
    new BuiltinDefinition("agent", (config) => ({
      agentProfileId: "codex-default",
      executionMode: "oneshot",
      result: { mode: "structuredRequired", statusPolicy: { partial: "failure", blocked: "wait" } },
      ...config
    }), (config) => {
      const inputConfig = (config.input as { dataSchema?: JsonSchema } | undefined) ?? {};
      const result = (config.result as { dataSchema?: JsonSchema } | undefined) ?? {};
      return {
        inputSchema: objectSchema({ prompt: { type: "string", minLength: 1 }, data: inputConfig.dataSchema ?? {}, workspace: { type: "object" }, metadata: { type: "object" } }, ["prompt"]),
        bindings: [{ target: "/prompt", value: { kind: "template", source: "{{ coalesce(source.output.task, steps[\"start\"].output.task) }}" } }],
        outputSchema: actionOutputSchema(result.dataSchema ?? {})
      };
    }, () => ["success", "failure"], (node) => node.config.agentProfileId ? [] : [`${node.id}: agentProfileId is required`]),
    new BuiltinDefinition("shell", (config) => ({ successPolicy: { exitCodes: [0], failOnStderr: false }, output: { parse: "text" }, ...config }), () => ({
      inputSchema: objectSchema({ command: { type: "string" }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" }, stdin: { type: "string" }, env: { type: "object" }, data: {} }, ["command"]),
      bindings: [{ target: "/command", value: { kind: "literal", value: "node" } }, { target: "/args", value: { kind: "literal", value: ["--version"] } }],
      outputSchema: actionOutputSchema(objectSchema({ exitCode: { type: ["integer", "null"] }, processStatus: { type: "string" }, stdout: { type: "string" }, stderr: { type: "string" }, json: {} }, ["processStatus", "stdout", "stderr"]))
    }), () => ["success", "failure"]),
    new BuiltinDefinition("verify", (config) => config, () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: actionOutputSchema() }), () => ["success", "failure"]),
    new BuiltinDefinition("if", (config) => ({ condition: { mode: "expression", expression: { language: "javascript", source: "true" } }, ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema({ matched: { type: "boolean" }, outlet: { enum: ["true", "false"] } }, ["matched", "outlet"]) }), () => ["true", "false"]),
    new BuiltinDefinition("parallel", (config) => ({ maxConcurrency: 2, failPolicy: "waitAll", ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), (config) => Array.isArray(config.branches) ? (config.branches as string[]) : []),
    new BuiltinDefinition("join", (config) => ({ waitFor: "all", mapping: { mode: "objectByBranch" }, ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), () => ["default"]),
    new BuiltinDefinition("loop", (config) => ({ mode: "while", condition: { language: "javascript", source: "false" }, maxIterations: 10, onLimit: "fail", ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), () => ["body", "done"]),
    new BuiltinDefinition("approval", (config) => ({ message: "Approve this step?", options: ["approved", "rejected"], ...config }), () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), () => ["approved", "rejected"]),
    new BuiltinDefinition("report", (config) => config, () => ({ inputSchema: objectSchema(), bindings: [], outputSchema: objectSchema() }), () => ["default"])
  ]);
}

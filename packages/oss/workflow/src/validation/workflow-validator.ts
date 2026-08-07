import { z } from "zod";
import type { JsonSchema } from "@any-harness/core";
import {
  BUILTIN_NODE_KINDS,
  assertValidSchema,
  createDefaultNodeDefinitions,
  formatSchemaValueTypes,
  schemaTypesCompatible,
  schemaValueTypes,
  validateJsonValue,
  type FieldBinding,
  type NodeDefinitionRegistryPort,
  type WorkflowNodeSpec,
} from "@any-harness/node-schema";
import type { CompiledWorkflow, WorkflowDiagnostic, WorkflowValidationResult } from "../model/workflow";

const bindingValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("literal"), value: z.unknown() }),
  z.object({ kind: z.literal("path"), source: z.string().min(1) }),
  z.object({ kind: z.literal("expression"), language: z.literal("javascript"), source: z.string().min(1) }),
  z.object({ kind: z.literal("template"), source: z.string() }),
  z.object({ kind: z.literal("default") })
]);

const fieldBindingSchema = z.object({
  target: z.string().refine((value) => value === "" || value.startsWith("/"), "must be an RFC 6901 JSON Pointer"),
  value: bindingValueSchema,
  optional: z.boolean().optional()
});

const retrySchema = z.object({
  maxAttempts: z.number().int().min(1).max(20),
  backoffMs: z.number().int().min(0).max(300_000).optional(),
  backoffMultiplier: z.number().min(1).max(10).optional(),
  retryOnExitCodes: z.array(z.number().int()).optional(),
  retryOnErrorCodes: z.array(z.string()).optional()
}).optional();

const nodeSchema = z.object({
  id: z.string().min(1).regex(/^[a-zA-Z0-9_-]+$/),
  kind: z.string().regex(/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/),
  kindVersion: z.number().int().min(1),
  name: z.string().min(1),
  config: z.record(z.unknown()),
  io: z.object({
    inputSchema: z.record(z.unknown()),
    bindings: z.array(fieldBindingSchema),
    outputSchema: z.record(z.unknown()),
    stateWrites: z.array(z.object({
      channel: z.string().min(1),
      value: bindingValueSchema,
      when: z.object({ language: z.literal("javascript"), source: z.string().min(1) }).optional(),
      applyOn: z.array(z.enum(["success", "failure"])).optional()
    })).optional()
  }),
  timeout: z.object({ durationMs: z.number().int().positive().max(86_400_000) }).optional(),
  retry: retrySchema
});

const workflowSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().min(1),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  state: z.object({ channels: z.record(z.unknown()) }).optional(),
  nodes: z.array(nodeSchema).min(1),
  edges: z.array(z.object({ id: z.string().min(1), from: z.string().min(1), to: z.string().min(1), outlet: z.string().min(1) })),
  settings: z.object({
    maxConcurrency: z.number().int().min(1).max(32),
    defaultTimeoutMs: z.number().int().positive().max(86_400_000),
    workspaceMode: z.enum(["shared", "isolatedPerRun", "isolatedPerBranch"])
  }),
  requiredCapabilities: z.array(z.string().min(1)),
  contentHash: z.string().min(1)
});

export function validateCompiledWorkflow(
  dsl: CompiledWorkflow,
  definitions: NodeDefinitionRegistryPort = createDefaultNodeDefinitions(),
): WorkflowValidationResult {
  const parsed = workflowSchema.safeParse(dsl);
  const errors = parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  const warnings: string[] = [];
  if (!parsed.success) return result(errors, warnings);

  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  for (const node of dsl.nodes) {
    if (nodeIds.has(node.id)) errors.push(`Duplicate node id: ${node.id}`);
    nodeIds.add(node.id);
    try { assertValidSchema(node.io.inputSchema); } catch (error) { errors.push(`${node.id}: invalid inputSchema: ${messageOf(error)}`); }
    try { assertValidSchema(node.io.outputSchema); } catch (error) { errors.push(`${node.id}: invalid outputSchema: ${messageOf(error)}`); }
    validateCurrentNodeContract(node, errors);
    for (const path of findSchemaTitles(node.io.inputSchema, `${node.id}.io.inputSchema`)) errors.push(`${path}: title is not supported; the UI displays property keys`);
    for (const path of findSchemaTitles(node.io.outputSchema, `${node.id}.io.outputSchema`)) errors.push(`${path}: title is not supported; the UI displays property keys`);
    if (!definitions.has(node.kind)) errors.push(`${node.id}: node kind is not registered: ${node.kind}`);
    else errors.push(...definitions.get(node.kind).validate(node).map((item) => item.message));
    validateBindings(dsl, node, errors);
    validateStateWrites(dsl, node, errors);
  }

  for (const [name, channel] of Object.entries(dsl.state?.channels ?? {})) {
    for (const path of findSchemaTitles(channel.schema, `state.channels.${name}.schema`)) errors.push(`${path}: title is not supported; the UI displays property keys`);
  }

  const runnableNodes = dsl.nodes.filter((node) => node.kind === BUILTIN_NODE_KINDS.agent || node.kind === BUILTIN_NODE_KINDS.shell);
  if (!runnableNodes.length) errors.push("Workflow must have at least one Agent or Shell node that can start a run");
  for (const edge of dsl.edges) {
    if (edgeIds.has(edge.id)) errors.push(`Duplicate edge id: ${edge.id}`);
    edgeIds.add(edge.id);
    const source = dsl.nodes.find((node) => node.id === edge.from);
    if (!source) errors.push(`Edge ${edge.id} has unknown from node ${edge.from}`);
    if (!nodeIds.has(edge.to)) errors.push(`Edge ${edge.id} has unknown to node ${edge.to}`);
    if (source) {
      const outlets = source.kind === BUILTIN_NODE_KINDS.parallel
        ? dsl.edges.filter((item) => item.from === source.id).map((item) => item.outlet)
        : definitions.get(source.kind).outlets(source.config);
      if (!outlets.includes(edge.outlet)) errors.push(`Edge ${edge.id}: outlet ${edge.outlet} is not valid for ${source.kind}`);
    }
  }

  const reachable = new Set(runnableNodes.flatMap((node) => [...collectReachable(dsl, node.id)]));
  for (const node of dsl.nodes) {
    if (!reachable.has(node.id)) warnings.push(`${node.id}: node is not reachable from an Agent or Shell run entry`);
  }

  validateIfRoutes(dsl, errors);
  validateActionRoutes(dsl, warnings);
  if (!dsl.requiredCapabilities.includes("execution.loop@1")) {
    const cycle = findCycle(dsl);
    if (cycle) errors.push(`Illegal cycle detected: ${cycle.join(" -> ")}.`);
  }
  return result(errors, warnings);
}

function validateBindings(dsl: CompiledWorkflow, node: WorkflowNodeSpec, errors: string[]) {
  const targets = new Set<string>();
  for (const binding of node.io.bindings) {
    if (targets.has(binding.target)) errors.push(`${node.id}: duplicate binding target ${binding.target}`);
    targets.add(binding.target);
    if (binding.value.kind === "path" && !/^(source\.output|steps(?:\.|\[)|state\.(run|scope)|branch(?:\.|$)|loop(?:\.|$)|runtime(?:\.|$))/.test(binding.value.source)) {
      errors.push(`${node.id}: unsupported binding path ${binding.value.source}`);
    }
    if (binding.value.kind === "path") validatePathBindingType(dsl, node, binding, errors);
    if (binding.value.kind === "template") validateTemplate(binding, node.id, errors);
  }
  validateRequiredInputBindings(dsl, node, errors);
}

function validatePathBindingType(dsl: CompiledWorkflow, node: WorkflowNodeSpec, binding: FieldBinding, errors: string[]) {
  if (binding.value.kind !== "path") return;
  const targetSchema = schemaAtPointer(node.io.inputSchema, binding.target);
  if (!targetSchema) return;
  const targetTypes = schemaValueTypes(targetSchema);
  if (targetTypes.includes("unknown")) return;
  for (const source of sourceSchemasForPath(dsl, node, binding.value.source)) {
    const sourceTypes = schemaValueTypes(source.schema);
    if (sourceTypes.includes("unknown") || schemaTypesCompatible(targetTypes, sourceTypes)) continue;
    errors.push(`${node.id}: binding ${binding.target} expects ${formatSchemaValueTypes(targetTypes)}, but ${binding.value.source} from ${source.nodeName} provides ${formatSchemaValueTypes(sourceTypes)}`);
  }
}

function sourceSchemasForPath(dsl: CompiledWorkflow, node: WorkflowNodeSpec, path: string): Array<{ schema: JsonSchema; nodeName: string }> {
  if (path === "runtime.workspaceRoot") return [{ schema: { type: "string" }, nodeName: "runtime" }];
  if (["runtime.runId", "runtime.nodeId", "runtime.executionId", "branch.id"].includes(path)) return [{ schema: { type: "string" }, nodeName: "runtime" }];
  if (["runtime.attempt", "loop.iteration"].includes(path)) return [{ schema: { type: "integer" }, nodeName: "runtime" }];
  if (path === "source.output" || path.startsWith("source.output.")) {
    const dataPath = path === "source.output" ? [] : dataPathSegments(path.slice("source.output.".length));
    return dsl.edges.filter((edge) => edge.to === node.id).flatMap((edge) => {
      const sourceNode = dsl.nodes.find((item) => item.id === edge.from);
      if (!sourceNode) return [];
      const schema = schemaAtDataPath(sourceNode.io.outputSchema, dataPath);
      return schema ? [{ schema, nodeName: sourceNode.name }] : [];
    });
  }
  const stepsMatch = path.match(/^steps(?:\["([a-zA-Z0-9_-]+)"\]|\['([a-zA-Z0-9_-]+)'\]|\.([a-zA-Z0-9_-]+))\.output(?:\.(.*))?$/);
  if (!stepsMatch) return [];
  const sourceNode = dsl.nodes.find((item) => item.id === (stepsMatch[1] ?? stepsMatch[2] ?? stepsMatch[3]));
  if (!sourceNode) return [];
  const schema = schemaAtDataPath(sourceNode.io.outputSchema, dataPathSegments(stepsMatch[4] ?? ""));
  return schema ? [{ schema, nodeName: sourceNode.name }] : [];
}

function schemaAtPointer(schema: JsonSchema, pointer: string): JsonSchema | undefined {
  if (pointer === "") return schema;
  if (!pointer.startsWith("/")) return undefined;
  const segments = pointer.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  return schemaAtDataPath(schema, segments);
}

function schemaHasProperty(schema: JsonSchema, property: string) {
  return Boolean(schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties) && property in schema.properties);
}

function validateCurrentNodeContract(node: WorkflowNodeSpec, errors: string[]) {
  if ("harness" in node.config) errors.push(`${node.id}.config.harness: field is not supported`);
  if (node.kind === BUILTIN_NODE_KINDS.agent) {
    const input = recordValue(node.config.input);
    const result = recordValue(node.config.result);
    if (input && "dataSchema" in input) errors.push(`${node.id}.config.input.dataSchema: field is not supported; use io.inputSchema`);
    if (result && "dataSchema" in result) errors.push(`${node.id}.config.result.dataSchema: field is not supported; use io.outputSchema`);
    if (result && "statusPolicy" in result) errors.push(`${node.id}.config.result.statusPolicy: field is not supported`);
    if (isLegacyAgentOutputEnvelope(node.io.outputSchema)) errors.push(`${node.id}: Agent outputSchema must describe business output directly; Runtime MCP protocol fields are internal`);
    if (schemaHasProperty(node.io.inputSchema, "data")) errors.push(`${node.id}: Agent input data is not supported`);
    if (schemaHasProperty(node.io.inputSchema, "workspace")) errors.push(`${node.id}: Agent input workspace is not supported; use cwd`);
    if (schemaHasProperty(node.io.inputSchema, "metadata")) errors.push(`${node.id}: Agent input metadata is not supported`);
    if (node.io.inputSchema.additionalProperties !== false) errors.push(`${node.id}: Agent input schema must set additionalProperties to false`);
    if (node.io.bindings.some((binding) => binding.target === "/data" || binding.target.startsWith("/data/") || binding.target === "/workspace" || binding.target.startsWith("/workspace/"))) {
      errors.push(`${node.id}: Agent bindings cannot target removed data or workspace inputs`);
    }
    if (node.io.bindings.some((binding) => binding.target === "/metadata" || binding.target.startsWith("/metadata/"))) {
      errors.push(`${node.id}: Agent bindings cannot target removed metadata input`);
    }
    const cwdSchema = schemaAtPointer(node.io.inputSchema, "/cwd");
    if (!cwdSchema) errors.push(`${node.id}: Agent input schema must define cwd`);
    else if (!schemaValueTypes(cwdSchema).includes("string")) errors.push(`${node.id}: Agent input cwd must be Text`);
    const required = Array.isArray(node.io.inputSchema.required) ? node.io.inputSchema.required.map(String) : [];
    if (!required.includes("cwd")) errors.push(`${node.id}: Agent input cwd must be required`);
    const cwdBinding = node.io.bindings.find((binding) => binding.target === "/cwd");
    if (cwdBinding && cwdBinding.value.kind !== "literal") errors.push(`${node.id}: Agent input cwd must be a selected directory literal`);
  }
  if (node.kind === BUILTIN_NODE_KINDS.shell) {
    if (schemaHasProperty(node.io.inputSchema, "data")) errors.push(`${node.id}: Shell input data is not supported`);
    if (node.io.bindings.some((binding) => binding.target === "/data" || binding.target.startsWith("/data/"))) {
      errors.push(`${node.id}: Shell bindings cannot target removed data input`);
    }
  }
}

function isLegacyAgentOutputEnvelope(schema: JsonSchema) {
  const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
    ? schema.properties as Record<string, unknown>
    : undefined;
  return Boolean(properties && "status" in properties && "summary" in properties && "result" in properties && ("error" in properties || "blocking" in properties));
}

function findSchemaTitles(schema: JsonSchema, path: string): string[] {
  const paths = "title" in schema ? [`${path}.title`] : [];
  for (const keyword of ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"] as const) {
    const children = recordValue(schema[keyword]);
    if (!children) continue;
    for (const [name, child] of Object.entries(children)) {
      if (recordValue(child)) paths.push(...findSchemaTitles(child as JsonSchema, `${path}.${keyword}.${name}`));
    }
  }
  for (const keyword of ["additionalProperties", "unevaluatedProperties", "unevaluatedItems", "contains", "propertyNames", "not", "if", "then", "else", "contentSchema"] as const) {
    const child = recordValue(schema[keyword]);
    if (child) paths.push(...findSchemaTitles(child, `${path}.${keyword}`));
  }
  for (const keyword of ["allOf", "anyOf", "oneOf", "prefixItems"] as const) {
    const children = schema[keyword];
    if (!Array.isArray(children)) continue;
    children.forEach((child, index) => {
      if (recordValue(child)) paths.push(...findSchemaTitles(child as JsonSchema, `${path}.${keyword}.${index}`));
    });
  }
  if (Array.isArray(schema.items)) {
    schema.items.forEach((child, index) => {
      if (recordValue(child)) paths.push(...findSchemaTitles(child as JsonSchema, `${path}.items.${index}`));
    });
  } else {
    const itemSchema = recordValue(schema.items);
    if (itemSchema) paths.push(...findSchemaTitles(itemSchema, `${path}.items`));
  }
  return paths;
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function schemaAtDataPath(schema: JsonSchema, segments: string[]): JsonSchema | undefined {
  let current: JsonSchema | undefined = schema;
  for (const segment of segments) {
    if (!current) return undefined;
    if (/^\d+$/.test(segment) && current.items && typeof current.items === "object" && !Array.isArray(current.items)) {
      current = current.items as JsonSchema;
      continue;
    }
    const properties: Record<string, unknown> | undefined = current.properties && typeof current.properties === "object" && !Array.isArray(current.properties)
      ? current.properties as Record<string, unknown>
      : undefined;
    const next: unknown = properties?.[segment];
    current = next && typeof next === "object" && !Array.isArray(next) ? next as JsonSchema : undefined;
  }
  return current;
}

function dataPathSegments(path: string) {
  if (!path) return [];
  return path.replace(/\[['"]([^'"]+)['"]\]/g, ".$1").replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
}

function validateRequiredInputBindings(dsl: CompiledWorkflow, node: WorkflowNodeSpec, errors: string[]) {
  const hasIncomingEdge = dsl.edges.some((edge) => edge.to === node.id);
  if (!hasIncomingEdge && (node.kind === BUILTIN_NODE_KINDS.agent || node.kind === BUILTIN_NODE_KINDS.shell)) return;
  if (node.kind === BUILTIN_NODE_KINDS.agent && !bindingProvidesAgentInstructions(node)) {
    errors.push(`${node.id}: required input /prompt has no binding`);
  }
  const required = (Array.isArray(node.io.inputSchema.required) ? node.io.inputSchema.required.map(String) : [])
    .filter((field) => node.kind !== BUILTIN_NODE_KINDS.agent || field !== "prompt");
  const properties = node.io.inputSchema.properties && typeof node.io.inputSchema.properties === "object"
    ? node.io.inputSchema.properties as Record<string, unknown>
    : {};
  const rootBinding = node.io.bindings.some((binding) => binding.target === "" && !binding.optional && binding.value.kind !== "default");
  for (const field of required) {
    const fieldSchema = properties[field] && typeof properties[field] === "object" ? properties[field] as Record<string, unknown> : {};
    if ("default" in fieldSchema || rootBinding) continue;
    const pointer = `/${field.replace(/~/g, "~0").replace(/\//g, "~1")}`;
    const binding = node.io.bindings.find((item) =>
      !item.optional && item.value.kind !== "default" && (item.target === pointer || item.target.startsWith(`${pointer}/`))
    );
    if (!binding) {
      errors.push(`${node.id}: required input ${pointer} has no binding`);
      continue;
    }
    if (binding.target === pointer && binding.value.kind === "literal") {
      try {
        validateJsonValue(fieldSchema, binding.value.value, "STATIC_BINDING_INVALID");
      } catch (error) {
        errors.push(`${node.id}: binding ${pointer} is invalid: ${messageOf(error)}`);
      }
    }
  }
}

function bindingProvidesAgentInstructions(node: WorkflowNodeSpec) {
  const rootBinding = node.io.bindings.find((binding) => binding.target === "" && binding.value.kind !== "default");
  if (rootBinding) {
    if (rootBinding.value.kind === "literal") {
      const value = recordValue(rootBinding.value.value);
      if (hasNonEmptyText(value?.prompt) || hasNonEmptyText(value?.systemPrompt)) return true;
    } else if (!rootBinding.optional) {
      return true;
    }
  }
  return ["/prompt", "/systemPrompt"].some((target) => {
    const binding = node.io.bindings.find((item) => item.target === target && item.value.kind !== "default");
    if (!binding) return false;
    if (binding.value.kind === "literal") return hasNonEmptyText(binding.value.value);
    return !binding.optional;
  });
}

function hasNonEmptyText(value: unknown) {
  return typeof value === "string" && value.trim().length > 0;
}

function validateTemplate(binding: FieldBinding, nodeId: string, errors: string[]) {
  if (binding.value.kind !== "template") return;
  for (const match of binding.value.source.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
    if (!/^(source|steps|state|branch|loop|runtime)(?:\.|\[|$)/.test(match[1].trim())) errors.push(`${nodeId}: unsupported template expression ${match[1].trim()}`);
  }
}

function validateStateWrites(dsl: CompiledWorkflow, node: WorkflowNodeSpec, errors: string[]) {
  for (const write of node.io.stateWrites ?? []) {
    if (!dsl.state?.channels[write.channel]) errors.push(`${node.id}: stateWrites references unknown channel ${write.channel}`);
  }
}

function validateActionRoutes(dsl: CompiledWorkflow, warnings: string[]) {
  for (const node of dsl.nodes.filter((item) => item.kind === BUILTIN_NODE_KINDS.agent || item.kind === BUILTIN_NODE_KINDS.shell)) {
    const outlets = new Set(dsl.edges.filter((edge) => edge.from === node.id).map((edge) => edge.outlet));
    if (!outlets.has("success")) warnings.push(`${node.id}: action has no Success path`);
    if (!outlets.has("failure")) warnings.push(`${node.id}: unhandled failure will fail the run`);
  }
}

function validateIfRoutes(dsl: CompiledWorkflow, errors: string[]) {
  for (const node of dsl.nodes.filter((item) => item.kind === BUILTIN_NODE_KINDS.if)) {
    requireOutlets(dsl, node, ["true", "false"], errors);
  }
}

function requireOutlets(dsl: CompiledWorkflow, node: WorkflowNodeSpec, expected: string[], errors: string[]) {
  const actual = dsl.edges.filter((edge) => edge.from === node.id).map((edge) => edge.outlet);
  for (const outlet of expected) if (!actual.includes(outlet)) errors.push(`${node.id}: requires ${outlet} outlet`);
  for (const outlet of actual) if (!expected.includes(outlet)) errors.push(`${node.id}: unexpected outlet ${outlet}`);
}

function collectReachable(dsl: CompiledWorkflow, startId: string) {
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

function findCycle(dsl: CompiledWorkflow) {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];
  const visit = (nodeId: string): string[] | undefined => {
    if (visiting.has(nodeId)) return [...stack.slice(stack.indexOf(nodeId)), nodeId];
    if (visited.has(nodeId)) return undefined;
    visiting.add(nodeId);
    stack.push(nodeId);
    for (const edge of dsl.edges.filter((item) => item.from === nodeId)) {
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

function messageOf(error: unknown) { return error instanceof Error ? error.message : String(error); }

function result(errors: string[], warnings: string[]): WorkflowValidationResult {
  const diagnostics: WorkflowDiagnostic[] = [
    ...errors.map((message) => ({ code: "WORKFLOW_INVALID", severity: "error" as const, message })),
    ...warnings.map((message) => ({ code: "WORKFLOW_WARNING", severity: "warning" as const, message })),
  ];
  return { ok: errors.length === 0, diagnostics, errors, warnings };
}

import { z } from "zod";
import type { FieldBinding, JsonSchema, WorkflowDsl, WorkflowNode, WorkflowValidationResult } from "../../shared/types";
import { formatSchemaValueTypes, schemaTypesCompatible, schemaValueTypes } from "../../shared/schema-types";
import { createDefaultNodeDefinitions } from "../nodes/core/node-definitions";
import { assertValidSchema, validateJsonValue } from "../nodes/core/json-schema";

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
  type: z.enum(["start", "agent", "shell", "if", "parallel", "join", "loop", "approval", "report", "verify"]),
  name: z.string().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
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
  timeoutSec: z.number().int().positive().max(86_400).optional(),
  retry: retrySchema
});

const workflowSchema = z.object({
  schemaVersion: z.literal("0.3"),
  version: z.number().int().min(1),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  status: z.enum(["draft", "published", "archived"]),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  state: z.object({ channels: z.record(z.unknown()) }).optional(),
  nodes: z.array(nodeSchema).min(1),
  edges: z.array(z.object({ id: z.string().min(1), from: z.string().min(1), to: z.string().min(1), outlet: z.string().min(1) })),
  settings: z.object({
    maxConcurrency: z.number().int().min(1).max(32),
    defaultTimeoutSec: z.number().int().positive().max(86_400),
    workspaceMode: z.enum(["shared", "isolatedPerRun", "isolatedPerBranch"])
  })
});

export function validateWorkflowDslStrict(dsl: WorkflowDsl): WorkflowValidationResult {
  const parsed = workflowSchema.safeParse(dsl);
  const errors = parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  const warnings: string[] = [];
  if (!parsed.success) return { ok: false, errors, warnings };

  const definitions = createDefaultNodeDefinitions();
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
    errors.push(...definitions.get(node.type).validate(node));
    validateBindings(dsl, node, errors);
    validateStateWrites(dsl, node, errors);
  }

  for (const [name, channel] of Object.entries(dsl.state?.channels ?? {})) {
    for (const path of findSchemaTitles(channel.schema, `state.channels.${name}.schema`)) errors.push(`${path}: title is not supported; the UI displays property keys`);
  }

  const startNodes = dsl.nodes.filter((node) => node.type === "start");
  if (startNodes.length !== 1) errors.push("Workflow must have exactly one start node");
  for (const edge of dsl.edges) {
    if (edgeIds.has(edge.id)) errors.push(`Duplicate edge id: ${edge.id}`);
    edgeIds.add(edge.id);
    const source = dsl.nodes.find((node) => node.id === edge.from);
    if (!source) errors.push(`Edge ${edge.id} has unknown from node ${edge.from}`);
    if (!nodeIds.has(edge.to)) errors.push(`Edge ${edge.id} has unknown to node ${edge.to}`);
    if (source) {
      const outlets = source.type === "parallel"
        ? dsl.edges.filter((item) => item.from === source.id).map((item) => item.outlet)
        : definitions.get(source.type).outlets(source.config);
      if (!outlets.includes(edge.outlet)) errors.push(`Edge ${edge.id}: outlet ${edge.outlet} is not valid for ${source.type}`);
    }
  }

  const start = startNodes[0];
  if (start && schemaHasProperty(start.io.inputSchema, "repoPath")) {
    errors.push(`${start.id}: Start input repoPath is not supported; configure cwd on each Agent node`);
  }
  if (start && schemaHasProperty(start.io.inputSchema, "folder")) {
    errors.push(`${start.id}: Start input folder is not supported; configure cwd on each Agent node`);
  }
  if (start && dsl.edges.some((edge) => edge.to === start.id)) errors.push(`${start.id}: Start cannot have incoming edges`);
  if (start) {
    const reachable = collectReachable(dsl, start.id);
    for (const node of dsl.nodes) if (!reachable.has(node.id)) warnings.push(`${node.id}: node is not reachable from Start`);
  }

  validateControlRegions(dsl, errors);
  validateActionRoutes(dsl, warnings);
  const cycle = findIllegalCycle(dsl);
  if (cycle) errors.push(`Illegal cycle detected: ${cycle.join(" -> ")}. Use a Loop body region.`);
  return { ok: errors.length === 0, errors, warnings };
}

function validateBindings(dsl: WorkflowDsl, node: WorkflowNode, errors: string[]) {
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
  validateRequiredInputBindings(node, errors);
}

function validatePathBindingType(dsl: WorkflowDsl, node: WorkflowNode, binding: FieldBinding, errors: string[]) {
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

function sourceSchemasForPath(dsl: WorkflowDsl, node: WorkflowNode, path: string): Array<{ schema: JsonSchema; nodeName: string }> {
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

function validateCurrentNodeContract(node: WorkflowNode, errors: string[]) {
  if ("harness" in node.config) errors.push(`${node.id}.config.harness: field is not supported`);
  if (node.type === "start") {
    if ("inputSchema" in node.config) errors.push(`${node.id}.config.inputSchema: field is not supported; use io.inputSchema`);
    const output = recordValue(node.config.output);
    if (output && "outputSchema" in output) errors.push(`${node.id}.config.output.outputSchema: field is not supported; use io.outputSchema`);
  }
  if (node.type === "agent") {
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
  if (node.type === "shell" || node.type === "verify") {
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

function validateRequiredInputBindings(node: WorkflowNode, errors: string[]) {
  if (node.type === "start") return;
  const required = Array.isArray(node.io.inputSchema.required) ? node.io.inputSchema.required.map(String) : [];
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

function validateTemplate(binding: FieldBinding, nodeId: string, errors: string[]) {
  if (binding.value.kind !== "template") return;
  for (const match of binding.value.source.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
    if (!/^(source|steps|state|branch|loop|runtime)(?:\.|\[|$)/.test(match[1].trim())) errors.push(`${nodeId}: unsupported template expression ${match[1].trim()}`);
  }
}

function validateStateWrites(dsl: WorkflowDsl, node: WorkflowNode, errors: string[]) {
  for (const write of node.io.stateWrites ?? []) {
    if (!dsl.state?.channels[write.channel]) errors.push(`${node.id}: stateWrites references unknown channel ${write.channel}`);
  }
}

function validateActionRoutes(dsl: WorkflowDsl, warnings: string[]) {
  for (const node of dsl.nodes.filter((item) => ["agent", "shell", "verify"].includes(item.type))) {
    const outlets = new Set(dsl.edges.filter((edge) => edge.from === node.id).map((edge) => edge.outlet));
    if (!outlets.has("success")) warnings.push(`${node.id}: action has no Success path`);
    if (!outlets.has("failure")) warnings.push(`${node.id}: unhandled failure will fail the run`);
  }
}

function validateControlRegions(dsl: WorkflowDsl, errors: string[]) {
  for (const node of dsl.nodes.filter((item) => item.type === "if")) {
    requireOutlets(dsl, node, ["true", "false"], errors);
  }
  for (const node of dsl.nodes.filter((item) => item.type === "parallel")) {
    const outgoing = dsl.edges.filter((edge) => edge.from === node.id);
    if (outgoing.length < 2) errors.push(`${node.id}: Parallel requires at least two branches`);
    if (new Set(outgoing.map((edge) => edge.outlet)).size !== outgoing.length) errors.push(`${node.id}: Parallel branch outlets must be unique`);
    const joinId = String(node.config.joinId ?? "");
    const join = dsl.nodes.find((item) => item.id === joinId);
    if (!joinId || join?.type !== "join") errors.push(`${node.id}: Parallel requires config.joinId referencing a Join`);
    else for (const edge of outgoing) if (!pathReaches(dsl, edge.to, join.id)) errors.push(`${node.id}: branch ${edge.outlet} does not reach ${join.id}`);
  }
  for (const node of dsl.nodes.filter((item) => item.type === "loop")) {
    requireOutlets(dsl, node, ["body", "done"], errors);
    const max = Number(node.config.maxIterations ?? 0);
    if (!Number.isInteger(max) || max < 1 || max > 1000) errors.push(`${node.id}: maxIterations must be between 1 and 1000`);
    const body = dsl.edges.find((edge) => edge.from === node.id && edge.outlet === "body");
    if (body && !pathReaches(dsl, body.to, node.id)) errors.push(`${node.id}: Loop body must return to the Loop node`);
  }
}

function requireOutlets(dsl: WorkflowDsl, node: WorkflowNode, expected: string[], errors: string[]) {
  const actual = dsl.edges.filter((edge) => edge.from === node.id).map((edge) => edge.outlet);
  for (const outlet of expected) if (!actual.includes(outlet)) errors.push(`${node.id}: requires ${outlet} outlet`);
  for (const outlet of actual) if (!expected.includes(outlet)) errors.push(`${node.id}: unexpected outlet ${outlet}`);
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

function pathReaches(dsl: WorkflowDsl, startId: string, targetId: string) {
  const queue = [startId];
  const seen = new Set<string>();
  while (queue.length) {
    const current = queue.shift();
    if (!current || seen.has(current)) continue;
    if (current === targetId) return true;
    seen.add(current);
    const node = dsl.nodes.find((item) => item.id === current);
    if (node?.type === "parallel" || (node?.type === "join" && node.id !== targetId)) continue;
    for (const edge of dsl.edges.filter((item) => item.from === current)) queue.push(edge.to);
  }
  return false;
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
      if (node?.type === "loop" && edge.outlet === "body") continue;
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

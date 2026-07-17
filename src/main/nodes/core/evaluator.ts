import vm from "node:vm";
import type { BindingValue, FieldBinding, JsonValue } from "../../../shared/types";

export interface EvaluationContext {
  source?: { executionId: string; nodeId: string; output: JsonValue };
  steps: Readonly<Record<string, { executionId: string; status: string; output: JsonValue }>>;
  state: {
    run: Readonly<Record<string, JsonValue>>;
    scope: Readonly<Record<string, JsonValue>>;
  };
  input?: JsonValue;
  output?: JsonValue;
  arrivals?: ReadonlyArray<JsonValue>;
  branch?: { id: string };
  loop?: { iteration: number; item?: JsonValue; accumulator?: JsonValue };
  runtime: {
    runId: string;
    nodeId: string;
    executionId: string;
    attempt: number;
    workspaceRoot: string;
  };
}

const expressionLimit = 16_384;

export function evaluateBinding(value: BindingValue, context: EvaluationContext): JsonValue | undefined {
  if (value.kind === "default") return undefined;
  if (value.kind === "literal") return structuredClone(value.value);
  if (value.kind === "path") return cloneJson(readPath(context, value.source));
  if (value.kind === "template") return renderTemplate(value.source, context);
  return cloneJson(evaluateExpression(value.source, context));
}

export function resolveBindings(bindings: FieldBinding[], context: EvaluationContext): JsonValue {
  let result: JsonValue = {};
  for (const binding of bindings) {
    const value = evaluateBinding(binding.value, context);
    if (value === undefined) {
      if (binding.optional || binding.value.kind === "default") continue;
      throw new Error(`BINDING_SOURCE_MISSING: ${binding.target}`);
    }
    result = setJsonPointer(result, binding.target, value);
  }
  return result;
}

export function evaluateExpression(source: string, context: EvaluationContext): JsonValue {
  if (!source.trim()) return null;
  if (source.length > expressionLimit) throw new Error("EXPRESSION_TOO_LARGE");
  const sandbox = Object.create(null) as Record<string, unknown>;
  Object.assign(sandbox, structuredClone(context), {
    Date: undefined,
    Math: undefined,
    Intl: undefined,
    performance: undefined,
    crypto: undefined,
    process: undefined,
    require: undefined,
    json: (value: unknown) => JSON.stringify(value),
    len: (value: unknown) => Array.isArray(value) || typeof value === "string" ? value.length : value && typeof value === "object" ? Object.keys(value).length : 0,
    has: (value: unknown, key: string) => Boolean(value && typeof value === "object" && key in value),
    coalesce: (...values: unknown[]) => values.find((value) => value !== undefined && value !== null),
    match: (value: unknown, pattern: string) => new RegExp(pattern).test(String(value)),
    math: Object.freeze({ abs: Math.abs, ceil: Math.ceil, floor: Math.floor, max: Math.max, min: Math.min, round: Math.round }),
    time: Object.freeze({ parse: (value: string) => Date.parse(value) })
  });
  const script = new vm.Script(`"use strict"; (${source})`, { filename: "workflow-expression.js" });
  const value = script.runInNewContext(sandbox, { timeout: 50, contextCodeGeneration: { strings: false, wasm: false } });
  return ensureJson(value);
}

export function evaluateCondition(source: string, context: EvaluationContext) {
  return Boolean(evaluateExpression(source, context));
}

export function renderTemplate(template: string, context: EvaluationContext) {
  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression: string) => {
    const value = evaluateExpression(expression.trim(), context);
    if (value === null) return "";
    return typeof value === "string" ? value : JSON.stringify(value);
  });
}

export function readPath(source: unknown, path: string): unknown {
  const parts = tokenizePath(path);
  return parts.reduce<unknown>((current, key) => {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    return (current as Record<string, unknown>)[key];
  }, source);
}

function tokenizePath(path: string) {
  const normalized = path.replace(/\[['"]([^'"]+)['"]\]/g, ".$1").replace(/\[(\d+)\]/g, ".$1");
  return normalized.split(".").filter(Boolean);
}

function setJsonPointer(root: JsonValue, pointer: string, value: JsonValue): JsonValue {
  if (pointer === "") return structuredClone(value);
  if (!pointer.startsWith("/")) throw new Error(`INVALID_JSON_POINTER: ${pointer}`);
  const result = root && typeof root === "object" && !Array.isArray(root) ? structuredClone(root) : {};
  const parts = pointer.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current = result as Record<string, JsonValue>;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const key = parts[index];
    const next = current[key];
    if (!next || typeof next !== "object" || Array.isArray(next)) current[key] = {};
    current = current[key] as Record<string, JsonValue>;
  }
  current[parts.at(-1)!] = structuredClone(value);
  return result;
}

function ensureJson(value: unknown): JsonValue {
  if (value === undefined || typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    throw new Error("EXPRESSION_RESULT_NOT_JSON");
  }
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function cloneJson(value: unknown): JsonValue | undefined {
  return value === undefined ? undefined : ensureJson(value);
}

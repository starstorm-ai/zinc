import type { JsonValue } from "@any-harness/core";
import type { BindingValue, FieldBinding } from "@any-harness/node-schema";

export interface EvaluationContext {
  source?: { attemptId: string; nodeId: string; output: JsonValue };
  steps: Readonly<Record<string, { attemptId: string; status: string; output: JsonValue }>>;
  state: { run: Readonly<Record<string, JsonValue>>; scope: Readonly<Record<string, JsonValue>> };
  input?: JsonValue;
  output?: JsonValue;
  arrivals?: ReadonlyArray<JsonValue>;
  branch?: { id: string };
  loop?: { iteration: number; item?: JsonValue; accumulator?: JsonValue };
  runtime: {
    runId: string;
    nodeId: string;
    attemptId: string;
    attempt: number;
    workspaceRoot: string;
  };
}

export interface ExpressionEvaluator {
  evaluate(source: string, context: EvaluationContext): JsonValue;
}

export function evaluateBinding(value: BindingValue, context: EvaluationContext, expressions: ExpressionEvaluator): JsonValue | undefined {
  if (value.kind === "default") return undefined;
  if (value.kind === "literal") return structuredClone(value.value);
  if (value.kind === "path") return cloneJson(readPath(context, value.source));
  if (value.kind === "template") return renderTemplate(value.source, context, expressions);
  return cloneJson(expressions.evaluate(value.source, context));
}

export function resolveBindings(bindings: FieldBinding[], context: EvaluationContext, expressions: ExpressionEvaluator): JsonValue {
  let result: JsonValue = {};
  for (const binding of bindings) {
    const value = evaluateBinding(binding.value, context, expressions);
    if (value === undefined) {
      if (binding.optional || binding.value.kind === "default") continue;
      throw new Error(`BINDING_SOURCE_MISSING: ${binding.target}`);
    }
    result = setJsonPointer(result, binding.target, value);
  }
  return result;
}

export function evaluateCondition(source: string, context: EvaluationContext, expressions: ExpressionEvaluator) {
  return Boolean(expressions.evaluate(source, context));
}

export function renderTemplate(template: string, context: EvaluationContext, expressions: ExpressionEvaluator) {
  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression: string) => {
    const value = expressions.evaluate(expression.trim(), context);
    if (value === null) return "";
    return typeof value === "string" ? value : JSON.stringify(value);
  });
}

export function readPath(source: unknown, path: string): unknown {
  const normalized = path.replace(/\[['"]([^'"]+)['"]\]/g, ".$1").replace(/\[(\d+)\]/g, ".$1");
  return normalized.split(".").filter(Boolean).reduce<unknown>((current, key) => {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    return (current as Record<string, unknown>)[key];
  }, source);
}

function setJsonPointer(root: JsonValue, pointer: string, value: JsonValue): JsonValue {
  if (pointer === "") return structuredClone(value);
  if (!pointer.startsWith("/")) throw new Error(`INVALID_JSON_POINTER: ${pointer}`);
  const result = root && typeof root === "object" && !Array.isArray(root) ? structuredClone(root) as Record<string, JsonValue> : {};
  const parts = pointer.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current = result;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const key = parts[index];
    const next = current[key];
    if (!next || typeof next !== "object" || Array.isArray(next)) current[key] = {};
    current = current[key] as Record<string, JsonValue>;
  }
  current[parts.at(-1)!] = structuredClone(value);
  return result;
}

function cloneJson(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") throw new Error("EXPRESSION_RESULT_NOT_JSON");
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

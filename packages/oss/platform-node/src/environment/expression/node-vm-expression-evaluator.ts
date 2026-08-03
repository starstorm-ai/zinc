import vm from "node:vm";
import type { JsonValue } from "@any-harness/core";
import type { EvaluationContext, ExpressionEvaluator } from "@any-harness/execution-engine";

export interface NodeVmExpressionEvaluatorOptions {
  timeoutMs?: number;
}

export class NodeVmExpressionEvaluator implements ExpressionEvaluator {
  private readonly timeoutMs: number;

  constructor(options: NodeVmExpressionEvaluatorOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 50;
  }

  evaluate(source: string, context: EvaluationContext): JsonValue {
    const sandbox = cloneAndFreeze(context);
    const result = new vm.Script(`(${source})`, { filename: "workflow-expression.vm" }).runInNewContext(
      sandbox,
      { timeout: this.timeoutMs, contextCodeGeneration: { strings: false, wasm: false } },
    );
    if (result === undefined || typeof result === "function" || typeof result === "symbol" || typeof result === "bigint") {
      throw new Error("EXPRESSION_RESULT_NOT_JSON");
    }
    return JSON.parse(JSON.stringify(result)) as JsonValue;
  }
}

function cloneAndFreeze(context: EvaluationContext): Record<string, unknown> {
  const clone = structuredClone(context) as unknown as Record<string, unknown>;
  return deepFreeze(clone);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

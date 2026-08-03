import { describe, expect, it } from "vitest";
import type { EvaluationContext } from "@any-harness/execution-engine";
import { NodeVmExpressionEvaluator } from "./node-vm-expression-evaluator";

const context: EvaluationContext = {
  steps: {},
  state: { run: { count: 2 }, scope: { count: 2 } },
  input: { increment: 3 },
  runtime: {
    runId: "run-1",
    nodeId: "node-1",
    attemptId: "attempt-1",
    attempt: 1,
    workspaceRoot: "/workspace",
  },
};

describe("NodeVmExpressionEvaluator", () => {
  it("evaluates JSON expressions against an isolated context", () => {
    const evaluator = new NodeVmExpressionEvaluator();
    expect(evaluator.evaluate("state.run.count + input.increment", context)).toBe(5);
    expect(context.state.run.count).toBe(2);
  });

  it("blocks dynamic code generation and host process access", () => {
    const evaluator = new NodeVmExpressionEvaluator();
    expect(() => evaluator.evaluate("({}).constructor.constructor('return process')()", context)).toThrow();
  });

  it("terminates non-returning expressions", () => {
    const evaluator = new NodeVmExpressionEvaluator({ timeoutMs: 10 });
    expect(() => evaluator.evaluate("(() => { while (true) {} })()", context)).toThrow(/timed out/i);
  });
});

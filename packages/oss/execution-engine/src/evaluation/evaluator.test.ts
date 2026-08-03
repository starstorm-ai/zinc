import { describe, expect, it, vi } from "vitest";
import { evaluateBinding, readPath, renderTemplate, resolveBindings, type EvaluationContext, type ExpressionEvaluator } from "./evaluator";

const context: EvaluationContext = {
  source: { attemptId: "attempt-upstream", nodeId: "start", output: { task: "Ship it", count: 2 } },
  steps: {},
  state: { run: { owner: "Ada" }, scope: {} },
  runtime: { runId: "run-1", nodeId: "agent", attemptId: "attempt-1", attempt: 1, workspaceRoot: "/workspace" },
};
const expressions: ExpressionEvaluator = {
  evaluate: vi.fn((source: string) => source === "source.output.count + 1" ? 3 : readPath(context, source) as never),
};

describe("workflow evaluator", () => {
  it("resolves paths, templates and expressions through one context", () => {
    expect(resolveBindings([
      { target: "/task", value: { kind: "path", source: "source.output.task" } },
      { target: "/message", value: { kind: "template", source: "{{ state.run.owner }}: {{ source.output.task }}" } },
      { target: "/next", value: { kind: "expression", language: "javascript", source: "source.output.count + 1" } },
    ], context, expressions)).toEqual({ task: "Ship it", message: "Ada: Ship it", next: 3 });
  });

  it("does not invoke the expression adapter for literal and path bindings", () => {
    vi.mocked(expressions.evaluate).mockClear();
    expect(evaluateBinding({ kind: "literal", value: { ok: true } }, context, expressions)).toEqual({ ok: true });
    expect(evaluateBinding({ kind: "path", source: "source.output.task" }, context, expressions)).toBe("Ship it");
    expect(expressions.evaluate).not.toHaveBeenCalled();
  });

  it("renders JSON values deterministically in templates", () => {
    expect(renderTemplate("Owner {{ state.run.owner }}", context, expressions)).toBe("Owner Ada");
  });
});

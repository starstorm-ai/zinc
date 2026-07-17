import { describe, expect, it } from "vitest";
import { evaluateExpression, renderTemplate, resolveBindings, type EvaluationContext } from "./evaluator";

const context: EvaluationContext = {
  source: { executionId: "upstream-execution", nodeId: "start", output: { task: "Ship it", count: 2 } },
  steps: {},
  state: { run: { owner: "Ada" }, scope: { owner: "Ada" } },
  runtime: { runId: "run-1", nodeId: "agent", executionId: "execution-1", attempt: 1, workspaceRoot: "/workspace" }
};

describe("workflow evaluator", () => {
  it("uses the same context for paths, templates and expressions", () => {
    expect(resolveBindings([
      { target: "/task", value: { kind: "path", source: "source.output.task" } },
      { target: "/message", value: { kind: "template", source: "{{ state.run.owner }}: {{ source.output.task }}" } },
      { target: "/next", value: { kind: "expression", language: "javascript", source: "source.output.count + 1" } }
    ], context)).toEqual({ task: "Ship it", message: "Ada: Ship it", next: 3 });
    expect(renderTemplate("Owner {{ state.run.owner }}", context)).toBe("Owner Ada");
  });

  it("blocks nondeterministic globals and dynamic code generation", () => {
    expect(() => evaluateExpression("Date.now()", context)).toThrow();
    expect(() => evaluateExpression("Math.random()", context)).toThrow();
    expect(() => evaluateExpression("({}).constructor.constructor('return process')()", context)).toThrow();
  });

  it("terminates runaway expressions", () => {
    expect(() => evaluateExpression("(() => { while (true) {} })()", context)).toThrow();
  });
});

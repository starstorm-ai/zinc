import { describe, expect, it } from "vitest";
import { evaluateExpression, renderTemplate, resolveBindings, type EvaluationContext } from "./evaluator";

const context: EvaluationContext = {
  source: { executionId: "upstream-execution", nodeId: "start", output: { task: "Ship it", count: 2, items: ["a", "b"], metadata: { ready: true } } },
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
    expect(evaluateExpression("typeof fetch", context)).toBe("undefined");
  });

  it("provides the documented deterministic helper API", () => {
    expect(evaluateExpression(`({
      size: len(source.output.items),
      ready: has(source.output.metadata, "ready"),
      fallback: coalesce(null, source.output.task, "Fallback"),
      matched: match(source.output.task, "^Ship"),
      maximum: math.max(source.output.count, 5),
      timestamp: time.parse("1970-01-01T00:00:00Z"),
      serialized: json({ ok: true }),
      message: \`Task: \${source.output.task}\`
    })`, context)).toEqual({
      size: 2,
      ready: true,
      fallback: "Ship it",
      matched: true,
      maximum: 5,
      timestamp: 0,
      serialized: '{"ok":true}',
      message: "Task: Ship it"
    });
  });

  it("terminates runaway expressions", () => {
    expect(() => evaluateExpression("(() => { while (true) {} })()", context)).toThrow();
  });
});

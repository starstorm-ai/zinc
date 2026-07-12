import { describe, expect, it } from "vitest";
import { createDefaultWorkflowGraph } from "./default-workflow";
import { compileUiGraphToDsl, validateWorkflowDsl } from "./workflow-service";

describe("workflow validation", () => {
  it("accepts the built-in executable demo workflow", () => {
    const dsl = compileUiGraphToDsl(createDefaultWorkflowGraph());
    expect(validateWorkflowDsl(dsl)).toMatchObject({ ok: true, errors: [] });
  });

  it("rejects an if node without true and false outlets", () => {
    const graph = createDefaultWorkflowGraph();
    graph.nodes.push({ id: "gate", type: "if", name: "Gate", config: {}, x: 100, y: 300 });
    graph.edges.push({ id: "e_report_gate", from: "report", to: "gate" });
    const validation = validateWorkflowDsl(compileUiGraphToDsl(graph));
    expect(validation.ok).toBe(false);
    expect(validation.errors.join("\n")).toContain("if node requires true and false outlets");
  });
});

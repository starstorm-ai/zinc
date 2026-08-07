import { describe, expect, it } from "vitest";
import { createDefaultWorkflowGraph } from "../authoring/default-workflow";
import { compileWorkflow, documentFromEditableGraph } from "./workflow-document";

describe("compileWorkflow", () => {
  it("upgrades an existing Agent input contract so prompt can be replaced by systemPrompt", () => {
    const graph = createDefaultWorkflowGraph();
    graph.nodes[0].io.inputSchema.required = ["prompt", "cwd"];
    const document = documentFromEditableGraph(graph, {
      revision: 1,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    });

    const compiled = compileWorkflow(document);

    expect(compiled.nodes[0].io.inputSchema.required).toEqual(["cwd"]);
    expect(compiled.nodes[0].io.inputSchema.anyOf).toEqual([
      { required: ["prompt"] },
      { required: ["systemPrompt"], properties: { systemPrompt: { minLength: 1 } } },
    ]);
  });
});

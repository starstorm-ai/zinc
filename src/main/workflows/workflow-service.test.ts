import { describe, expect, it } from "vitest";
import { createMemoryStore, startNode, workflowGraph } from "../testing/runtime-fixtures";
import { WorkflowService } from "./workflow-service";

describe("WorkflowService DSL 0.3", () => {
  it("publishes immutable 0.3 definitions without top-level workflow input", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [startNode(), { id: "done", type: "report" }],
      edges: [{ from: "start", to: "done", outlet: "default" }]
    });
    const draft = await service.createDraft({ graph });
    const version = await service.publish(draft.id);

    expect(version.dslJson.schemaVersion).toBe("0.3");
    expect(version.dslJson).not.toHaveProperty("inputs");
    expect(version.dslJson.nodes.every((node) => node.io.inputSchema && node.io.outputSchema)).toBe(true);
  });

  it("validates action routes and rejects invalid outlets", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [startNode(), { id: "work", type: "shell" }, { id: "done", type: "report" }],
      edges: [
        { from: "start", to: "work", outlet: "default" },
        { from: "work", to: "done", outlet: "default" }
      ]
    });
    const result = await service.validateGraph(graph);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("outlet default is not valid for shell");
  });

  it("validates stateWrites channels", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [startNode(), {
        id: "done", type: "report",
        io: { stateWrites: [{ channel: "missing", value: { kind: "literal", value: 1 } }] }
      }],
      edges: [{ from: "start", to: "done", outlet: "default" }]
    });
    const result = await service.validateGraph(graph);
    expect(result.errors).toContain("done: stateWrites references unknown channel missing");
  });

  it("rejects nodes whose required input fields have no binding", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [startNode(), { id: "agent", type: "agent", io: { bindings: [] } }],
      edges: [{ from: "start", to: "agent", outlet: "default" }]
    });
    const result = await service.validateGraph(graph);
    expect(result.errors).toContain("agent: required input /prompt has no binding");
  });

  it("gives a new Agent a prompt binding to the Start task output", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [startNode(), { id: "agent", type: "agent" }],
      edges: [{ from: "start", to: "agent", outlet: "default" }]
    });
    const draft = await service.createDraft({ graph });
    const agent = draft.draftGraphJson.nodes.find((node) => node.id === "agent");
    expect(agent?.io.bindings).toContainEqual({
      target: "/prompt",
      value: { kind: "template", source: "{{ coalesce(source.output.task, steps[\"start\"].output.task) }}" }
    });
  });
});

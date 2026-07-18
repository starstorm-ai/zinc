import { describe, expect, it } from "vitest";
import type { JsonSchema } from "../../shared/types";
import { createMemoryStore, startNode, workflowGraph } from "../testing/runtime-fixtures";
import { createDefaultWorkflowGraph } from "./default-workflow";
import { WorkflowService } from "./workflow-service";

describe("WorkflowService DSL 0.3", () => {
  it("uses folder as the default Start input parameter", () => {
    const start = createDefaultWorkflowGraph().nodes.find((node) => node.type === "start")!;
    const properties = start.io.inputSchema.properties as Record<string, unknown>;

    expect(properties).toHaveProperty("folder");
    expect(properties).not.toHaveProperty("repoPath");
    expect(start.io.inputSchema.required).toContain("folder");
  });

  it("renames a stored Start repoPath parameter to folder when loading", async () => {
    const service = new WorkflowService(createMemoryStore());
    const legacySchema = {
      type: "object",
      properties: { task: { type: "string" }, repoPath: { type: "string", title: "Project folder" } },
      required: ["task", "repoPath"],
      additionalProperties: false
    };
    const draft = await service.createDraft({ graph: workflowGraph({ nodes: [startNode(legacySchema)], edges: [] }) });
    const loaded = await service.getWorkflow(draft.id);
    const start = loaded.draftGraphJson.nodes.find((node) => node.type === "start")!;
    const inputProperties = start.io.inputSchema.properties as Record<string, unknown>;
    const outputProperties = start.io.outputSchema.properties as Record<string, unknown>;

    expect(inputProperties).toHaveProperty("folder");
    expect(inputProperties).not.toHaveProperty("repoPath");
    expect(outputProperties).toHaveProperty("folder");
    expect(start.io.inputSchema.required).toEqual(["task", "folder"]);
    expect((start.config.inputSchema as JsonSchema).properties).toEqual(inputProperties);
  });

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

  it("rejects an Object output bound to an Agent Text prompt", async () => {
    const service = new WorkflowService(createMemoryStore());
    const firstOutputSchema = {
      type: "object",
      properties: {
        summary: { type: "string" },
        result: { type: "object", properties: { message: { type: "string" } }, additionalProperties: false }
      },
      additionalProperties: false
    };
    const graph = workflowGraph({
      nodes: [
        startNode(),
        { id: "first", type: "agent", name: "First Agent", io: { outputSchema: firstOutputSchema } },
        { id: "second", type: "agent", name: "Second Agent", io: { bindings: [{ target: "/prompt", value: { kind: "path", source: "source.output.result" } }] } }
      ],
      edges: [
        { from: "start", to: "first", outlet: "default" },
        { from: "first", to: "second", outlet: "success" }
      ]
    });

    const invalid = await service.validateGraph(graph);
    expect(invalid.errors).toContain("second: binding /prompt expects Text, but source.output.result from First Agent provides Object");

    graph.nodes.find((node) => node.id === "second")!.io.bindings = [{ target: "/prompt", value: { kind: "path", source: "source.output.result.message" } }];
    const valid = await service.validateGraph(graph);
    expect(valid.errors.some((error) => error.includes("binding /prompt expects"))).toBe(false);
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
      value: { kind: "path", source: "source.output.task" }
    });
  });
});

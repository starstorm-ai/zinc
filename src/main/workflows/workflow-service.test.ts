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
    expect(properties.task).not.toHaveProperty("title");
    expect(properties.folder).not.toHaveProperty("title");
  });

  it("rejects repoPath without migrating it to folder", async () => {
    const service = new WorkflowService(createMemoryStore());
    const legacySchema = {
      type: "object",
      properties: { task: { type: "string" }, repoPath: { type: "string" } },
      required: ["task", "repoPath"],
      additionalProperties: false
    };
    const draft = await service.createDraft({ graph: workflowGraph({ nodes: [startNode(legacySchema)], edges: [] }) });
    const loaded = await service.getWorkflow(draft.id);
    const start = loaded.draftGraphJson.nodes.find((node) => node.type === "start")!;
    const inputProperties = start.io.inputSchema.properties as Record<string, unknown>;
    const validation = await service.validateDraft(draft.id);

    expect(inputProperties).toHaveProperty("repoPath");
    expect(inputProperties).not.toHaveProperty("folder");
    expect(validation.errors).toContain("start: Start input repoPath is not supported; use folder");
  });

  it("rejects Schema titles without rewriting them", async () => {
    const service = new WorkflowService(createMemoryStore());
    const schema = {
      title: "Start input",
      type: "object",
      properties: {
        task: { title: "Task", type: "string" },
        metadata: {
          title: "Metadata",
          type: "object",
          properties: { label: { title: "Label", type: "string" } },
          default: { title: "Keep this business value" }
        }
      },
      required: ["task"],
      additionalProperties: false
    };
    const draft = await service.createDraft({ graph: workflowGraph({ nodes: [startNode(schema)], edges: [] }) });
    const start = draft.draftGraphJson.nodes.find((node) => node.type === "start")!;
    const properties = start.io.inputSchema.properties as Record<string, JsonSchema>;

    const validation = await service.validateDraft(draft.id);
    expect(start.io.inputSchema).toHaveProperty("title", "Start input");
    expect(properties.task).toHaveProperty("title", "Task");
    expect(properties.metadata).toHaveProperty("title", "Metadata");
    expect((properties.metadata.properties as Record<string, JsonSchema>).label).toHaveProperty("title", "Label");
    expect(properties.metadata.default).toEqual({ title: "Keep this business value" });
    expect(validation.errors).toContain("start.io.inputSchema.properties.task.title: title is not supported; the UI displays property keys");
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

  it("rejects legacy config Schema fields instead of normalizing them", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [
        { ...startNode(), config: { trigger: "manual", inputSchema: { type: "object" }, output: { mode: "passthrough", outputSchema: { type: "object" } } } },
        { id: "agent", type: "agent", config: { result: { mode: "structuredRequired", dataSchema: { type: "object" } } } }
      ],
      edges: [{ from: "start", to: "agent", outlet: "default" }]
    });
    const validation = await service.validateGraph(graph);

    expect(validation.errors).toContain("start.config.inputSchema: field is not supported; use io.inputSchema");
    expect(validation.errors).toContain("start.config.output.outputSchema: field is not supported; use io.outputSchema");
    expect(validation.errors).toContain("agent.config.result.dataSchema: field is not supported; use io.outputSchema.properties.result");
  });

  it("keeps resolved schemas only in io when compiling the execution DSL", async () => {
    const service = new WorkflowService(createMemoryStore());
    const resultSchema = { type: "object", properties: { plan: { type: "string" } }, required: ["plan"], additionalProperties: false };
    const graph = workflowGraph({
      nodes: [
        startNode(),
        {
          id: "agent",
          type: "agent",
          config: { result: { mode: "structuredRequired" } },
          io: {
            outputSchema: {
              type: "object",
              properties: {
                status: { enum: ["pass", "failure", "partial", "blocked"] },
                summary: { type: "string" },
                result: resultSchema
              },
              required: ["status", "summary"],
              additionalProperties: true
            }
          }
        }
      ],
      edges: [{ from: "start", to: "agent", outlet: "default" }]
    });

    const draft = await service.createDraft({ graph });
    const version = await service.publish(draft.id);
    const start = version.dslJson.nodes.find((node) => node.type === "start")!;
    const agent = version.dslJson.nodes.find((node) => node.type === "agent")!;

    expect(start.config).not.toHaveProperty("inputSchema");
    expect(agent.config.result).toEqual({ mode: "structuredRequired" });
    expect(((agent.io.outputSchema.properties as Record<string, JsonSchema>).result)).toEqual(resultSchema);
  });

  it("exports one repository DSL with metadata and canvas coordinates", async () => {
    const service = new WorkflowService(createMemoryStore());
    const draft = await service.createDraft({ name: "Repository workflow", description: "Tracked with the project" });
    await service.publish(draft.id);
    const dsl = await service.exportDsl(draft.id);

    expect(dsl).toMatchObject({
      schemaVersion: "0.3",
      version: 2,
      id: draft.id,
      name: "Repository workflow",
      description: "Tracked with the project",
      status: "published"
    });
    expect(dsl.createdAt).toBeTruthy();
    expect(dsl.updatedAt).toBeTruthy();
    expect(dsl.nodes[0]).toMatchObject({ id: "start", x: 80, y: 180 });
    expect(dsl).not.toHaveProperty("workflow");
    expect(dsl).not.toHaveProperty("versions");
    expect(dsl).not.toHaveProperty("draftGraphJson");
  });

  it("imports a published repository DSL without regenerating its identity or layout", async () => {
    const source = new WorkflowService(createMemoryStore());
    const draft = await source.createDraft({ name: "Portable" });
    await source.publish(draft.id);
    const dsl = await source.exportDsl(draft.id);
    dsl.nodes[0].x = 321;
    dsl.nodes[0].y = 654;

    const target = new WorkflowService(createMemoryStore());
    const imported = await target.importDsl(dsl);
    const runnable = await target.getRunnableVersion(dsl.id);

    expect(imported).toMatchObject({ id: dsl.id, dslVersion: dsl.version });
    expect(imported.draftGraphJson.nodes[0]).toMatchObject({ x: 321, y: 654 });
    expect(runnable.version).toBe(dsl.version);
  });

  it("rejects a changed repository DSL when the same workflow id exists", async () => {
    const service = new WorkflowService(createMemoryStore());
    const draft = await service.createDraft({ name: "Stable identity" });
    await service.publish(draft.id);
    const dsl = await service.exportDsl(draft.id);

    await expect(service.importDsl({ ...dsl, version: dsl.version + 1, name: "Changed" }))
      .rejects.toThrow(`WORKFLOW_DSL_VERSION_CONFLICT: database version ${dsl.version} does not match imported DSL version ${dsl.version + 1}`);
  });

  it("refuses to run when the editable DSL no longer matches the published database snapshot", async () => {
    const service = new WorkflowService(createMemoryStore());
    const draft = await service.createDraft({ name: "Version check" });
    await service.publish(draft.id);
    const graph = structuredClone((await service.getWorkflow(draft.id)).draftGraphJson);
    graph.name = "Changed after publish";
    await service.updateDraft(draft.id, graph);

    await expect(service.getRunnableVersion(draft.id)).rejects.toThrow("WORKFLOW_DSL_VERSION_CONFLICT");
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

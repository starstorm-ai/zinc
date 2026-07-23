import { describe, expect, it } from "vitest";
import type { JsonSchema, WorkflowDsl } from "../../shared/types";
import { createMemoryStore, startNode, workflowGraph } from "../testing/runtime-fixtures";
import { createDefaultWorkflowGraph } from "./default-workflow";
import { WorkflowService } from "./workflow-service";
import { validateWorkflowDslStrict } from "./workflow-validator";

describe("WorkflowService DSL 0.3", () => {
  it("keeps repository paths out of the default Start input", () => {
    const start = createDefaultWorkflowGraph().nodes.find((node) => node.type === "start")!;
    const properties = start.io.inputSchema.properties as Record<string, unknown>;

    expect(properties).not.toHaveProperty("folder");
    expect(properties).not.toHaveProperty("repoPath");
    expect(start.io.inputSchema.required).toEqual(["task"]);
    expect(properties.task).not.toHaveProperty("title");
  });

  it("hard-removes folder from legacy Start schemas", async () => {
    const service = new WorkflowService(createMemoryStore());
    const legacySchema = {
      type: "object",
      properties: { task: { type: "string" }, folder: { type: "string" } },
      required: ["task", "folder"],
      additionalProperties: false
    };

    const workflow = await service.createDraft({ graph: workflowGraph({ nodes: [startNode(legacySchema)], edges: [] }) });
    const start = workflow.draftGraphJson.nodes.find((node) => node.type === "start")!;
    const inputProperties = start.io.inputSchema.properties as Record<string, unknown>;
    const outputProperties = start.io.outputSchema.properties as Record<string, unknown>;

    expect(inputProperties).not.toHaveProperty("folder");
    expect(outputProperties).not.toHaveProperty("folder");
    expect(start.io.inputSchema.required).toEqual(["task"]);
    expect(start.io.outputSchema.required).toEqual(["task"]);
  });

  it("rejects the removed Shell data input without migrating it", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [
        startNode(),
        {
          id: "shell",
          type: "shell",
          io: {
            inputSchema: {
              type: "object",
              properties: { command: { type: "string" }, data: { type: "object" } },
              required: ["command", "data"],
              additionalProperties: true
            },
            bindings: [
              { target: "/command", value: { kind: "literal", value: "node" } },
              { target: "/data", value: { kind: "path", source: "source.output" } }
            ]
          }
        }
      ],
      edges: [{ from: "start", to: "shell", outlet: "default" }]
    });

    const validation = await service.validateGraph(graph);

    expect(validation.errors).toContain("shell: Shell input data is not supported");
    expect(validation.errors).toContain("shell: Shell bindings cannot target removed data input");
  });

  it("rejects legacy Shell output envelopes and stdout parsers without migrating them", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [
        startNode(),
        {
          id: "shell",
          type: "shell",
          config: { output: { parse: "json" } },
          io: {
            outputSchema: {
              type: "object",
              properties: {
                status: { type: "string" },
                summary: { type: "string" },
                result: { type: "object" }
              },
              required: ["status", "summary"],
              additionalProperties: true
            }
          }
        }
      ],
      edges: [{ from: "start", to: "shell", outlet: "default" }]
    });

    const validation = await service.validateGraph(graph);

    expect(validation.errors).toContain("shell: Shell stdout parsing is not supported; consume stdout downstream");
    expect(validation.errors).toContain("shell: Shell outputSchema is fixed and cannot be customized");
  });

  it("rejects repository paths on Start without migrating them", async () => {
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
    expect(validation.errors).toContain("start: Start input repoPath is not supported; configure cwd on each Agent node");
  });

  it("rejects the removed Agent data and workspace inputs", async () => {
    const service = new WorkflowService(createMemoryStore());
    const legacyAgentInput = {
      type: "object",
      properties: {
        prompt: { type: "string" },
        data: { type: "object" },
        workspace: { type: "object" }
      },
      required: ["prompt", "workspace"],
      additionalProperties: false
    };
    const graph = workflowGraph({
      nodes: [
        startNode(),
        { id: "agent", type: "agent", io: {
          inputSchema: legacyAgentInput,
          bindings: [
            { target: "/prompt", value: { kind: "path", source: "source.output.task" } },
            { target: "/workspace/root", value: { kind: "literal", value: process.cwd() } }
          ]
        } }
      ],
      edges: [{ from: "start", to: "agent", outlet: "default" }]
    });

    const validation = await service.validateGraph(graph);

    expect(validation.errors).toContain("agent: Agent input data is not supported");
    expect(validation.errors).toContain("agent: Agent input workspace is not supported; use cwd");
    expect(validation.errors).toContain("agent: Agent bindings cannot target removed data or workspace inputs");
    expect(validation.errors).toContain("agent: Agent input schema must define cwd");
    expect(validation.errors).toContain("agent: Agent input cwd must be required");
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
      nodes: [startNode()],
      edges: []
    });
    const draft = await service.createDraft({ graph });
    const version = await service.publish(draft.id);

    expect(version.dslJson.schemaVersion).toBe("0.3");
    expect(version.dslJson).not.toHaveProperty("inputs");
    expect(version.dslJson.nodes.every((node) => node.io.inputSchema && node.io.outputSchema)).toBe(true);
  });

  it.each(["report", "verify"])("rejects removed %s nodes without compatibility", async (removedType) => {
    const service = new WorkflowService(createMemoryStore());
    const draft = await service.createDraft();
    const version = await service.publish(draft.id);
    const legacy = structuredClone(version.dslJson) as unknown as { nodes: Array<Record<string, unknown>> };
    legacy.nodes.push({ ...legacy.nodes[0], id: `legacy_${removedType}`, name: `Legacy ${removedType}`, type: removedType });

    const validation = validateWorkflowDslStrict(legacy as unknown as WorkflowDsl);

    expect(validation.ok).toBe(false);
    expect(validation.errors.some((error) => error.includes(`nodes.1.type`))).toBe(true);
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
    expect(validation.errors).toContain("agent.config.result.dataSchema: field is not supported; use io.outputSchema");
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
            bindings: [
              { target: "/prompt", value: { kind: "path", source: "source.output.task" } },
              { target: "/cwd", value: { kind: "literal", value: process.cwd() } }
            ],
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
    expect(agent.io.outputSchema).toEqual(resultSchema);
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
      nodes: [startNode(), { id: "work", type: "shell" }, { id: "done", type: "shell" }],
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
        id: "done", type: "shell",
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

  it("requires Agent cwd to come from the directory picker literal", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [startNode(), { id: "agent", type: "agent", io: { bindings: [
        { target: "/prompt", value: { kind: "path", source: "source.output.task" } },
        { target: "/cwd", value: { kind: "path", source: "runtime.workspaceRoot" } }
      ] } }],
      edges: [{ from: "start", to: "agent", outlet: "default" }]
    });

    const result = await service.validateGraph(graph);

    expect(result.errors).toContain("agent: Agent input cwd must be a selected directory literal");
  });

  it("rejects an Object output bound to an Agent Text prompt", async () => {
    const service = new WorkflowService(createMemoryStore());
    const firstOutputSchema = {
      type: "object",
      properties: { message: { type: "string" } },
      additionalProperties: false
    };
    const graph = workflowGraph({
      nodes: [
        startNode(),
        { id: "first", type: "agent", name: "First Agent", io: { outputSchema: firstOutputSchema } },
        { id: "second", type: "agent", name: "Second Agent", io: { bindings: [{ target: "/prompt", value: { kind: "path", source: "source.output" } }] } }
      ],
      edges: [
        { from: "start", to: "first", outlet: "default" },
        { from: "first", to: "second", outlet: "success" }
      ]
    });

    const invalid = await service.validateGraph(graph);
    expect(invalid.errors).toContain("second: binding /prompt expects Text, but source.output from First Agent provides Object");

    graph.nodes.find((node) => node.id === "second")!.io.bindings = [{ target: "/prompt", value: { kind: "path", source: "source.output.message" } }];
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
    expect(agent?.io.inputSchema).toMatchObject({
      properties: {
        systemPrompt: { type: "string" },
        prompt: { type: "string" },
        cwd: { type: "string" },
        skills: { type: "array", items: { type: "string" } },
        mcp: { type: "object" }
      },
      required: ["prompt", "cwd"]
    });
    expect(agent?.io.bindings).toEqual(expect.arrayContaining([
      { target: "/systemPrompt", value: { kind: "literal", value: "" } },
      { target: "/skills", value: { kind: "literal", value: [] } },
      { target: "/mcp", value: { kind: "literal", value: {} } }
    ]));
  });

  it("adds the current Agent input contract to an older draft without replacing existing bindings", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [startNode(), {
        id: "agent", type: "agent",
        io: {
          inputSchema: {
            type: "object",
            properties: { prompt: { type: "string" }, cwd: { type: "string" }, metadata: { type: "object" } },
            required: ["prompt", "cwd", "metadata"],
            additionalProperties: false
          },
          bindings: [
            { target: "/prompt", value: { kind: "literal", value: "Keep this prompt" } },
            { target: "/cwd", value: { kind: "literal", value: "/workspace" } },
            { target: "/metadata", value: { kind: "literal", value: { legacy: true } } }
          ],
          outputSchema: {}
        }
      }],
      edges: [{ from: "start", to: "agent", outlet: "default" }]
    });

    const draft = await service.createDraft({ graph });
    const agent = draft.draftGraphJson.nodes.find((node) => node.id === "agent")!;
    expect(agent.io.inputSchema.properties).toMatchObject({ systemPrompt: { type: "string" }, skills: { type: "array" }, mcp: { type: "object" } });
    expect(agent.io.inputSchema.properties).not.toHaveProperty("metadata");
    expect(agent.io.inputSchema.required).not.toContain("metadata");
    expect(agent.io.bindings.some((binding) => binding.target === "/metadata")).toBe(false);
    expect(agent.io.bindings).toContainEqual({ target: "/prompt", value: { kind: "literal", value: "Keep this prompt" } });
    expect(agent.io.bindings).toEqual(expect.arrayContaining([
      { target: "/systemPrompt", value: { kind: "literal", value: "" } },
      { target: "/skills", value: { kind: "literal", value: [] } },
      { target: "/mcp", value: { kind: "literal", value: {} } }
    ]));
  });
});

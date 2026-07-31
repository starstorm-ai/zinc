import { describe, expect, it } from "vitest";
import type { JsonSchema, UiWorkflowGraph, WorkflowDsl } from "../../shared/types";
import { createMemoryStore, workflowGraph } from "../testing/runtime-fixtures";
import { createDefaultWorkflowGraph } from "./default-workflow";
import { WorkflowService } from "./workflow-service";
import { validateWorkflowDslStrict } from "./workflow-validator";

describe("WorkflowService DSL 0.3", () => {
  it("creates a default workflow with an interactive Agent and no synthetic Start node", () => {
    const graph = createDefaultWorkflowGraph();
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0]).toMatchObject({ id: "agent", type: "agent", x: 80, y: 180 });
    expect(graph.settings.defaultTimeoutSec).toBe(3_600);
    expect(graph.nodes.some((node) => String(node.type) === "start")).toBe(false);
  });

  it("persists an Agent timeout override", async () => {
    const service = new WorkflowService(createMemoryStore());
    const draft = await service.createDraft();
    const graph = structuredClone(draft.draftGraphJson);
    graph.nodes[0].timeoutSec = 7_200;

    await service.updateDraft(draft.id, graph);

    expect((await service.getWorkflow(draft.id)).draftGraphJson.nodes[0].timeoutSec).toBe(7_200);
  });

  it("removes legacy Start nodes and their dangling edges while loading a draft", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = createDefaultWorkflowGraph() as unknown as {
      nodes: Array<Record<string, unknown>>;
      edges: Array<Record<string, unknown>>;
    };
    graph.nodes.unshift({
      id: "start",
      type: "start",
      name: "Legacy Start",
      config: {},
      io: { inputSchema: {}, bindings: [], outputSchema: {} },
      x: 0,
      y: 0
    });
    graph.edges.push({ id: "legacy-edge", from: "start", to: "agent", outlet: "default" });

    const draft = await service.createDraft({ graph: graph as unknown as UiWorkflowGraph });

    expect(draft.draftGraphJson.nodes.map((node) => node.id)).toEqual(["agent"]);
    expect(draft.draftGraphJson.edges).toEqual([]);
  });

  it("rejects the removed Shell data input without migrating it", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [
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
      edges: []
    });

    const validation = await service.validateGraph(graph);

    expect(validation.errors).toContain("shell: Shell input data is not supported");
    expect(validation.errors).toContain("shell: Shell bindings cannot target removed data input");
  });

  it("rejects legacy Shell output envelopes and stdout parsers without migrating them", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [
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
      edges: []
    });

    const validation = await service.validateGraph(graph);

    expect(validation.errors).toContain("shell: Shell stdout parsing is not supported; consume stdout downstream");
    expect(validation.errors).toContain("shell: Shell outputSchema is fixed and cannot be customized");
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
        { id: "agent", type: "agent", io: {
          inputSchema: legacyAgentInput,
          bindings: [
            { target: "/prompt", value: { kind: "path", source: "source.output.task" } },
            { target: "/workspace/root", value: { kind: "literal", value: process.cwd() } }
          ]
        } }
      ],
      edges: []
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
      title: "Shell input",
      type: "object",
      properties: {
        command: { title: "Command", type: "string" },
        metadata: {
          title: "Metadata",
          type: "object",
          properties: { label: { title: "Label", type: "string" } },
          default: { title: "Keep this business value" }
        }
      },
      required: ["command"],
      additionalProperties: true
    };
    const draft = await service.createDraft({ graph: workflowGraph({ nodes: [{
      id: "shell",
      type: "shell",
      io: { inputSchema: schema, bindings: [{ target: "/command", value: { kind: "literal", value: "echo" } }] }
    }], edges: [] }) });
    const shell = draft.draftGraphJson.nodes[0];
    const properties = shell.io.inputSchema.properties as Record<string, JsonSchema>;

    const validation = await service.validateDraft(draft.id);
    expect(shell.io.inputSchema).toHaveProperty("title", "Shell input");
    expect(properties.command).toHaveProperty("title", "Command");
    expect(properties.metadata).toHaveProperty("title", "Metadata");
    expect((properties.metadata.properties as Record<string, JsonSchema>).label).toHaveProperty("title", "Label");
    expect(properties.metadata.default).toEqual({ title: "Keep this business value" });
    expect(validation.errors).toContain("shell.io.inputSchema.properties.command.title: title is not supported; the UI displays property keys");
  });

  it("publishes immutable 0.3 definitions without top-level workflow input", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = createDefaultWorkflowGraph();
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
        { id: "agent", type: "agent", config: { result: { mode: "structuredRequired", dataSchema: { type: "object" } } } }
      ],
      edges: []
    });
    const validation = await service.validateGraph(graph);

    expect(validation.errors).toContain("agent.config.result.dataSchema: field is not supported; use io.outputSchema");
  });

  it("keeps resolved schemas only in io when compiling the execution DSL", async () => {
    const service = new WorkflowService(createMemoryStore());
    const resultSchema = { type: "object", properties: { plan: { type: "string" } }, required: ["plan"], additionalProperties: false };
    const graph = workflowGraph({
      nodes: [
        {
          id: "agent",
          type: "agent",
          config: { result: { mode: "structuredRequired" } },
          io: {
            bindings: [
              { target: "/prompt", value: { kind: "literal", value: "Plan the task" } },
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
      edges: []
    });

    const draft = await service.createDraft({ graph });
    const version = await service.publish(draft.id);
    const agent = version.dslJson.nodes.find((node) => node.type === "agent")!;

    expect(agent.config.result).toEqual({ mode: "structuredRequired" });
    expect(agent.io.outputSchema).toEqual(resultSchema);
  });

  it("serializes one project DSL with metadata and canvas coordinates", async () => {
    const service = new WorkflowService(createMemoryStore());
    const draft = await service.createDraft({ name: "Repository workflow", description: "Tracked with the project" });
    await service.publish(draft.id);
    const dsl = await service.serializeWorkflow(draft.id);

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
    expect(dsl.nodes[0]).toMatchObject({ id: "agent", x: 80, y: 180 });
    expect(dsl).not.toHaveProperty("workflow");
    expect(dsl).not.toHaveProperty("versions");
    expect(dsl).not.toHaveProperty("draftGraphJson");
  });

  it("loads a project DSL without regenerating its identity or layout", async () => {
    const source = new WorkflowService(createMemoryStore());
    const draft = await source.createDraft({ name: "Portable" });
    await source.publish(draft.id);
    const dsl = await source.serializeWorkflow(draft.id);
    dsl.nodes[0].x = 321;
    dsl.nodes[0].y = 654;

    const target = new WorkflowService(createMemoryStore());
    const imported = await target.loadProjectDsl("project", "/project/workflows/Portable.workflow", dsl);
    const runnable = await target.getRunnableVersion(dsl.id);

    expect(imported).toMatchObject({ id: dsl.id, dslVersion: dsl.version });
    expect(imported.draftGraphJson.nodes[0]).toMatchObject({ x: 321, y: 654 });
    expect(runnable.version).toBe(dsl.version);
  });

  it("reloads a changed project DSL from its canonical file", async () => {
    const service = new WorkflowService(createMemoryStore());
    const draft = await service.createDraft({ name: "Stable identity" });
    await service.publish(draft.id);
    const dsl = await service.serializeWorkflow(draft.id);

    const loaded = await service.loadProjectDsl(
      "project",
      "/project/workflows/Stable identity.workflow",
      { ...dsl, version: dsl.version + 1, name: "Changed" }
    );
    expect(loaded).toMatchObject({ name: "Changed", dslVersion: dsl.version + 1, projectId: "project" });
  });

  it("creates a fresh validated run snapshot from the current editable DSL", async () => {
    const service = new WorkflowService(createMemoryStore());
    const draft = await service.createDraft({ name: "Version check" });
    await service.publish(draft.id);
    const graph = structuredClone((await service.getWorkflow(draft.id)).draftGraphJson);
    graph.name = "Changed after publish";
    await service.updateDraft(draft.id, graph);

    const runnable = await service.getRunnableVersion(draft.id);
    expect(runnable.dslJson.name).toBe("Changed after publish");
    expect(runnable.validationJson.ok).toBe(true);
  });

  it("validates action routes and rejects invalid outlets", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [{ id: "work", type: "shell" }, { id: "done", type: "shell" }],
      edges: [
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
      nodes: [{
        id: "done", type: "shell",
        io: { stateWrites: [{ channel: "missing", value: { kind: "literal", value: 1 } }] }
      }],
      edges: []
    });
    const result = await service.validateGraph(graph);
    expect(result.errors).toContain("done: stateWrites references unknown channel missing");
  });

  it("rejects nodes whose required input fields have no binding", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [{ id: "source", type: "shell" }, { id: "agent", type: "agent", io: { bindings: [] } }],
      edges: [{ from: "source", to: "agent", outlet: "success" }]
    });
    const result = await service.validateGraph(graph);
    expect(result.errors).toContain("agent: required input /prompt has no binding");
  });

  it("requires Agent cwd to come from the directory picker literal", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [{ id: "source", type: "shell" }, { id: "agent", type: "agent", io: { bindings: [
        { target: "/prompt", value: { kind: "path", source: "source.output.task" } },
        { target: "/cwd", value: { kind: "path", source: "runtime.workspaceRoot" } }
      ] } }],
      edges: [{ from: "source", to: "agent", outlet: "success" }]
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
        { id: "first", type: "agent", name: "First Agent", io: { outputSchema: firstOutputSchema } },
        { id: "second", type: "agent", name: "Second Agent", io: { bindings: [{ target: "/prompt", value: { kind: "path", source: "source.output" } }] } }
      ],
      edges: [
        { from: "first", to: "second", outlet: "success" }
      ]
    });

    const invalid = await service.validateGraph(graph);
    expect(invalid.errors).toContain("second: binding /prompt expects Text, but source.output from First Agent provides Object");

    graph.nodes.find((node) => node.id === "second")!.io.bindings = [{ target: "/prompt", value: { kind: "path", source: "source.output.message" } }];
    const valid = await service.validateGraph(graph);
    expect(valid.errors.some((error) => error.includes("binding /prompt expects"))).toBe(false);
  });

  it("leaves a new root Agent prompt available for interactive run input", async () => {
    const service = new WorkflowService(createMemoryStore());
    const graph = workflowGraph({
      nodes: [{ id: "agent", type: "agent" }],
      edges: []
    });
    const draft = await service.createDraft({ graph });
    const agent = draft.draftGraphJson.nodes.find((node) => node.id === "agent");
    expect(agent?.io.bindings.some((binding) => binding.target === "/prompt")).toBe(false);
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
      nodes: [{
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
      edges: []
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

  it("adds commandLine to strict legacy Shell input schemas", async () => {
    const service = new WorkflowService(createMemoryStore());
    const draft = await service.createDraft({ graph: workflowGraph({
      nodes: [{
        id: "shell",
        type: "shell",
        io: {
          inputSchema: {
            type: "object",
            properties: { command: { type: "string" } },
            required: ["command"],
            additionalProperties: false
          },
          bindings: [{ target: "/command", value: { kind: "literal", value: "node" } }],
          outputSchema: {}
        }
      }],
      edges: []
    }) });

    expect(draft.draftGraphJson.nodes[0].io.inputSchema.properties).toMatchObject({
      command: { type: "string" },
      commandLine: { type: "string", minLength: 1 }
    });
  });
});

import { describe, expect, it } from "vitest";
import { createEmptyStoreShape, type HarnessStoreShape } from "../store/json-store";
import { createDefaultWorkflowGraph } from "./default-workflow";
import { WorkflowService, compileUiGraphToDsl, validateWorkflowDsl } from "./workflow-service";

describe("workflow validation", () => {
  it("accepts the blank workflow template", () => {
    const dsl = compileUiGraphToDsl(createDefaultWorkflowGraph());
    expect(validateWorkflowDsl(dsl)).toMatchObject({ ok: true, errors: [] });
  });

  it("rejects an if node without true and false outlets", () => {
    const graph = createDefaultWorkflowGraph();
    graph.nodes.push({ id: "gate", type: "if", name: "Gate", config: {}, x: 100, y: 300 });
    graph.edges.push({ id: "e_start_gate", from: "start", to: "gate" });
    const validation = validateWorkflowDsl(compileUiGraphToDsl(graph));
    expect(validation.ok).toBe(false);
    expect(validation.errors.join("\n")).toContain("if node requires exactly one true and one false outlet");
  });

  it("manages workflow nodes and edges through the service and publishes DSL", async () => {
    const service = new WorkflowService(createMemoryStore());
    const workflow = await service.createDraft({ name: "Managed workflow" });
    await service.addNode(workflow.id, {
      id: "shell_extra",
      type: "shell",
      name: "Extra shell",
      config: { command: { mode: "argv", command: "node", args: ["--version"] } },
      x: 100,
      y: 100
    });
    await service.addEdge(workflow.id, { id: "e_start_extra", from: "start", to: "shell_extra" });

    const version = await service.publish(workflow.id);
    expect(version.dslJson.nodes.find((node) => node.id === "shell_extra")?.config).toMatchObject({
      cwdStrategy: "workspaceRoot",
      command: { command: "node" }
    });
    expect(version.dslJson.edges).toContainEqual({ id: "e_start_extra", from: "start", to: "shell_extra", outlet: "default" });
  });

  it("rejects a parallel node without declared branches", () => {
    const graph = createDefaultWorkflowGraph();
    graph.nodes.push({ id: "fanout", type: "parallel", name: "Fan out", config: { maxConcurrency: 2 }, x: 100, y: 300 });
    graph.edges.push({ id: "e_start_fanout", from: "start", to: "fanout" });
    const validation = validateWorkflowDsl(compileUiGraphToDsl(graph));
    expect(validation.ok).toBe(false);
    expect(validation.errors.join("\n")).toContain("parallel node requires at least two outgoing branches");
  });

  it("rejects legacy agent harness fields instead of normalizing them away", () => {
    const graph = createDefaultWorkflowGraph();
    graph.nodes.push({
      id: "legacy_agent",
      type: "agent",
      name: "Legacy agent",
      config: {
        agentProfileId: "fake",
        harness: { requireReport: true },
        prompt: { template: "Run", appendHarnessInstructions: true }
      },
      x: 100,
      y: 300
    });
    graph.edges.push({ id: "e_start_agent", from: "start", to: "legacy_agent" });

    const validation = validateWorkflowDsl(compileUiGraphToDsl(graph));

    expect(validation.ok).toBe(false);
    expect(validation.errors.join("\n")).toContain("legacy config.harness is not supported in DSL 0.2");
    expect(validation.errors.join("\n")).toContain("legacy prompt.appendHarnessInstructions is not supported in DSL 0.2");
  });
});

function createMemoryStore() {
  const data: HarnessStoreShape = createEmptyStoreShape();
  return {
    async load() {
      return data;
    },
    async mutate<T>(fn: (shape: HarnessStoreShape) => T | Promise<T>) {
      return fn(data);
    }
  };
}

import { describe, expect, it } from "vitest";
import { BUILTIN_NODE_KINDS, createDefaultNodeDefinitions } from "@any-harness/node-schema";
import { editableGraphFromDocument } from "@any-harness/workflow";
import { DeterministicIdGenerator, FakeClock, MemoryWorkflowRepository } from "@any-harness/testing";
import { WorkflowApplicationService } from "./workflow-application-service";

function fixture() {
  const repository = new MemoryWorkflowRepository();
  const clock = new FakeClock();
  const ids = new DeterministicIdGenerator("sdk");
  return { repository, clock, ids, service: new WorkflowApplicationService(repository, clock, ids, createDefaultNodeDefinitions()) };
}

describe("WorkflowApplicationService", () => {
  it("creates a schema v1 draft with canonical node kinds", async () => {
    const { service } = fixture();
    const draft = await service.createDraft({ name: "Release" });
    expect(draft).toMatchObject({ revision: 1, status: "draft", document: { schemaVersion: 1 } });
    expect(draft.document.definition.nodes[0].kind).toBe(BUILTIN_NODE_KINDS.agent);
    expect(draft.document.definition.settings.defaultTimeoutMs).toBe(3_600_000);
  });

  it("normalizes added nodes through NodeDefinitionRegistry", async () => {
    const { service } = fixture();
    const draft = await service.createDraft();
    const updated = await service.applyOperations(draft.id, draft.revision, [{
      type: "node.add",
      node: { id: "verify", kind: BUILTIN_NODE_KINDS.shell, name: "Verify", x: 12, y: 24 },
    }]);
    const node = editableGraphFromDocument(updated.document).nodes.find((item) => item.id === "verify");
    expect(node).toMatchObject({ kind: BUILTIN_NODE_KINDS.shell, kindVersion: 1, x: 12, y: 24 });
    expect(node?.io.outputSchema).toMatchObject({ type: "object" });
    expect((await service.getWorkflow(draft.id)).revision).toBe(2);
  });

  it("does not rewrite a graph when its canonical content is unchanged", async () => {
    const { service } = fixture();
    const draft = await service.createDraft();
    const unchanged = await service.applyOperations(draft.id, draft.revision, [{
      type: "graph.replace",
      graph: editableGraphFromDocument(draft.document),
    }]);
    expect(unchanged.revision).toBe(1);
  });

  it("detects optimistic revision conflicts", async () => {
    const { service, repository } = fixture();
    const draft = await service.createDraft();
    const concurrent = structuredClone(draft);
    concurrent.revision = 2;
    concurrent.document.definition.revision = 2;
    await repository.save(concurrent, 1);
    await expect(service.applyOperations(draft.id, draft.revision, [
      { type: "definition.update", patch: { name: "Stale writer" } },
    ])).rejects.toMatchObject({ code: "WORKFLOW_REVISION_CONFLICT" });
  });

  it("commits an operation batch as one workflow revision", async () => {
    const { service } = fixture();
    const draft = await service.createDraft();
    const updated = await service.applyOperations(draft.id, draft.revision, [
      { type: "node.add", node: { id: "verify", kind: BUILTIN_NODE_KINDS.shell, name: "Verify" } },
      { type: "edge.add", edge: { from: "agent", to: "verify", outlet: "success" } },
      { type: "definition.update", patch: { name: "Atomic workflow" } },
    ]);
    expect(updated.revision).toBe(2);
    expect(updated.document.definition).toMatchObject({ name: "Atomic workflow", revision: 2 });
    expect(updated.document.definition.edges).toHaveLength(1);
  });

  it("rejects publishing an advanced workflow without its Pro capability", async () => {
    const { service } = fixture();
    const draft = await service.createDraft();
    const updated = await service.applyOperations(draft.id, draft.revision, [{
      type: "node.add",
      node: { id: "fanout", kind: BUILTIN_NODE_KINDS.parallel, name: "Fan out" },
    }]);
    await expect(service.publish(draft.id, updated.revision)).rejects.toMatchObject({
      code: "CAPABILITY_NOT_AVAILABLE",
      details: { missingCapabilities: ["execution.parallel@1"] },
    });
  });

  it("publishes an immutable compiled version and deduplicates identical content", async () => {
    const { service } = fixture();
    const draft = await service.createDraft();
    const graph = editableGraphFromDocument(draft.document);
    graph.nodes[0].io.bindings.push(
      { target: "/prompt", value: { kind: "literal", value: "Do the work" } },
      { target: "/cwd", value: { kind: "literal", value: "/workspace" } },
    );
    const updated = await service.applyOperations(draft.id, draft.revision, [{ type: "graph.replace", graph }]);
    const first = await service.publish(draft.id, updated.revision);
    const second = await service.publish(draft.id, updated.revision);
    expect(second.id).toBe(first.id);
    expect(first.validation.ok).toBe(true);
    expect(first.compiledWorkflow.contentHash).toMatch(/^wf-[0-9a-f]{8}$/);
  });

  it("publishes a downstream agent that uses only a system prompt", async () => {
    const { service } = fixture();
    const draft = await service.createDraft();
    const withAgent = await service.applyOperations(draft.id, draft.revision, [
      { type: "node.add", node: { id: "review", kind: BUILTIN_NODE_KINDS.agent, name: "Review", x: 300, y: 0 } },
      { type: "edge.add", edge: { from: "agent", to: "review", outlet: "success" } },
    ]);
    const graph = editableGraphFromDocument(withAgent.document);
    const review = graph.nodes.find((node) => node.id === "review");
    if (!review) throw new Error("Expected review agent");
    review.io.bindings = review.io.bindings.filter((binding) => !["/systemPrompt", "/prompt", "/cwd"].includes(binding.target));
    review.io.bindings.push(
      { target: "/systemPrompt", value: { kind: "literal", value: "Review the upstream result." }, optional: true },
      { target: "/cwd", value: { kind: "literal", value: "/workspace" } },
    );

    const updated = await service.applyOperations(withAgent.id, withAgent.revision, [{ type: "graph.replace", graph }]);
    const version = await service.publish(updated.id, updated.revision);

    expect(version.validation.ok).toBe(true);
    expect(version.validation.errors).not.toContain("review: required input /prompt has no binding");
  });

  it("rejects unsupported WorkflowDocument schema versions on import", async () => {
    const { service } = fixture();
    const draft = await service.createDraft();
    const document = structuredClone(draft.document) as unknown as { schemaVersion: number } & Omit<typeof draft.document, "schemaVersion">;
    document.schemaVersion = 2;
    await expect(service.loadProjectDocument(
      "project",
      "/tmp/example.workflow.json",
      document as unknown as typeof draft.document,
    )).rejects.toMatchObject({ code: "WORKFLOW_VERSION_UNSUPPORTED" });
  });
});

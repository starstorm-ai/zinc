import { describe, expect, it } from "vitest";
import { createDefaultWorkflowGraph } from "@any-harness/workflow";
import { applyDefaultNodeCwds, createNodeIo } from "./workflow-node-defaults";

const workspacePath = "/projects/selected-workspace";

describe("workflow node cwd defaults", () => {
  it.each(["any-harness:agent", "any-harness:shell"] as const)("uses the selected workspace for a new %s node", (kind) => {
    const cwd = createNodeIo(kind, workspacePath).bindings.find((binding) => binding.target === "/cwd");

    expect(cwd).toEqual({
      target: "/cwd",
      value: { kind: "literal", value: workspacePath },
      optional: kind === "any-harness:shell"
    });
  });

  it("fills missing runnable-node cwd bindings without replacing user choices", () => {
    const graph = createDefaultWorkflowGraph();
    graph.nodes.push({
      ...graph.nodes[0],
      id: "shell",
      kind: "any-harness:shell",
      io: createNodeIo("any-harness:shell", "/projects/custom")
    });

    const updated = applyDefaultNodeCwds(graph, workspacePath);

    expect(updated.nodes[0].io.bindings.find((binding) => binding.target === "/cwd")?.value)
      .toEqual({ kind: "literal", value: workspacePath });
    expect(updated.nodes[1].io.bindings.find((binding) => binding.target === "/cwd")?.value)
      .toEqual({ kind: "literal", value: "/projects/custom" });
  });
});

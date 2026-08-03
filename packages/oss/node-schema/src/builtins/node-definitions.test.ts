import { describe, expect, it } from "vitest";
import { BUILTIN_NODE_KINDS } from "../model";
import { createDefaultNodeDefinitions } from "./node-definitions";

describe("built-in node definitions", () => {
  it("registers canonical namespace-qualified kinds", () => {
    const definitions = createDefaultNodeDefinitions();
    expect(definitions.list().map((item) => item.kind)).toEqual(Object.values(BUILTIN_NODE_KINDS));
  });

  it("normalizes an If node with the current kind version", () => {
    const definitions = createDefaultNodeDefinitions();
    const node = definitions.normalize({ id: "gate", kind: BUILTIN_NODE_KINDS.if, kindVersion: 1, name: "Gate", config: {} });
    expect(node.config.condition).toEqual({ mode: "expression", expression: { language: "javascript", source: "" } });
    expect(node.io.outputSchema).toEqual({});
    expect(definitions.get(BUILTIN_NODE_KINDS.if).validate(node)).toEqual([
      expect.objectContaining({ code: "IF_SOURCE_REQUIRED", nodeId: "gate" }),
    ]);
  });

  it("rejects a stale node version instead of silently upgrading it", () => {
    const definitions = createDefaultNodeDefinitions();
    expect(() => definitions.normalize({ id: "gate", kind: BUILTIN_NODE_KINDS.if, kindVersion: 0, name: "Gate", config: {} }))
      .toThrow("NODE_VERSION_NOT_CURRENT");
  });

  it("validates bounded Loop configuration", () => {
    const definitions = createDefaultNodeDefinitions();
    const node = definitions.normalize({
      id: "loop",
      kind: BUILTIN_NODE_KINDS.loop,
      kindVersion: 1,
      name: "Loop",
      config: { condition: { mode: "expression", expression: { language: "javascript", source: "input.more" } }, maxIterations: 1001 },
    });
    expect(definitions.get(BUILTIN_NODE_KINDS.loop).validate(node)).toContainEqual(
      expect.objectContaining({ code: "LOOP_MAX_ITERATIONS_INVALID" }),
    );
  });

  it("keeps commercial execution requirements in the open schema", () => {
    const definitions = createDefaultNodeDefinitions();
    expect(definitions.get(BUILTIN_NODE_KINDS.parallel).requiredCapabilities({})).toEqual(["execution.parallel@1"]);
    expect(definitions.get(BUILTIN_NODE_KINDS.loop).requiredCapabilities({})).toEqual(["execution.loop@1"]);
    expect(definitions.get(BUILTIN_NODE_KINDS.approval).requiredCapabilities({})).toEqual(["execution.approval@1"]);
  });
});

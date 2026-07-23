import { describe, expect, it } from "vitest";
import { createDefaultNodeDefinitions } from "./node-definitions";

describe("If node definition", () => {
  it("defaults to a blank JavaScript expression condition", () => {
    const definitions = createDefaultNodeDefinitions();
    const node = definitions.normalize({
      id: "gate",
      type: "if",
      name: "Gate",
      config: {}
    });

    expect(node.config.condition).toEqual({
      mode: "expression",
      expression: { language: "javascript", source: "" }
    });
    expect(node.io.outputSchema).toEqual({});
    expect(definitions.get("if").validate(node)).toEqual([
      "gate: If condition expression source is required"
    ]);
  });

  it("rejects the legacy rules condition mode", () => {
    const definitions = createDefaultNodeDefinitions();
    const node = definitions.normalize({
      id: "gate",
      type: "if",
      name: "Gate",
      config: {
        condition: {
          mode: "rules",
          combinator: "all",
          rules: [{ left: "input.enabled", operator: "equals", right: true }]
        }
      }
    });

    expect(definitions.get("if").validate(node)).toEqual([
      "gate: If condition only supports expression mode",
      "gate: If condition expression is required"
    ]);
  });

  it("rejects legacy If output fields", () => {
    const definitions = createDefaultNodeDefinitions();
    const node = definitions.normalize({
      id: "gate",
      type: "if",
      name: "Gate",
      config: {
        condition: {
          mode: "expression",
          expression: { language: "javascript", source: "input.enabled === true" }
        }
      },
      io: {
        inputSchema: { type: "object" },
        bindings: [],
        outputSchema: {
          type: "object",
          properties: {
            matched: { type: "boolean" },
            outlet: { enum: ["true", "false"] }
          },
          required: ["matched", "outlet"],
          additionalProperties: false
        }
      }
    });

    expect(definitions.get("if").validate(node)).toEqual([
      "gate: If outputSchema must be empty"
    ]);
  });
});

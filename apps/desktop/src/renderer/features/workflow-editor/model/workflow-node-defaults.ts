import type { BuiltinNodeKind } from "@any-harness/node-schema";
import type { EditableWorkflowGraph } from "@any-harness/workflow";

type WorkflowNodeIo = EditableWorkflowGraph["nodes"][number]["io"];

export function createNodeIo(type: BuiltinNodeKind, workspacePath = ""): WorkflowNodeIo {
  const objectSchema = { type: "object", additionalProperties: true } as const;
  const cwdBinding = workspacePath
    ? [{ target: "/cwd", value: { kind: "literal" as const, value: workspacePath }, optional: type === "any-harness:shell" }]
    : [];

  if (type === "any-harness:agent") return {
    inputSchema: {
      type: "object",
      properties: {
        systemPrompt: { type: "string" },
        prompt: { type: "string", minLength: 1 },
        cwd: { type: "string", minLength: 1 },
        skills: { type: "array", items: { type: "string", minLength: 1 } },
        mcp: { type: "object", additionalProperties: true }
      },
      required: ["cwd"],
      anyOf: [
        { required: ["prompt"] },
        { required: ["systemPrompt"], properties: { systemPrompt: { minLength: 1 } } }
      ],
      additionalProperties: false
    },
    bindings: [
      { target: "/systemPrompt", value: { kind: "literal", value: "" } },
      ...cwdBinding,
      { target: "/skills", value: { kind: "literal", value: [] } },
      { target: "/mcp", value: { kind: "literal", value: {} } }
    ],
    outputSchema: {}
  };
  if (type === "any-harness:shell") return {
    inputSchema: { type: "object", properties: { command: { type: "string" }, commandLine: { type: "string", minLength: 1 }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" }, stdin: { type: "string" }, env: { type: "object" } }, required: ["command"], additionalProperties: true },
    bindings: [
      { target: "/command", value: { kind: "literal", value: "node" } },
      { target: "/args", value: { kind: "literal", value: ["--version"] } },
      ...cwdBinding
    ],
    outputSchema: { type: "object", properties: { exitCode: { type: ["integer", "null"] }, processStatus: { enum: ["completed", "failed", "canceled", "timed_out"] }, stdout: { type: "string" }, stderr: { type: "string" } }, required: ["exitCode", "processStatus", "stdout", "stderr"], additionalProperties: false }
  };
  if (type === "any-harness:if" || type === "any-harness:loop") return { inputSchema: objectSchema, bindings: [], outputSchema: {} };
  return { inputSchema: objectSchema, bindings: [], outputSchema: objectSchema };
}

export function applyDefaultNodeCwds(graph: EditableWorkflowGraph, workspacePath: string): EditableWorkflowGraph {
  if (!workspacePath) return graph;
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (node.kind !== "any-harness:agent" && node.kind !== "any-harness:shell") return node;
    if (node.io.bindings.some((binding) => binding.target === "/cwd")) return node;
    changed = true;
    return {
      ...node,
      io: {
        ...node.io,
        bindings: [
          ...node.io.bindings,
          { target: "/cwd", value: { kind: "literal" as const, value: workspacePath }, optional: node.kind === "any-harness:shell" }
        ]
      }
    };
  });
  return changed ? { ...graph, nodes } : graph;
}

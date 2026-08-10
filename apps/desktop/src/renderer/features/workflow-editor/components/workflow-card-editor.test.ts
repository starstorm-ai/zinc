import { describe, expect, it } from "vitest";
import { BUILTIN_NODE_KINDS } from "@any-harness/node-schema";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import {
  buildCardForest,
  getCardChildGroups,
  getWorkflowNodeMetadata,
  personaSizeForBounds,
  presenceForExecutionStatus,
  type CardTreeNode
} from "./workflow-card-editor";
import {
  workflowNodeAvatarProps,
  workflowNodeTypeLabel
} from "./workflow-node-presentation";

const emptyIo = { inputSchema: {}, bindings: [], outputSchema: {} };

function graph(
  nodeRows: Array<[string, keyof typeof BUILTIN_NODE_KINDS, number, number]>,
  edgeRows: Array<[string, string, string?]>
): EditableWorkflowGraph {
  return {
    id: "workflow",
    name: "Workflow",
    settings: {
      maxConcurrency: 2,
      defaultTimeoutMs: 60_000,
      workspaceMode: "isolatedPerRun"
    },
    nodes: nodeRows.map(([id, kindName, x, y]) => ({
      id,
      kind: BUILTIN_NODE_KINDS[kindName],
      kindVersion: 1,
      name: id,
      config: {},
      io: { ...emptyIo, bindings: [] },
      x,
      y
    })),
    edges: edgeRows.map(([from, to, outlet], index) => ({
      id: `edge-${index}`,
      from,
      to,
      outlet: outlet ?? "default"
    }))
  };
}

describe("buildCardForest", () => {
  it("builds a deterministic recursive branch tree", () => {
    const forest = buildCardForest(graph(
      [
        ["entry", "agent", 0, 0],
        ["agent", "agent", 300, 0],
        ["failure", "shell", 600, 200],
        ["success", "if", 600, 0],
        ["publish", "shell", 900, 0]
      ],
      [
        ["entry", "agent"],
        ["agent", "success"],
        ["agent", "failure"],
        ["success", "publish"]
      ]
    ));

    expect(forest.map(serializeTree)).toEqual([
      ["entry", [
        ["agent", [
          ["success", [["publish", []]]],
          ["failure", []]
        ]]
      ]]
    ]);
  });

  it("stays finite when a workflow contains a loop edge", () => {
    const forest = buildCardForest(graph(
      [
        ["entry", "agent", 0, 0],
        ["loop", "loop", 300, 0]
      ],
      [
        ["entry", "loop"],
        ["loop", "entry"]
      ]
    ));

    expect(forest.map(serializeTree)).toEqual([
      ["entry", [["loop", []]]]
    ]);
  });

  it("groups same-outlet children inside fixed branch regions", () => {
    const [tree] = buildCardForest(graph(
      [
        ["agent", "agent", 0, 0],
        ["success-1", "agent", 300, 0],
        ["success-2", "agent", 300, 100],
        ["success-3", "agent", 300, 200],
        ["failure-1", "agent", 300, 300]
      ],
      [
        ["agent", "success-1", "success"],
        ["agent", "success-2", "success"],
        ["agent", "success-3", "success"],
        ["agent", "failure-1", "failure"]
      ]
    ));

    expect(getCardChildGroups(tree).map((group) => ({
      outlet: group.outlet,
      children: group.children.map((child) => child.node.id)
    }))).toEqual([
      {
        outlet: "success",
        children: ["success-1", "success-2", "success-3"]
      },
      {
        outlet: "failure",
        children: ["failure-1"]
      }
    ]);
  });
});

describe("getWorkflowNodeMetadata", () => {
  it("uses inspector skills, MCP servers, and the selected agent profile", () => {
    const node = graph([["agent", "agent", 0, 0]], []).nodes[0];
    node.config = { agentProfileId: "codex-default" };
    node.io.bindings = [
      { target: "/skills", value: { kind: "literal", value: [] } },
      { target: "/mcp", value: { kind: "literal", value: { docs: {}, figma: {} } } }
    ];

    expect(getWorkflowNodeMetadata(node, [{
      id: "codex-default",
      type: "codex",
      runtimeKind: "codex-app-server",
      name: "OpenAI Codex",
      commandPath: "codex",
      defaultModel: "gpt-5.4-mini",
      appServerArgs: [],
      defaultEnv: {},
      supportedModes: ["oneshot"]
    }])).toEqual(["0 tools", "2 mcps", "OpenAI Codex"]);
  });

  it("uses the selected shell command as its executable badge", () => {
    const node = graph([["shell", "shell", 0, 0]], []).nodes[0];
    node.io.bindings = [{ target: "/command", value: { kind: "literal", value: "node" } }];

    expect(getWorkflowNodeMetadata(node, [])).toEqual(["node"]);
  });

  it("shows the inspector binding when the shell executable is dynamic", () => {
    const node = graph([["shell", "shell", 0, 0]], []).nodes[0];
    node.io.bindings = [{ target: "/command", value: { kind: "path", source: "source.output.executable" } }];

    expect(getWorkflowNodeMetadata(node, [])).toEqual(["source.output.executable"]);
  });
});

describe("responsive card persona", () => {
  it("selects huge, large, and small Fluent Persona sizes from the card bounds", () => {
    expect(personaSizeForBounds(900, 300)).toBe("huge");
    expect(personaSizeForBounds(380, 200)).toBe("large");
    expect(personaSizeForBounds(220, 100)).toBe("small");
  });

  it("maps execution states to semantic Fluent presence states", () => {
    expect(presenceForExecutionStatus("succeeded")).toBe("available");
    expect(presenceForExecutionStatus("running")).toBe("busy");
    expect(presenceForExecutionStatus("waiting")).toBe("away");
    expect(presenceForExecutionStatus("failed")).toBe("do-not-disturb");
    expect(presenceForExecutionStatus("canceled")).toBe("offline");
  });
});

describe("shared workflow node visuals", () => {
  it("provides a circular icon avatar for every workflow node type", () => {
    const types = Object.values(BUILTIN_NODE_KINDS);

    for (const type of types) {
      const avatar = workflowNodeAvatarProps(type);
      expect(avatar.shape).toBe("circular");
      expect(avatar.name).toBe("");
      expect(avatar.icon).toBeTruthy();
      expect(workflowNodeTypeLabel(type)).toBeTruthy();
    }
  });
});

type SerializedTree = [string, SerializedTree[]];

function serializeTree(tree: CardTreeNode): SerializedTree {
  return [tree.node.id, tree.children.map(serializeTree)];
}

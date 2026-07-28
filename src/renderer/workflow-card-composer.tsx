import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { AgentProfile, RunGraphSnapshot, UiWorkflowGraph, WorkflowNodeType } from "../shared/types";

type AddMenuTarget = { nodeId: string; outlet: string };
export type CardTreeNode = {
  node: UiWorkflowGraph["nodes"][number];
  incomingEdge?: UiWorkflowGraph["edges"][number];
  children: CardTreeNode[];
};

export function WorkflowCardComposer({
  graph,
  selectedNodeId,
  runGraph,
  nodeTypes,
  agentProfiles,
  onSelectNode,
  onSelectEdge,
  onDeleteNode,
  onCreateNode
}: {
  graph: UiWorkflowGraph | null;
  selectedNodeId: string;
  runGraph: RunGraphSnapshot | null;
  nodeTypes: Array<{ type: WorkflowNodeType; name: string; disabled?: boolean }>;
  agentProfiles: AgentProfile[];
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onCreateNode: (sourceId: string, outlet: string, type: WorkflowNodeType) => void;
}) {
  const [addMenu, setAddMenu] = useState<AddMenuTarget>();
  const forest = useMemo(() => graph ? buildCardForest(graph) : [], [graph]);
  const runNodes = useMemo(
    () => new Map(runGraph?.nodes.map((node) => [node.workflowNodeId, node]) ?? []),
    [runGraph]
  );

  useEffect(() => {
    if (addMenu && !graph?.nodes.some((node) => node.id === addMenu.nodeId)) setAddMenu(undefined);
  }, [addMenu, graph]);

  if (!graph) return <div className="empty">No workflow loaded.</div>;

  return (
    <div
      className="cardComposer"
      onClick={() => {
        if (addMenu) setAddMenu(undefined);
        onSelectNode("");
        onSelectEdge("");
      }}
    >
      <div className="cardComposerScroll">
        <div className="cardFlowFrame">
          <div
            className={`cardWorkflowForest roots-${forest.length}`}
            style={{ gridTemplateRows: `repeat(${Math.max(forest.length, 1)}, minmax(0, 1fr))` }}
          >
            {forest.map((tree) => (
              <CardWorkflowTree
                key={tree.node.id}
                tree={tree}
                renderCard={(treeNode) => {
                  const { node } = treeNode;
                  const incoming = graph.edges.filter((edge) => edge.to === node.id);
                  const outgoing = graph.edges.filter((edge) => edge.from === node.id);
                  const outlets = outletsForNode(node, graph.edges);
                  const runStatus = terminalPendingStatus(runGraph, runNodes.get(node.id)?.status);
                  const status = statusForNode(node.type, runStatus);
                  const selected = selectedNodeId === node.id;
                  const incomingTone = incoming.length === 1 ? outletTone(incoming[0].outlet) : "neutral";
                  const metadataBadges = getCardNodeBadges(node, agentProfiles);

                  return (
                    <article
                      key={node.id}
                      className={`composerNodeCard ${selected ? "selected" : ""}`}
                      role="button"
                      tabIndex={0}
                      aria-pressed={selected}
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelectNode(node.id);
                        onSelectEdge("");
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        onSelectNode(node.id);
                      }}
                    >
                      <span className={`cardIncomingRail ${incomingTone}`} aria-hidden="true" />
                      {node.type !== "start" && (
                        <button
                          className="cardDeleteButton"
                          type="button"
                          title="Delete node"
                          aria-label={`Delete ${node.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onDeleteNode(node.id);
                          }}
                        >
                          ×
                        </button>
                      )}

                      <div className="composerNodeBody">
                        <div className="composerNodeMain">
                          <span className={`composerNodeIcon ${metadataBadges.length > 0 ? "detailed" : ""} ${colorForType(node.type)}`}>{iconForType(node.type)}</span>
                          <div className="composerNodeCopy">
                            <div className="composerNodeEyebrow">
                              <span>{labelForType(node.type)}</span>
                              <span className={`status composerNodeStatus ${statusClass(status)}`}>{status}</span>
                            </div>
                            <h3>{node.name}</h3>
                            {metadataBadges.length > 0 ? (
                              <div className="composerNodeBadges">
                                {metadataBadges.map((badge) => <span className="composerNodeBadge" key={badge}>{badge}</span>)}
                              </div>
                            ) : (
                              <p>{descriptionForNode(node)}</p>
                            )}
                          </div>
                        </div>

                        <footer className="composerNodeFooter">
                          <span className="composerNodeId">ID · {node.id}</span>
                        </footer>
                      </div>

                      <div
                        className={`cardBranchRail outlets-${outlets.length}`}
                        aria-label="Connect a route"
                        style={{
                          gridTemplateRows: `repeat(${outlets.length}, minmax(0, 1fr))`
                        }}
                      >
                        {outlets.map((outlet) => {
                          const active = addMenu?.nodeId === node.id && addMenu.outlet === outlet;
                          const connected = outgoing.some((edge) => edge.outlet === outlet);
                          return (
                            <button
                              type="button"
                              key={outlet}
                              className={`cardBranchAction ${outletTone(outlet)} ${connected ? "connected" : ""} ${active ? "active" : ""}`}
                              title={`Add the next step on ${outletLabel(outlet)}`}
                              aria-label={`Add next step on ${outletLabel(outlet)}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setAddMenu((current) =>
                                  current?.nodeId === node.id && current.outlet === outlet
                                    ? undefined
                                    : { nodeId: node.id, outlet }
                                );
                              }}
                            >
                              <span>+</span>
                              <small>{outletLabel(outlet)}</small>
                            </button>
                          );
                        })}
                      </div>
                      {addMenu?.nodeId === node.id && (
                        <div
                          className={`cardAddMenu ${outletTone(addMenu.outlet)}`}
                          role="menu"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <header>
                            <span>Add after {outletLabel(addMenu.outlet)}</span>
                            <button type="button" aria-label="Close node menu" onClick={() => setAddMenu(undefined)}>×</button>
                          </header>
                          <div className="cardAddMenuGrid">
                            {nodeTypes.filter((item) => item.type !== "start").map((item) => (
                              <button
                                type="button"
                                role="menuitem"
                                key={item.type}
                                disabled={item.disabled}
                                onClick={() => {
                                  onCreateNode(node.id, addMenu.outlet, item.type);
                                  setAddMenu(undefined);
                                }}
                              >
                                <span className={`composerNodeIcon ${colorForType(item.type)}`}>{iconForType(item.type)}</span>
                                <strong>{labelForType(item.type)}</strong>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </article>
                  );
                }}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function CardWorkflowTree({
  tree,
  renderCard
}: {
  tree: CardTreeNode;
  renderCard: (tree: CardTreeNode) => ReactNode;
}) {
  const subtreeDepth = getCardTreeDepth(tree);
  const childGroups = getCardChildGroups(tree);
  const splitStyle = tree.children.length > 0
    ? {
        gridTemplateColumns: `minmax(0, 1fr) minmax(0, ${subtreeDepth - 1}fr)`
      }
    : undefined;

  return (
    <div
      className={`cardWorkflowSubtree children-${tree.children.length}`}
      data-subtree-depth={subtreeDepth}
      style={splitStyle}
    >
      {renderCard(tree)}
      {childGroups.length > 0 && (
        <div
          className="cardBranchChildren"
          style={{ gridTemplateRows: `repeat(${childGroups.length}, minmax(0, 1fr))` }}
        >
          {childGroups.map((group) => (
            <div
              className={`cardBranchGroup ${outletTone(group.outlet)}`}
              key={group.outlet}
              data-outlet={group.outlet}
              style={{
                gridTemplateRows: `repeat(${group.children.length}, minmax(0, 1fr))`
              }}
            >
              {group.children.map((child) => (
                <CardWorkflowTree key={child.node.id} tree={child} renderCard={renderCard} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function buildCardForest(graph: UiWorkflowGraph) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, UiWorkflowGraph["edges"]>();
  const incomingCount = new Map(graph.nodes.map((node) => [node.id, 0]));
  for (const edge of graph.edges) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) continue;
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
    incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
  }

  for (const edges of outgoing.values()) {
    edges.sort((left, right) => {
      const toneOrder = { success: 0, neutral: 1, failure: 2 };
      const toneDifference = toneOrder[outletTone(left.outlet)] - toneOrder[outletTone(right.outlet)];
      if (toneDifference) return toneDifference;
      const leftNode = nodes.get(left.to);
      const rightNode = nodes.get(right.to);
      return leftNode && rightNode ? compareNodes(leftNode, rightNode) : left.to.localeCompare(right.to);
    });
  }

  const rootCandidates = graph.nodes
    .filter((node) => node.type === "start" || incomingCount.get(node.id) === 0)
    .sort(compareNodes);
  const visited = new Set<string>();

  const buildTree = (
    nodeId: string,
    incomingEdge?: UiWorkflowGraph["edges"][number]
  ): CardTreeNode | undefined => {
    const node = nodes.get(nodeId);
    if (!node || visited.has(nodeId)) return undefined;
    visited.add(nodeId);
    const children = (outgoing.get(nodeId) ?? [])
      .map((edge) => buildTree(edge.to, edge))
      .filter((child): child is CardTreeNode => Boolean(child));
    return { node, incomingEdge, children };
  };

  const forest = rootCandidates
    .map((node) => buildTree(node.id))
    .filter((tree): tree is CardTreeNode => Boolean(tree));

  for (const node of [...graph.nodes].sort(compareNodes)) {
    const tree = buildTree(node.id);
    if (tree) forest.push(tree);
  }

  return forest;
}

export function getCardTreeDepth(tree: CardTreeNode): number {
  return 1 + Math.max(0, ...tree.children.map(getCardTreeDepth));
}

export function getCardChildGroups(tree: CardTreeNode) {
  const groups = new Map<string, CardTreeNode[]>();
  for (const child of tree.children) {
    const outlet = child.incomingEdge?.outlet ?? "default";
    groups.set(outlet, [...(groups.get(outlet) ?? []), child]);
  }
  return [...groups].map(([outlet, children]) => ({ outlet, children }));
}

function compareNodes(
  left: UiWorkflowGraph["nodes"][number],
  right: UiWorkflowGraph["nodes"][number]
) {
  if (left.type === "start") return -1;
  if (right.type === "start") return 1;
  return left.y - right.y || left.x - right.x || left.name.localeCompare(right.name);
}

function outletsForNode(node: UiWorkflowGraph["nodes"][number], edges: UiWorkflowGraph["edges"]) {
  if (node.type === "if") return ["true", "false"];
  if (node.type === "loop") return ["body", "done"];
  if (node.type === "approval") return ["approved", "rejected"];
  if (node.type === "agent" || node.type === "shell") return ["success", "failure"];
  if (node.type === "parallel") {
    const configured = Array.isArray(node.config.branches) ? node.config.branches.map(String).filter(Boolean) : [];
    const connected = edges.filter((edge) => edge.from === node.id).map((edge) => edge.outlet);
    return [...new Set(configured.length ? configured : connected.length ? connected : ["branch-1", "branch-2"])];
  }
  return ["default"];
}

function outletTone(outlet: string) {
  if (["true", "body", "success", "approved"].includes(outlet)) return "success";
  if (["false", "done", "failure", "rejected"].includes(outlet)) return "failure";
  return "neutral";
}

function outletLabel(outlet: string) {
  const labels: Record<string, string> = {
    default: "Continue",
    success: "Success",
    failure: "Failure",
    true: "Yes",
    false: "No",
    body: "Repeat",
    done: "Done",
    approved: "Approved",
    rejected: "Rejected"
  };
  return labels[outlet] ?? outlet.replace(/[-_]+/g, " ").replace(/\b\w/g, (value) => value.toUpperCase());
}

function labelForType(type: WorkflowNodeType) {
  if (type === "shell") return "Shell";
  if (type === "start") return "Trigger";
  if (type === "if") return "Condition";
  return type;
}

function iconForType(type: WorkflowNodeType): ReactNode {
  if (type === "agent") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <circle cx="12" cy="8" r="3.5" />
        <path d="M5 20c.7-4 3-6 7-6s6.3 2 7 6" strokeLinecap="round" />
      </svg>
    );
  }
  if (type === "shell") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2.5" />
        <path d="m7 9 3 3-3 3M13 15h4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (type === "if") return "◇";
  if (type === "loop") return "↻";
  if (type === "parallel") return "∥";
  if (type === "approval") return "✓";
  if (type === "start") return "↯";
  return "↗";
}

export function getCardNodeBadges(
  node: UiWorkflowGraph["nodes"][number],
  agentProfiles: AgentProfile[]
): string[] {
  if (node.type === "agent") {
    const profileId = String(node.config.agentProfileId ?? "");
    const profile = agentProfiles.find((item) => item.id === profileId);
    const tools = literalBindingValue(node, "/skills")
      ?? literalBindingValue(node, "/tools")
      ?? node.config.tools;
    const mcp = literalBindingValue(node, "/mcp") ?? node.config.mcp;
    const agentProfile = profile?.name ?? (profileId || "agent not selected");
    return [
      `${configuredItemCount(tools)} tools`,
      `${configuredItemCount(mcp)} mcps`,
      agentProfile
    ];
  }

  if (node.type === "shell") {
    const executable = node.io.bindings.find((binding) => binding.target === "/command")?.value;
    return [bindingBadgeValue(executable, "executable not set")];
  }

  return [];
}

function configuredItemCount(value: unknown) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") return Object.keys(value).length;
  return 0;
}

function bindingBadgeValue(
  binding: UiWorkflowGraph["nodes"][number]["io"]["bindings"][number]["value"] | undefined,
  fallback: string
) {
  if (!binding) return fallback;
  if (binding.kind === "literal") {
    return typeof binding.value === "string" && binding.value.trim()
      ? binding.value
      : fallback;
  }
  if (binding.kind === "path") return binding.source;
  if (binding.kind === "expression") return "expression";
  if (binding.kind === "template") return "template";
  return "default";
}

function literalBindingValue(node: UiWorkflowGraph["nodes"][number], target: string) {
  const value = node.io.bindings.find((binding) => binding.target === target)?.value;
  return value?.kind === "literal" ? value.value : undefined;
}

function colorForType(type: WorkflowNodeType) {
  if (type === "shell") return "teal";
  if (type === "if" || type === "approval") return "orange";
  if (type === "loop") return "green";
  if (type === "parallel") return "blue";
  return "purple";
}

function descriptionForNode(node: UiWorkflowGraph["nodes"][number]) {
  if (node.type === "start") return "Workflow entry trigger";
  if (node.type === "agent") return "Define role, instructions, tools, and structured output";
  if (node.type === "shell") return "Execute a scoped command";
  if (node.type === "if") return "Choose an execution path from an expression";
  if (node.type === "approval") return "Wait for a human decision";
  if (node.type === "loop") return "Repeat a bounded workflow region";
  if (node.type === "parallel") return "Fan out independent work";
  if (node.type === "join") return "Wait for parallel branches";
  return "Workflow step";
}

function terminalPendingStatus(runGraph: RunGraphSnapshot | null, status?: string) {
  if (status === "pending" && runGraph && ["succeeded", "failed", "canceled"].includes(runGraph.run.status)) return "skipped";
  return status;
}

function statusForNode(type: WorkflowNodeType, runStatus?: string) {
  if (runStatus) return runStatus;
  if (type === "start") return "validated";
  if (type === "if" || type === "approval") return "review";
  if (type === "shell") return "awaiting";
  return "ready";
}

function statusClass(status?: string) {
  if (status === "succeeded" || status === "validated" || status === "ready") return "pass";
  if (status === "running") return "running";
  if (status === "failed" || status === "canceled") return "stop";
  if (status === "review" || status === "waiting") return "warn";
  return "ready";
}

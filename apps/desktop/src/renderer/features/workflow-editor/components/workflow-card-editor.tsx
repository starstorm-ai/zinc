import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Button,
  Card,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Persona,
  Tooltip,
  type PersonaProps
} from "@fluentui/react-components";
import {
  Dismiss16Regular
} from "@fluentui/react-icons";
import type { BuiltinNodeKind, NodeKind } from "@any-harness/node-schema";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import type { AgentProfile } from "@any-harness/sdk/api";
import {
  workflowNodeAvatarProps,
  workflowNodeDescription,
  workflowNodeIcon,
  workflowOutletTone,
  workflowNodeTypeLabel,
  workflowPresenceStatus
} from "./workflow-node-presentation";

export { workflowPresenceStatus as presenceForExecutionStatus } from "./workflow-node-presentation";

type AddMenuTarget = { nodeId: string; outlet: string };
export type CardTreeNode = {
  node: EditableWorkflowGraph["nodes"][number];
  incomingEdge?: EditableWorkflowGraph["edges"][number];
  children: CardTreeNode[];
};

/** Any Harness adapter that maps an editable workflow graph into the card composer UI. */
export function WorkflowCardEditor({
  graph,
  selectedNodeId,
  runSnapshot,
  nodeTypes,
  agentProfiles,
  onSelectNode,
  onSelectEdge,
  onDeleteNode,
  onCreateNode
}: {
  graph: EditableWorkflowGraph | null;
  selectedNodeId: string;
  runSnapshot: ExecutionSnapshot | null;
  nodeTypes: Array<{ kind: BuiltinNodeKind; name: string; disabled?: boolean }>;
  agentProfiles: AgentProfile[];
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onCreateNode: (sourceId: string, outlet: string, type: BuiltinNodeKind) => void;
}) {
  const [addMenu, setAddMenu] = useState<AddMenuTarget>();
  const forest = useMemo(() => graph ? buildCardForest(graph) : [], [graph]);
  const runNodes = useMemo(
    () => new Map(runSnapshot?.nodeSummaries.map((node) => [node.workflowNodeId, node]) ?? []),
    [runSnapshot]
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
                  const runStatus = terminalPendingStatus(runSnapshot, runNodes.get(node.id)?.status);
                  const status = statusForNode(node.kind, runStatus);
                  const selected = selectedNodeId === node.id;
                  const incomingTone = incoming.length === 1 ? workflowOutletTone(incoming[0].outlet) : "neutral";
                  const metadata = getWorkflowNodeMetadata(node, agentProfiles);

                  return (
                    <Card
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
                      <Tooltip content="Delete node" relationship="label">
                        <Button
                          appearance="subtle"
                          size="small"
                          className="cardDeleteButton"
                          type="button"
                          icon={<Dismiss16Regular />}
                          aria-label={`Delete ${node.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onDeleteNode(node.id);
                          }}
                        />
                      </Tooltip>

                      <ResponsiveNodePersona
                        node={node}
                        status={status}
                        metadata={metadata}
                      />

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
                            <Menu
                              key={outlet}
                              open={active}
                              positioning={{
                                position: "after",
                                align: "top",
                                offset: 8,
                                flipBoundary: "window",
                                overflowBoundary: "window",
                                overflowBoundaryPadding: 12,
                                autoSize: "height"
                              }}
                              onOpenChange={(_event, data) => setAddMenu(data.open ? { nodeId: node.id, outlet } : undefined)}
                            >
                              <MenuTrigger disableButtonEnhancement>
                                <Button
                                  type="button"
                                  appearance="subtle"
                                  className={`cardBranchAction ${workflowOutletTone(outlet)} ${connected ? "connected" : ""} ${active ? "active" : ""}`}
                                  title={`Add the next step on ${outletLabel(outlet)}`}
                                  aria-label={`Add next step on ${outletLabel(outlet)}`}
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  <small>{outletLabel(outlet)}</small>
                                </Button>
                              </MenuTrigger>
                              <MenuPopover
                                className="cardAddMenu"
                                style={{ width: 240, minWidth: 240, maxWidth: "calc(100vw - 24px)" }}
                                onClick={(event) => event.stopPropagation()}
                              >
                                <MenuList aria-label={`Add a node after ${outletLabel(outlet)}`}>
                                  {nodeTypes.map((item) => (
                                    <MenuItem
                                      key={item.kind}
                                      disabled={item.disabled}
                                      icon={menuIconForType(item.kind)}
                                      onClick={() => {
                                        onCreateNode(node.id, outlet, item.kind);
                                        setAddMenu(undefined);
                                      }}
                                    >
                                      {labelForType(item.kind)}
                                    </MenuItem>
                                  ))}
                                </MenuList>
                              </MenuPopover>
                            </Menu>
                          );
                        })}
                      </div>
                    </Card>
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
              className={`cardBranchGroup ${workflowOutletTone(group.outlet)}`}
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

type ResponsivePersonaSize = Extract<NonNullable<PersonaProps["size"]>, "small" | "large" | "huge">;

function ResponsiveNodePersona({
  node,
  status,
  metadata
}: {
  node: EditableWorkflowGraph["nodes"][number];
  status: string;
  metadata: string[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<ResponsivePersonaSize>("huge");
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = () => {
      const { width, height } = container.getBoundingClientRect();
      const nextSize = personaSizeForBounds(width, height);
      setSize((current) => current === nextSize ? current : nextSize);
      setCompact(height < 64);
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={containerRef}
      className="workflowNodePersonaBody composerNodeBody"
      data-persona-size={size}
      data-persona-compact={compact || undefined}
    >
      <WorkflowNodePersonaContent
        nodeType={node.kind}
        name={node.name}
        status={status}
        description={workflowNodeDescription(node)}
        nodeId={node.id}
        metadata={metadata}
        size={size}
        compact={compact}
      />
    </div>
  );
}

export function WorkflowNodePersonaContent({
  nodeType,
  name,
  status,
  description,
  nodeId,
  metadata,
  size,
  compact = false
}: {
  nodeType: NodeKind;
  name: string;
  status: string;
  description: string;
  nodeId: string;
  metadata: string[];
  size: ResponsivePersonaSize;
  compact?: boolean;
}) {
  const metadataText = metadata.length > 0 ? metadata.join(" · ") : description;

  return (
    <Persona
      className="composerNodePersona"
      size={size}
      name={name}
      textPosition={compact || size === "small" ? "after" : "below"}
      textAlignment="center"
      avatar={{
        ...workflowNodeAvatarProps(nodeType),
        "aria-label": `${labelForType(nodeType)} node`
      }}
      presence={{
        status: workflowPresenceStatus(status),
        "aria-label": `Execution status: ${status}`
      }}
      secondaryText={`${labelForType(nodeType)} · ${status}`}
      tertiaryText={metadataText}
      quaternaryText={`ID · ${nodeId}`}
    />
  );
}

export function personaSizeForBounds(width: number, height: number): ResponsivePersonaSize {
  if (width < 250 || height < 150) return "small";
  if (width >= 760 && height >= 180) return "huge";
  if (width < 460 || height < 230) return "large";
  return "huge";
}

export function buildCardForest(graph: EditableWorkflowGraph) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, EditableWorkflowGraph["edges"]>();
  const incomingCount = new Map(graph.nodes.map((node) => [node.id, 0]));
  for (const edge of graph.edges) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) continue;
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
    incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
  }

  for (const edges of outgoing.values()) {
    edges.sort((left, right) => {
      const toneOrder = { success: 0, neutral: 1, failure: 2 };
      const toneDifference = toneOrder[workflowOutletTone(left.outlet)] - toneOrder[workflowOutletTone(right.outlet)];
      if (toneDifference) return toneDifference;
      const leftNode = nodes.get(left.to);
      const rightNode = nodes.get(right.to);
      return leftNode && rightNode ? compareNodes(leftNode, rightNode) : left.to.localeCompare(right.to);
    });
  }

  const rootCandidates = graph.nodes
    .filter((node) => incomingCount.get(node.id) === 0)
    .sort(compareNodes);
  const visited = new Set<string>();

  const buildTree = (
    nodeId: string,
    incomingEdge?: EditableWorkflowGraph["edges"][number]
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
  left: EditableWorkflowGraph["nodes"][number],
  right: EditableWorkflowGraph["nodes"][number]
) {
  return left.y - right.y || left.x - right.x || left.name.localeCompare(right.name);
}

function outletsForNode(node: EditableWorkflowGraph["nodes"][number], edges: EditableWorkflowGraph["edges"]) {
  if (node.kind === "any-harness:if") return ["true", "false"];
  if (node.kind === "any-harness:loop") return ["body", "done"];
  if (node.kind === "any-harness:approval") return ["approved", "rejected"];
  if (node.kind === "any-harness:agent" || node.kind === "any-harness:shell") return ["success", "failure"];
  if (node.kind === "any-harness:parallel") {
    const configured = Array.isArray(node.config.branches) ? node.config.branches.map(String).filter(Boolean) : [];
    const connected = edges.filter((edge) => edge.from === node.id).map((edge) => edge.outlet);
    return [...new Set(configured.length ? configured : connected.length ? connected : ["branch-1", "branch-2"])];
  }
  return ["default"];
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

function labelForType(type: NodeKind) {
  return workflowNodeTypeLabel(type);
}

function menuIconForType(type: NodeKind) {
  return workflowNodeIcon(type, 20);
}

export function getWorkflowNodeMetadata(
  node: EditableWorkflowGraph["nodes"][number],
  agentProfiles: AgentProfile[]
): string[] {
  if (node.kind === "any-harness:agent") {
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

  if (node.kind === "any-harness:shell") {
    const executable = node.io.bindings.find((binding) => binding.target === "/command")?.value;
    return [bindingMetadataValue(executable, "executable not set")];
  }

  return [];
}

function configuredItemCount(value: unknown) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") return Object.keys(value).length;
  return 0;
}

function bindingMetadataValue(
  binding: EditableWorkflowGraph["nodes"][number]["io"]["bindings"][number]["value"] | undefined,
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

function literalBindingValue(node: EditableWorkflowGraph["nodes"][number], target: string) {
  const value = node.io.bindings.find((binding) => binding.target === target)?.value;
  return value?.kind === "literal" ? value.value : undefined;
}

function terminalPendingStatus(runSnapshot: ExecutionSnapshot | null, status?: string) {
  if (status === "pending" && runSnapshot && ["succeeded", "failed", "canceled"].includes(runSnapshot.run.status)) return "skipped";
  return status;
}

function statusForNode(type: NodeKind, runStatus?: string) {
  if (runStatus) return runStatus;
  if (type === "any-harness:if" || type === "any-harness:approval") return "review";
  if (type === "any-harness:shell") return "awaiting";
  return "ready";
}

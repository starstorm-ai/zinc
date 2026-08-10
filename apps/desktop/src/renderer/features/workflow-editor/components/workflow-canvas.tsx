import React, { useCallback, useMemo, useState } from "react";
import { Button, Tooltip } from "@fluentui/react-components";
import { Dismiss16Regular } from "@fluentui/react-icons";
import {
  Background,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { NodeKind } from "@any-harness/node-schema";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import type { AgentDetection } from "@any-harness/sdk/api";
import { getWorkflowNodeMetadata, WorkflowNodePersonaContent } from "./workflow-card-editor";
import { workflowNodeDescription, workflowOutletTone } from "./workflow-node-presentation";

type WorkflowFlowNodeData = {
  nodeId: string;
  label: string;
  description: string;
  nodeType: NodeKind;
  status?: string;
  metadata: string[];
  incomingTone: "success" | "failure" | "neutral";
  outlets: string[];
  pendingSource?: { nodeId: string; handleId: string };
  deletable: boolean;
  onDelete: (nodeId: string) => void;
  onHandleClick: (input: { nodeId: string; handleId: string; handleType: "source" | "target" }) => void;
};
type WorkflowFlowNode = Node<WorkflowFlowNodeData>;
type WorkflowFlowEdge = Edge;

export function WorkflowCanvas({
  graph,
  selectedNodeId,
  selectedNodeIds,
  runSnapshot,
  agents,
  onSelectNode,
  onSelectEdge,
  onGraphChange,
  onDeleteNode
}: {
  graph: EditableWorkflowGraph | null;
  selectedNodeId: string;
  selectedNodeIds: string[];
  runSnapshot: ExecutionSnapshot | null;
  agents: AgentDetection[];
  onSelectNode: (id: string, ids?: string[]) => void;
  onSelectEdge: (id: string) => void;
  onGraphChange: (graph: EditableWorkflowGraph) => void;
  onDeleteNode: (nodeId: string) => void;
}) {
  const runNodes = useMemo(() => new Map(runSnapshot?.nodeSummaries.map((node) => [node.workflowNodeId, node]) ?? []), [runSnapshot]);
  const selectedNodeIdSet = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds]);
  const agentProfiles = useMemo(() => agents.map((agent) => agent.profile), [agents]);
  const [pendingSource, setPendingSource] = useState<{ nodeId: string; handleId: string } | undefined>();
  const createGraphEdge = useCallback(
    (source: string, target: string, sourceHandle = "default") => {
      if (!graph || source === target) return;
      const exists = graph.edges.some((edge) => edge.from === source && edge.to === target && (edge.outlet ?? "default") === sourceHandle);
      if (exists) return;
      const edge = { id: `e_${source}_${target}_${Date.now().toString(36)}`, from: source, to: target, outlet: sourceHandle };
      onGraphChange({ ...graph, edges: [...graph.edges, edge] });
    },
    [graph, onGraphChange]
  );
  const onHandleClick = useCallback(
    (input: { nodeId: string; handleId: string; handleType: "source" | "target" }) => {
      if (input.handleType === "source") {
        setPendingSource((current) => (current?.nodeId === input.nodeId && current.handleId === input.handleId ? undefined : { nodeId: input.nodeId, handleId: input.handleId }));
        return;
      }
      if (!pendingSource) return;
      createGraphEdge(pendingSource.nodeId, input.nodeId, pendingSource.handleId);
      setPendingSource(undefined);
    },
    [createGraphEdge, pendingSource]
  );
  const nodes = useMemo(
    () =>
      graph?.nodes.map<WorkflowFlowNode>((node) => {
        const incoming = graph.edges.filter((edge) => edge.to === node.id);
        return {
          id: node.id,
          type: "workflow",
          position: { x: node.x, y: node.y },
          selected: selectedNodeIdSet.has(node.id) || node.id === selectedNodeId,
          data: {
            nodeId: node.id,
            label: node.name,
            description: workflowNodeDescription(node),
            nodeType: node.kind,
            status: statusForNode(node.kind, terminalPendingStatus(runSnapshot, runNodes.get(node.id)?.status)),
            metadata: getWorkflowNodeMetadata(node, agentProfiles),
            incomingTone: incoming.length === 1 ? workflowOutletTone(incoming[0].outlet) : "neutral",
            outlets: outletsForNode(node, graph.edges),
            pendingSource,
            deletable: true,
            onDelete: onDeleteNode,
            onHandleClick
          }
        };
      }) ?? [],
    [agentProfiles, graph, onDeleteNode, onHandleClick, pendingSource, runNodes, selectedNodeId, selectedNodeIdSet]
  );
  const edges = useMemo(
    () =>
      graph?.edges.map<WorkflowFlowEdge>((edge) => ({
        id: edge.id,
        source: edge.from,
        target: edge.to,
        sourceHandle: edge.outlet,
        animated: Boolean(runNodes.get(edge.from)?.status === "running"),
        type: "smoothstep"
      })) ?? [],
    [graph, runNodes]
  );
  const onNodesChange = useCallback(
    (changes: NodeChange<WorkflowFlowNode>[]) => {
      if (!graph) return;
      const changed = applyNodeChanges(changes, nodes);
      const positions = new Map(changed.map((node) => [node.id, node.position]));
      const removed = new Set(changes.filter((change) => change.type === "remove").map((change) => change.id));
      onGraphChange({
        ...graph,
        nodes: graph.nodes
          .filter((node) => !removed.has(node.id))
          .map((node) => {
            const position = positions.get(node.id);
            return position ? { ...node, x: Math.round(position.x), y: Math.round(position.y) } : node;
          }),
        edges: graph.edges.filter((edge) => !removed.has(edge.from) && !removed.has(edge.to))
      });
    },
    [graph, nodes, onGraphChange]
  );
  const onEdgesChange = useCallback(
    (changes: EdgeChange<WorkflowFlowEdge>[]) => {
      if (!graph) return;
      const changed = applyEdgeChanges(changes, edges);
      onGraphChange({
        ...graph,
        edges: changed.map((edge) => ({ id: edge.id, from: edge.source, to: edge.target, outlet: typeof edge.sourceHandle === "string" ? edge.sourceHandle : "default" }))
      });
    },
    [edges, graph, onGraphChange]
  );
  const onConnect = useCallback(
    (connection: Connection) => {
      if (!graph || !connection.source || !connection.target) return;
      const sourceHandle = typeof connection.sourceHandle === "string" ? connection.sourceHandle : "default";
      createGraphEdge(connection.source, connection.target, sourceHandle);
    },
    [createGraphEdge, graph]
  );
  if (!graph) return <div className="empty">No workflow loaded.</div>;
  return (
    <div className="flowStage">
      <ReactFlowProvider>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          selectionOnDrag={false}
          panOnDrag
          multiSelectionKeyCode={null}
          selectionKeyCode={null}
          onNodeClick={(event, node) => {
            event.stopPropagation();
            if (pendingSource) {
              createGraphEdge(pendingSource.nodeId, node.id, pendingSource.handleId);
              setPendingSource(undefined);
            }
            onSelectNode(node.id, [node.id]);
          }}
          onEdgeClick={(_event, edge) => onSelectEdge(edge.id)}
          onPaneClick={() => {
            setPendingSource(undefined);
            onSelectNode("", []);
            onSelectEdge("");
          }}
          fitView
          minZoom={0.35}
          maxZoom={1.6}
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <Background color="#0B120E24" gap={24} />
          <MiniMap position="bottom-left" pannable zoomable />
        </ReactFlow>
      </ReactFlowProvider>
    </div>
  );
}

const nodeTypes = { workflow: WorkflowNodeView };

function WorkflowNodeView({ data, selected }: NodeProps<WorkflowFlowNode>) {
  const outlets = data.outlets;
  return (
    <div className={`flowNode ${selected ? "selected" : ""}`}>
      <span className={`cardIncomingRail ${data.incomingTone}`} aria-hidden="true" />
      {data.deletable && (
        <Tooltip content="Delete node" relationship="label">
          <Button
          appearance="subtle"
          size="small"
          icon={<Dismiss16Regular />}
          className="nodeDeleteBubble"
          aria-label="Delete node"
          onClick={(event) => {
            event.stopPropagation();
            data.onDelete(data.nodeId);
          }}
          />
        </Tooltip>
      )}
      <Handle
        className="flowHandle targetHandle"
        type="target"
        position={Position.Left}
        onClick={(event) => {
          event.stopPropagation();
          data.onHandleClick({ nodeId: data.nodeId, handleId: "target", handleType: "target" });
        }}
      />
      <div className="workflowNodePersonaBody canvasNodeBody" data-persona-size="large">
        <WorkflowNodePersonaContent
          nodeType={data.nodeType}
          name={data.label}
          status={data.status ?? "ready"}
          description={data.description}
          nodeId={data.nodeId}
          metadata={data.metadata}
          size="large"
        />
      </div>
      <div
        className={`canvasBranchRail outlets-${outlets.length}`}
        aria-hidden="true"
        style={{ gridTemplateRows: `repeat(${outlets.length}, minmax(0, 1fr))` }}
      >
        {outlets.map((outlet) => <span className={workflowOutletTone(outlet)} key={outlet} />)}
      </div>
      {outlets.map((outlet, index) => (
        <Handle
          key={outlet}
          id={outlet}
          className={`flowHandle sourceHandle ${outlet} ${outlets.length === 1 ? "single" : "split"} index-${index} ${
            data.pendingSource?.nodeId === data.nodeId && data.pendingSource.handleId === outlet ? "active" : ""
          }`}
          type="source"
          position={Position.Right}
          title={outletLabel(outlet)}
          style={outlets.length > 2 ? { top: `${((index + 1) / (outlets.length + 1)) * 100}%` } : undefined}
          onClick={(event) => {
            event.stopPropagation();
            data.onHandleClick({ nodeId: data.nodeId, handleId: outlet, handleType: "source" });
          }}
        />
      ))}
    </div>
  );
}

function outletsForNode(node: EditableWorkflowGraph["nodes"][number], edges: EditableWorkflowGraph["edges"]) {
  if (node.kind === "any-harness:if") return ["true", "false"];
  if (node.kind === "any-harness:loop") return ["body", "done"];
  if (node.kind === "any-harness:approval") return ["approved", "rejected"];
  if (["any-harness:agent", "any-harness:shell"].includes(node.kind)) return ["success", "failure"];
  if (node.kind === "any-harness:parallel") {
    const configured = Array.isArray(node.config.branches) ? node.config.branches.map(String).filter(Boolean) : [];
    const connected = edges.filter((edge) => edge.from === node.id).map((edge) => edge.outlet);
    return [...new Set(configured.length ? configured : connected.length ? connected : ["branch-1", "branch-2"])];
  }
  return ["default"];
}

function outletLabel(outlet: string) {
  const labels: Record<string, string> = { default: "Continue", success: "Success", failure: "Failure", true: "Yes", false: "No", body: "Repeat", done: "Done", approved: "Approved", rejected: "Rejected" };
  return labels[outlet] ?? humanizeFieldName(outlet);
}

function humanizeFieldName(value: string) {
  const words = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function statusForNode(type: NodeKind, runStatus?: string) {
  if (runStatus) return runStatus;
  if (type === "any-harness:if" || type === "any-harness:approval") return "review";
  if (type === "any-harness:shell") return "awaiting";
  return "ready";
}

function terminalPendingStatus(runSnapshot: ExecutionSnapshot | null, status?: string) {
  if (status === "pending" && runSnapshot && ["succeeded", "failed", "canceled"].includes(runSnapshot.run.status)) return "skipped";
  return status;
}

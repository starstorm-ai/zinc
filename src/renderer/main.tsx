import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  Field,
  FluentProvider,
  Input,
  MessageBar,
  MessageBarBody,
  Select,
  Spinner,
  Tab,
  TabList,
  Text,
  Textarea,
  Tooltip,
  webLightTheme,
  type BadgeProps
} from "@fluentui/react-components";
import {
  Add20Regular,
  ArrowUp20Regular,
  Bot24Regular,
  BranchFork20Regular,
  Delete16Regular,
  Dismiss16Regular,
  FlashFlow20Regular,
  Person24Regular,
  Server24Regular,
  Stop16Regular,
  WindowConsole20Regular,
  Wrench24Regular
} from "@fluentui/react-icons";
import {
  Background,
  Controls,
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
import type {
  AgentProfile,
  JsonValue,
  RunGraphSnapshot,
  RunRecord,
  UiWorkflowGraph,
  WorkflowNodeType,
  WorkflowRecord,
  WorkflowValidationResult,
  WorkflowVersionRecord
} from "../shared/types";
import {
  buildAgentDialogue,
  buildAgentInputDialogue,
  collectShellTranscript,
  formatRuntimeValue,
  type AgentDialogueContentItem,
  type AgentDialogueMessage
} from "./node-interaction-model";
import { NodeInspectorV03 } from "./node-inspector-v03";
import { InspectorDrawer, InspectorSection, InspectorTabs } from "./inspector-components";
import {
  getWorkflowNodeMetadata,
  WorkflowCardComposer,
  WorkflowNodePersonaContent
} from "./workflow-card-composer";
import {
  workflowNodeAvatarProps,
  workflowNodeDescription,
  workflowOutletTone,
  workflowNodeTypeLabel,
} from "./workflow-node-visuals";
import "./styles.css";

type AgentDetection = { profile: AgentProfile; installed: boolean; modes: string[] };
type WorkflowFlowNodeData = {
  nodeId: string;
  label: string;
  description: string;
  nodeType: WorkflowNodeType;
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

const workflowViewStorageKey = "any-harness.workflow-view";
const workflowInspectorModeStorageKey = "any-harness.workflow-inspector-advanced";
type WorkflowViewMode = "canvas" | "cards";
const cardAgentPanelMinHeight = 180;
const cardAgentPanelFallbackHeight = 520;
const cardWorkspaceMinHeight = 260;
const cardTabsHeight = 44;

type NodeTemplate = { type: WorkflowNodeType; name: string; description: string; config: Record<string, unknown>; disabled?: boolean };

const nodeTemplates: NodeTemplate[] = [
  {
    type: "agent",
    name: "Agent node",
    description: "Define role, model, instructions",
    config: {
      agentProfileId: "codex-default",
      executionMode: "oneshot",
      result: { mode: "structuredRequired" },
      permissions: { access: "full" }
    }
  },
  {
    type: "shell",
    name: "Shell node",
    description: "Run a scoped command",
    config: {
      output: { maxOutputBytes: 256000, stripAnsi: true },
      successPolicy: { exitCodes: [0], failOnStderr: false },
      permissions: { requiresApproval: false, destructiveCommands: "ask" }
    }
  },
  { type: "parallel", name: "Parallel node", description: "Fan out and merge", config: { branches: ["branch-1", "branch-2"], maxConcurrency: 2, failPolicy: "waitAll", joinId: "" }, disabled: true },
  { type: "join", name: "Join node", description: "Wait for branches", config: { mode: "parallel", waitFor: "all", gatewayId: "" }, disabled: true },
  { type: "if", name: "If node", description: "Route by condition", config: { condition: { mode: "expression", expression: { language: "javascript", source: "" } } } },
  { type: "loop", name: "Loop node", description: "Repeat a bounded region", config: { condition: { mode: "expression", expression: { language: "javascript", source: "" } }, maxIterations: 3 } },
  { type: "approval", name: "Approval node", description: "Pause for decision", config: { message: "Approve this step?", options: ["approved", "rejected"] }, disabled: true }
];

function App() {
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [graph, setGraph] = useState<UiWorkflowGraph | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState("");
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState("");
  const [validation, setValidation] = useState<WorkflowValidationResult | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [runGraph, setRunGraph] = useState<RunGraphSnapshot | null>(null);
  const [agents, setAgents] = useState<AgentDetection[]>([]);
  const [interactionError, setInteractionError] = useState("");
  const [startingRun, setStartingRun] = useState(false);
  const [dslText, setDslText] = useState("");
  const [viewMode, setViewMode] = useState<WorkflowViewMode>(() =>
    window.localStorage.getItem(workflowViewStorageKey) === "cards" ? "cards" : "canvas"
  );
  const [cardAgentPanelHeight, setCardAgentPanelHeight] = useState(cardAgentPanelFallbackHeight);
  const [cardAgentPanelLimit, setCardAgentPanelLimit] = useState(cardAgentPanelFallbackHeight);
  const [resizingCardAgentPanel, setResizingCardAgentPanel] = useState(false);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const cardEditorRef = useRef<HTMLElement>(null);
  const cardAgentResizeRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    maxHeight: number;
  }>();
  const startingRunRef = useRef(false);
  const inspectorBaselineRef = useRef<{
    selectionKey: string;
    node?: UiWorkflowGraph["nodes"][number];
    edge?: UiWorkflowGraph["edges"][number];
    workflow?: { name: string; description: string };
  }>();

  const selectedWorkflow = workflows.find((item) => item.id === selectedWorkflowId);
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = graph?.edges.find((edge) => edge.id === selectedEdgeId);
  const selectedRun = runs.find((run) => run.id === selectedRunId && run.workflowId === selectedWorkflowId);
  const visibleRunGraph = runGraph?.run.workflowId === selectedWorkflowId ? runGraph : null;
  const isRunActive = isActiveRun(selectedRun);
  const inspectorSelectionKey = selectedNode
    ? `node:${selectedNode.id}`
    : selectedEdge
      ? `edge:${selectedEdge.id}`
      : `workflow:${selectedWorkflowId}`;

  useEffect(() => {
    void bootstrap();
  }, []);

  useEffect(() => {
    window.localStorage.setItem(workflowViewStorageKey, viewMode);
  }, [viewMode]);

  React.useLayoutEffect(() => {
    if (viewMode !== "cards" || !cardEditorRef.current) return;
    const syncPanelLimit = (maximize: boolean) => {
      const nextLimit = availableCardAgentPanelMaxHeight();
      setCardAgentPanelLimit(nextLimit);
      setCardAgentPanelHeight((height) => maximize ? nextLimit : Math.min(height, nextLimit));
    };
    syncPanelLimit(true);
    const observer = new ResizeObserver(() => syncPanelLimit(false));
    observer.observe(cardEditorRef.current);
    return () => observer.disconnect();
  }, [viewMode]);

  useEffect(() => {
    inspectorRef.current?.scrollTo({ top: 0 });
    setInteractionError("");
  }, [selectedWorkflowId, selectedNodeId, selectedEdgeId]);

  useEffect(() => {
    captureInspectorBaseline();
  }, [inspectorSelectionKey]);

  useEffect(() => {
    const offEvent = window.anyHarness.onRunEvent(() => {
      void refreshRunState(selectedRunId);
    });
    const offUpdated = window.anyHarness.onRunUpdated((runId) => {
      void loadRuns();
      if (!selectedRunId || runId === selectedRunId) void refreshRunState(runId);
    });
    return () => {
      offEvent();
      offUpdated();
    };
  }, [selectedRunId]);

  useEffect(() => {
    if (!graph || !selectedWorkflowId) return;
    const timeout = window.setTimeout(() => {
      void window.anyHarness.updateWorkflowDraft(selectedWorkflowId, graph).then((updated: WorkflowRecord) => {
        setWorkflows((rows) => rows.map((item) => (item.id === updated.id ? updated : item)));
      });
    }, 500);
    return () => window.clearTimeout(timeout);
  }, [graph, selectedWorkflowId]);

  async function bootstrap() {
    const [workflowRows, runRows, agentRows] = await Promise.all([
      window.anyHarness.listWorkflows() as Promise<WorkflowRecord[]>,
      window.anyHarness.listRuns() as Promise<RunRecord[]>,
      (window.anyHarness.detectAgents() as Promise<AgentDetection[]>).catch(() => [])
    ]);
    setWorkflows(workflowRows);
    setRuns(runRows);
    setAgents(agentRows);
    const workflow = workflowRows[0];
    if (workflow) await selectWorkflow(workflow);
    if (runRows[0]) await refreshRunState(runRows[0].id);
  }

  async function loadWorkflows(nextSelectedId?: string) {
    const rows = (await window.anyHarness.listWorkflows()) as WorkflowRecord[];
    setWorkflows(rows);
    const next = rows.find((item) => item.id === nextSelectedId) ?? rows.find((item) => item.id === selectedWorkflowId) ?? rows[0];
    if (next) await selectWorkflow(next);
    else {
      setSelectedWorkflowId("");
      setGraph(null);
      setSelectedNodeId("");
      setSelectedNodeIds([]);
    }
  }

  async function selectWorkflow(workflow: WorkflowRecord) {
    const fresh = (await window.anyHarness.getWorkflow(workflow.id)) as WorkflowRecord;
    setSelectedWorkflowId(fresh.id);
    setGraph(fresh.draftGraphJson);
    setSelectedNodeId("");
    setSelectedNodeIds([]);
    setSelectedEdgeId("");
    setValidation(null);
  }

  async function loadRuns() {
    setRuns((await window.anyHarness.listRuns()) as RunRecord[]);
  }

  async function refreshRunState(runId: string) {
    if (!runId) return;
    const snapshot = (await window.anyHarness.getRunGraph(runId)) as RunGraphSnapshot;
    setRunGraph(snapshot);
    setSelectedRunId(runId);
  }

  async function createWorkflow() {
    const created = (await window.anyHarness.createWorkflow({ name: "New workflow", description: "Draft workflow" })) as WorkflowRecord;
    await loadWorkflows(created.id);
  }

  async function deleteWorkflowById(workflowId: string) {
    await window.anyHarness.deleteWorkflow(workflowId);
    await loadWorkflows(workflowId === selectedWorkflowId ? undefined : selectedWorkflowId);
  }

  async function saveDraft() {
    if (!graph) return;
    const updated = (await window.anyHarness.updateWorkflowDraft(graph.id, graph)) as WorkflowRecord;
    setWorkflows((rows) => rows.map((item) => (item.id === updated.id ? updated : item)));
  }

  async function validateDraft() {
    if (!graph) return;
    const result = (await window.anyHarness.validateWorkflow(graph)) as WorkflowValidationResult;
    setValidation(result);
  }

  async function publishDraft() {
    if (!graph) return;
    await saveDraft();
    const version = (await window.anyHarness.publishWorkflow(graph.id)) as WorkflowVersionRecord;
    setValidation(version.validationJson);
    await loadWorkflows(graph.id);
  }

  async function startFromNode(node: UiWorkflowGraph["nodes"][number], payload: Record<string, JsonValue>) {
    if (!selectedWorkflowId || !isRunnableNode(node) || isRunActive || startingRunRef.current) return;
    try {
      startingRunRef.current = true;
      setStartingRun(true);
      setInteractionError("");
      await saveDraft();
      const run = (await window.anyHarness.createAndStartRun({
        workflowId: selectedWorkflowId,
        startNodeId: node.id,
        payload
      })) as RunRecord;
      setSelectedRunId(run.id);
      await loadRuns();
      await refreshRunState(run.id);
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : String(error));
    } finally {
      startingRunRef.current = false;
      setStartingRun(false);
    }
  }

  async function startAgent(prompt: string) {
    if (!selectedNode || selectedNode.type !== "agent") return;
    await startFromNode(selectedNode, { ...buildInitialRunPayload(selectedNode), prompt });
  }

  async function startShell(commandLine: string) {
    if (!selectedNode || selectedNode.type !== "shell") return;
    await startFromNode(selectedNode, { ...buildInitialRunPayload(selectedNode), commandLine });
  }

  async function stopRun() {
    if (!selectedRunId) return;
    await window.anyHarness.cancelRun({ runId: selectedRunId, reason: "Stopped from node interaction" });
    await refreshRunState(selectedRunId);
  }

  function availableCardAgentPanelMaxHeight() {
    const layoutHeight = cardEditorRef.current?.getBoundingClientRect().height ?? 0;
    const availableHeight = layoutHeight - cardTabsHeight - cardWorkspaceMinHeight;
    return Math.max(
      cardAgentPanelMinHeight,
      availableHeight || cardAgentPanelFallbackHeight
    );
  }

  function beginCardAgentPanelResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const maxHeight = availableCardAgentPanelMaxHeight();
    setCardAgentPanelLimit(maxHeight);
    cardAgentResizeRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: cardAgentPanelHeight,
      maxHeight
    };
    setResizingCardAgentPanel(true);
  }

  function moveCardAgentPanelResize(event: React.PointerEvent<HTMLDivElement>) {
    const resize = cardAgentResizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    const nextHeight = resize.startHeight - (event.clientY - resize.startY);
    setCardAgentPanelHeight(Math.max(cardAgentPanelMinHeight, Math.min(resize.maxHeight, nextHeight)));
  }

  function endCardAgentPanelResize(event: React.PointerEvent<HTMLDivElement>) {
    const resize = cardAgentResizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    cardAgentResizeRef.current = undefined;
    setResizingCardAgentPanel(false);
  }

  function resizeCardAgentPanelWithKeyboard(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const direction = event.key === "ArrowUp" ? 1 : -1;
    const maxHeight = availableCardAgentPanelMaxHeight();
    setCardAgentPanelLimit(maxHeight);
    setCardAgentPanelHeight((height) =>
      Math.max(cardAgentPanelMinHeight, Math.min(maxHeight, height + direction * 20))
    );
  }

  async function exportDraftDsl() {
    if (!graph || !selectedWorkflowId) return;
    await window.anyHarness.updateWorkflowDraft(selectedWorkflowId, graph);
    const saved = await window.anyHarness.saveWorkflowDslFile(selectedWorkflowId) as { dsl: unknown } | undefined;
    if (saved) {
      setDslText(JSON.stringify(saved.dsl, null, 2));
      await loadWorkflows(selectedWorkflowId);
    }
  }

  async function importWorkflowDsl() {
    const opened = await window.anyHarness.openWorkflowDslFile() as { dsl: unknown; workflow: WorkflowRecord } | undefined;
    if (!opened) return;
    setDslText(JSON.stringify(opened.dsl, null, 2));
    await loadWorkflows(opened.workflow.id);
  }

  function updateWorkflowMeta(patch: { name?: string; description?: string }) {
    if (!graph || !selectedWorkflow) return;
    if (patch.name !== undefined) setGraph({ ...graph, name: patch.name });
    void window.anyHarness.renameWorkflow(selectedWorkflow.id, patch).then((updated: WorkflowRecord) => {
      setWorkflows((rows) => rows.map((item) => (item.id === updated.id ? updated : item)));
    });
  }

  function addWorkflowNode(template: NodeTemplate, connection?: { sourceId: string; outlet: string }) {
    if (!graph || template.disabled) return;
    const id = `${template.type}_${Date.now().toString(36)}`;
    const source = connection ? graph.nodes.find((node) => node.id === connection.sourceId) : undefined;
    const outgoingCount = source ? graph.edges.filter((edge) => edge.from === source.id).length : 0;
    const column = graph.nodes.length % 3;
    const row = Math.floor(graph.nodes.length / 3);
    const node = {
      id,
      type: template.type,
      name: template.name,
      config: structuredClone(template.config),
      io: createNodeIo(template.type),
      x: source ? source.x + 292 : 72 + column * 292,
      y: source ? source.y + outgoingCount * 176 : 108 + row * 176
    };
    const edge = connection ? {
      id: `e_${connection.sourceId}_${id}_${Date.now().toString(36)}`,
      from: connection.sourceId,
      to: id,
      outlet: connection.outlet
    } : undefined;
    setGraph({
      ...graph,
      nodes: [...graph.nodes, node],
      edges: edge ? [...graph.edges, edge] : graph.edges
    });
    setSelectedNodeId(id);
    setSelectedNodeIds([id]);
    setSelectedEdgeId("");
  }

  function deleteNodeById(nodeId: string) {
    if (!graph) return;
    const node = graph.nodes.find((item) => item.id === nodeId);
    if (!node) return;
    const nextGraph = {
      ...graph,
      nodes: graph.nodes.filter((item) => item.id !== nodeId),
      edges: graph.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId)
    };
    setGraph(nextGraph);
    setSelectedNodeId("");
    setSelectedNodeIds([]);
    setSelectedEdgeId("");
  }

  function updateSelectedNode(patch: Partial<UiWorkflowGraph["nodes"][number]>) {
    if (!selectedNode) return;
    const nodeId = selectedNode.id;
    setGraph((current) => current
      ? { ...current, nodes: current.nodes.map((node) => (node.id === nodeId ? { ...node, ...patch } : node)) }
      : current);
  }

  function updateSelectedNodeConfig(patch: Record<string, unknown>) {
    if (!selectedNode) return;
    const nodeId = selectedNode.id;
    const nodeType = selectedNode.type;
    setGraph((current) => {
      if (!current) return current;
      const currentNode = current.nodes.find((node) => node.id === nodeId);
      if (!currentNode) return current;
      const previousBranches = Array.isArray(currentNode.config.branches) ? currentNode.config.branches.map(String) : [];
      const nextBranches = Array.isArray(patch.branches) ? patch.branches.map(String) : undefined;
      let nodes = current.nodes.map((node) => node.id === nodeId ? { ...node, config: { ...node.config, ...patch } } : node);
      if (nodeType === "parallel" && typeof patch.joinId === "string" && patch.joinId) {
        nodes = nodes.map((node) => node.id === patch.joinId ? { ...node, config: { ...node.config, gatewayId: nodeId } } : node);
      }
      if (nodeType === "join" && typeof patch.gatewayId === "string" && patch.gatewayId) {
        nodes = nodes.map((node) => node.id === patch.gatewayId ? { ...node, config: { ...node.config, joinId: nodeId } } : node);
      }
      const edges = nextBranches
        ? current.edges.map((edge) => {
            if (edge.from !== nodeId) return edge;
            const index = previousBranches.indexOf(edge.outlet);
            return index >= 0 && nextBranches[index] ? { ...edge, outlet: nextBranches[index] } : edge;
          })
        : current.edges;
      return { ...current, nodes, edges };
    });
  }

  function updateSelectedEdgeOutlet(outlet: string) {
    if (!graph || !selectedEdge) return;
    setGraph({ ...graph, edges: graph.edges.map((edge) => (edge.id === selectedEdge.id ? { ...edge, outlet: outlet || "default" } : edge)) });
  }

  function deleteSelectedEdge() {
    if (!graph || !selectedEdge) return;
    setGraph({ ...graph, edges: graph.edges.filter((edge) => edge.id !== selectedEdge.id) });
    setSelectedEdgeId("");
  }

  function captureInspectorBaseline() {
    if (selectedNode) {
      inspectorBaselineRef.current = {
        selectionKey: inspectorSelectionKey,
        node: structuredClone(selectedNode)
      };
      return;
    }
    if (selectedEdge) {
      inspectorBaselineRef.current = {
        selectionKey: inspectorSelectionKey,
        edge: structuredClone(selectedEdge)
      };
      return;
    }
    if (selectedWorkflow && graph) {
      inspectorBaselineRef.current = {
        selectionKey: inspectorSelectionKey,
        workflow: {
          name: graph.name,
          description: selectedWorkflow.description ?? ""
        }
      };
    }
  }

  function resetInspectorValues() {
    const baseline = inspectorBaselineRef.current;
    if (!baseline || baseline.selectionKey !== inspectorSelectionKey) return;
    if (selectedNode && baseline.node) {
      const initialNode = structuredClone(baseline.node);
      setGraph((current) => current
        ? {
            ...current,
            nodes: current.nodes.map((node) => node.id === selectedNode.id
              ? { ...initialNode, x: node.x, y: node.y }
              : node)
          }
        : current);
      return;
    }
    if (selectedEdge && baseline.edge) {
      const initialEdge = structuredClone(baseline.edge);
      setGraph((current) => current
        ? { ...current, edges: current.edges.map((edge) => edge.id === selectedEdge.id ? initialEdge : edge) }
        : current);
      return;
    }
    if (baseline.workflow) updateWorkflowMeta(baseline.workflow);
  }

  async function applyInspectorValues() {
    await saveDraft();
    captureInspectorBaseline();
  }

  const selectedRunNode = selectedNode
    ? visibleRunGraph?.nodes.find((node) => node.workflowNodeId === selectedNode.id)
    : undefined;
  const inspectorStatus = selectedNode
    ? selectedRunNode?.status ?? "draft"
    : validation
      ? validation.ok ? "valid" : "needs review"
      : "not validated";
  const inspectorTypeLabel = selectedNode
    ? `${workflowNodeTypeLabel(selectedNode.type)} node`
    : selectedEdge
      ? "Connection"
      : "Workflow";
  const inspectorTitle = selectedNode
    ? selectedNode.name
    : selectedEdge
      ? `${graph?.nodes.find((node) => node.id === selectedEdge.from)?.name ?? "Source"} → ${graph?.nodes.find((node) => node.id === selectedEdge.to)?.name ?? "Target"}`
      : selectedWorkflow?.name ?? "Workflow";
  const inspectorObjectId = selectedNode?.id ?? selectedEdge?.id ?? selectedWorkflow?.id;
  const inspectorAvatar = selectedNode
    ? <Avatar size={36} {...workflowNodeAvatarProps(selectedNode.type)} />
    : selectedEdge
      ? <Avatar size={36} icon={<BranchFork20Regular />} color="blue" />
      : <Avatar size={36} icon={<FlashFlow20Regular />} color="blue" />;

  const inspectorBody = (
    <>
      {selectedNode ? (
        <NodeInspectorV03
          node={selectedNode}
          graph={graph}
          runGraph={runGraph}
          agents={agents}
          onPatch={updateSelectedNode}
          onConfigPatch={updateSelectedNodeConfig}
        />
      ) : selectedEdge ? (
        <div className="inspectorBody v03Inspector">
          <InspectorSection title="Connection">
            <Field label="Edge outlet">
              <Select value={selectedEdge.outlet ?? "default"} onChange={(event) => updateSelectedEdgeOutlet(event.target.value)}>
                <option value="default">default</option>
                <option value="success">success</option>
                <option value="failure">failure</option>
                <option value="true">true</option>
                <option value="false">false</option>
                <option value="body">body</option>
                <option value="done">done</option>
                <option value="approved">approved</option>
                <option value="rejected">rejected</option>
              </Select>
            </Field>
            <Button appearance="secondary" className="dangerButton" icon={<Delete16Regular />} type="button" onClick={deleteSelectedEdge}>
              Delete connection
            </Button>
          </InspectorSection>
        </div>
      ) : (
        <WorkflowInspector
          workflow={selectedWorkflow}
          graph={graph}
          validation={validation}
          dslText={dslText}
          onMeta={updateWorkflowMeta}
          onValidate={validateDraft}
          onPublish={publishDraft}
          onExportDsl={exportDraftDsl}
          onImportDsl={importWorkflowDsl}
        />
      )}
    </>
  );

  const inspectorContent = (
    <InspectorDrawer
      bodyRef={inspectorRef}
      className={`inspectorPanel ${viewMode === "cards" ? "cardInspectorPanel" : ""}`}
      title={inspectorTitle}
      typeLabel={inspectorTypeLabel}
      objectId={inspectorObjectId}
      avatar={inspectorAvatar}
      status={<StatusBadge status={inspectorStatus} />}
      onReset={resetInspectorValues}
      onApply={() => void applyInspectorValues()}
    >
      {inspectorBody}
    </InspectorDrawer>
  );

  return (
    <main className={`app ${viewMode === "cards" ? "cardApp" : ""}`}>
      <header className={`topbar ${viewMode === "cards" ? "cardTopbar" : ""}`}>
        <div className="brand">
          <div className="mark">A</div>
          <strong>any harness</strong>
        </div>
        <TabList
          className="workflowViewSwitch"
          aria-label="Workflow editor view"
          selectedValue={viewMode}
          onTabSelect={(_event, data) => setViewMode(data.value as WorkflowViewMode)}
          size="small"
        >
          <Tab value="canvas">Canvas</Tab>
          <Tab value="cards">Cards</Tab>
        </TabList>
        {viewMode === "cards" && (
          <>
            <div className="cardTopbarMeta">
              <span><strong>{graph?.nodes.length ?? 0}</strong> nodes</span>
              <i />
              <span><strong>{graph?.edges.length ?? 0}</strong> routes</span>
              <span className="savedState"><i />local draft</span>
            </div>
          </>
        )}
      </header>

      {viewMode === "canvas" ? (
        <section className="layout">
          <section className="canvas" aria-label="Flow canvas">
            <WorkflowCanvas
              graph={graph}
              selectedNodeId={selectedNodeId}
              selectedNodeIds={selectedNodeIds}
              runGraph={visibleRunGraph}
              agents={agents}
              onSelectNode={(id, ids = [id].filter(Boolean)) => {
                setSelectedNodeId(id);
                setSelectedNodeIds(ids);
                setSelectedEdgeId("");
              }}
              onSelectEdge={(id) => {
                setSelectedEdgeId(id);
                setSelectedNodeId("");
                setSelectedNodeIds([]);
              }}
              onGraphChange={setGraph}
              onDeleteNode={deleteNodeById}
            />

            <div className="workflowCards" aria-label="Workflow list">
              <div className="workflowCardList">
                <Tooltip content="New workflow" relationship="label">
                  <Button className="workflowCard workflowCardAdd" onClick={createWorkflow} icon={<Add20Regular />} aria-label="New workflow" />
                </Tooltip>
                {workflows.map((workflow) => (
                  <Card
                    key={workflow.id}
                    className={`workflowCard ${workflow.id === selectedWorkflowId ? "selected" : ""}`}
                    role="button"
                    tabIndex={0}
                    aria-pressed={workflow.id === selectedWorkflowId}
                    onClick={() => selectWorkflow(workflow)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        void selectWorkflow(workflow);
                      }
                    }}
                  >
                    <Button
                      appearance="subtle"
                      size="small"
                      className="workflowDeleteBubble"
                      icon={<Dismiss16Regular />}
                      aria-label={`Delete ${workflow.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        void deleteWorkflowById(workflow.id);
                      }}
                    />
                    <strong>{workflow.name}</strong>
                  </Card>
                ))}
              </div>
            </div>

            <div className="nodeDock">
              {nodeTemplates.map((template) => (
                <Button key={template.type} className="dockButton" disabled={template.disabled} title={template.disabled ? `${workflowNodeTypeLabel(template.type)} node is unavailable` : `Add ${workflowNodeTypeLabel(template.type)} node`} onClick={() => addWorkflowNode(template)}>
                  <Avatar
                    className="dockNodeAvatar"
                    size={28}
                    {...workflowNodeAvatarProps(template.type)}
                    aria-label={`${workflowNodeTypeLabel(template.type)} node`}
                  />
                  <strong>{workflowNodeTypeLabel(template.type)}</strong>
                </Button>
              ))}
            </div>
          </section>

          {inspectorContent}

          <NodeInteractionPanel
            selectedNode={selectedNode}
            runGraph={visibleRunGraph}
            active={isRunActive || startingRun}
            error={interactionError}
            onAgentSend={startAgent}
            onShellSend={startShell}
            onStop={stopRun}
          />
        </section>
      ) : (
        <section
          ref={cardEditorRef}
          className="cardEditorLayout"
          style={{ "--card-agent-height": `${cardAgentPanelHeight}px` } as React.CSSProperties}
        >
          <WorkflowTabs
            workflows={workflows}
            selectedId={selectedWorkflowId}
            onSelect={(workflow) => void selectWorkflow(workflow)}
            onCreate={() => void createWorkflow()}
            onDelete={(workflowId) => void deleteWorkflowById(workflowId)}
          />
          <section className="cardWorkspacePanel" aria-label="Card workflow composer">
            <WorkflowCardComposer
              graph={graph}
              selectedNodeId={selectedNodeId}
              runGraph={visibleRunGraph}
              nodeTypes={nodeTemplates}
              agentProfiles={agents.map((agent) => agent.profile)}
              onSelectNode={(id) => {
                setSelectedNodeId(id);
                setSelectedNodeIds(id ? [id] : []);
                if (id) setSelectedEdgeId("");
              }}
              onSelectEdge={(id) => {
                setSelectedEdgeId(id);
                if (id) {
                  setSelectedNodeId("");
                  setSelectedNodeIds([]);
                }
              }}
              onDeleteNode={deleteNodeById}
              onCreateNode={(sourceId, outlet, type) => {
                const template = nodeTemplates.find((item) => item.type === type);
                if (template) addWorkflowNode(template, { sourceId, outlet });
              }}
            />
          </section>
          {inspectorContent}
          <div className={`cardAgentPanel ${resizingCardAgentPanel ? "resizing" : ""}`}>
            <div
              className="cardAgentResizeHandle"
              role="separator"
              tabIndex={0}
              aria-label="Resize chat panel"
              aria-orientation="horizontal"
              aria-valuemin={cardAgentPanelMinHeight}
              aria-valuemax={Math.round(cardAgentPanelLimit)}
              aria-valuenow={Math.round(cardAgentPanelHeight)}
              onPointerDown={beginCardAgentPanelResize}
              onPointerMove={moveCardAgentPanelResize}
              onPointerUp={endCardAgentPanelResize}
              onPointerCancel={endCardAgentPanelResize}
              onLostPointerCapture={() => {
                cardAgentResizeRef.current = undefined;
                setResizingCardAgentPanel(false);
              }}
              onKeyDown={resizeCardAgentPanelWithKeyboard}
            >
              <span aria-hidden="true" />
            </div>
            <NodeInteractionPanel
              selectedNode={selectedNode}
              runGraph={visibleRunGraph}
              active={isRunActive || startingRun}
              error={interactionError}
              onAgentSend={startAgent}
              onShellSend={startShell}
              onStop={stopRun}
              embedded
            />
          </div>
        </section>
      )}
    </main>
  );
}

function WorkflowTabs({
  workflows,
  selectedId,
  onSelect,
  onCreate,
  onDelete
}: {
  workflows: WorkflowRecord[];
  selectedId: string;
  onSelect: (workflow: WorkflowRecord) => void;
  onCreate: () => void;
  onDelete: (workflowId: string) => void;
}) {
  return (
    <nav className="workflowTabs" aria-label="Open workflows">
      <TabList
        className="workflowTabList"
        selectedValue={selectedId}
        onTabSelect={(_event, data) => {
          const workflow = workflows.find((item) => item.id === data.value);
          if (workflow) onSelect(workflow);
        }}
        aria-label="Open workflows"
        appearance="subtle"
        size="small"
      >
        {workflows.map((workflow) => (
          <Tab
            className="workflowTab"
            icon={<span className="workflowTabDot" aria-hidden="true" />}
            key={workflow.id}
            value={workflow.id}
            onKeyDown={(event) => {
              if (event.key !== "Delete") return;
              event.preventDefault();
              onDelete(workflow.id);
            }}
          >
            <span className="workflowTabContent">
              <span className="workflowTabLabel">{workflow.name}</span>
              <span
                className="workflowTabClose"
                title={`Close ${workflow.name}`}
                aria-hidden="true"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onDelete(workflow.id);
                }}
              >
                <Dismiss16Regular />
              </span>
            </span>
          </Tab>
        ))}
      </TabList>
      <Tooltip content="New workflow" relationship="label">
        <Button className="workflowTabAction" appearance="subtle" size="small" icon={<Add20Regular />} type="button" onClick={onCreate} aria-label="New workflow" />
      </Tooltip>
      <span className="workflowTabHint">Local workflow windows</span>
    </nav>
  );
}

function NodeInteractionPanel({
  selectedNode,
  runGraph,
  active,
  error,
  onAgentSend,
  onShellSend,
  onStop,
  embedded = false
}: {
  selectedNode?: UiWorkflowGraph["nodes"][number];
  runGraph: RunGraphSnapshot | null;
  active: boolean;
  error: string;
  onAgentSend: (prompt: string) => Promise<void>;
  onShellSend: (commandLine: string) => Promise<void>;
  onStop: () => Promise<void>;
  embedded?: boolean;
}) {
  const runNode = selectedNode ? runGraph?.nodes.find((node) => node.workflowNodeId === selectedNode.id) : undefined;

  return (
    <section className={`nodeInteraction ${embedded ? "embeddedInteraction" : ""}`} aria-label="Node interaction">
      {selectedNode?.type === "agent" ? (
        <AgentNodeChat
          node={selectedNode}
          runGraph={runGraph}
          runNodeStatus={runNode?.status}
          active={active}
          error={error}
          onSend={onAgentSend}
          onStop={onStop}
        />
      ) : selectedNode?.type === "shell" ? (
        <ShellNodeTerminal
          node={selectedNode}
          runGraph={runGraph}
          runNode={runNode}
          active={active}
          error={error}
          onSend={onShellSend}
          onStop={onStop}
        />
      ) : (
        <div className="interactionEmpty">
          <WindowConsole20Regular />
          <span>Select an Agent or Shell node to start the workflow.</span>
        </div>
      )}
    </section>
  );
}

function AgentNodeChat({
  node,
  runGraph,
  runNodeStatus,
  active,
  error,
  onSend,
  onStop
}: {
  node: UiWorkflowGraph["nodes"][number];
  runGraph: RunGraphSnapshot | null;
  runNodeStatus?: string;
  active: boolean;
  error: string;
  onSend: (prompt: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const chats = useMemo(() => runGraph ? [...buildAgentInputDialogue(runGraph, node.id), ...buildAgentDialogue(runGraph.events, node.id)] : [], [runGraph, node.id]);
  const [prompt, setPrompt] = useState("");
  const submit = () => {
    const next = prompt.trim();
    if (!next || active) return;
    setPrompt("");
    void onSend(next);
  };
  return (
    <div className="agentChat">
      <InteractionHeader icon={<Bot24Regular />} name={node.name} kind="Agent" status={runNodeStatus} workflowActive={active} onStop={onStop} />
      <div className="agentMessages">
        {chats.length > 0 ? (
          <div className="agentDialogueList">
            {chats.map((message) => (
              <AgentMessageCard key={message.id} message={message} agentName={node.name} />
            ))}
          </div>
        ) : (
          <div className="interactionEmpty"><Bot24Regular /><span>Send a message to start this workflow from {node.name}.</span></div>
        )}
      </div>
      {error && (
        <MessageBar className="interactionError" intent="error" layout="multiline">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <form
        className={`agentComposer ${active ? "disabled" : ""}`}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="agentComposerTop">
          <Textarea
            className="agentChatInput"
            aria-label={`Message ${node.name}`}
            aria-keyshortcuts="Enter"
            placeholder={active ? "Workflow is running…" : `Message ${node.name}…`}
            resize="none"
            disabled={active}
            value={prompt}
            onChange={(_event, data) => setPrompt(data.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <Tooltip content="Send message" relationship="label">
            <Button
              appearance="primary"
              className="agentComposerSend"
              aria-label="Send message"
              type="submit"
              disabled={active || !prompt.trim()}
              icon={runNodeStatus === "running" ? <Spinner size="tiny" /> : <ArrowUp20Regular />}
            />
          </Tooltip>
        </div>
        <footer className="agentComposerFooter">
          <span className="agentComposerHint">Enter to send · Shift+Enter for a new line</span>
        </footer>
      </form>
    </div>
  );
}

function AgentMessageCard({ message, agentName }: { message: AgentDialogueMessage; agentName: string }) {
  const roleName = message.role === "user" ? "You" : message.role === "system" ? "Runtime" : agentName;
  const icon = message.role === "user" ? <Person24Regular /> : message.role === "system" ? <Server24Regular /> : <Bot24Regular />;
  return (
    <Card className={`agentMessageCard ${message.role}`} appearance={message.role === "user" ? "filled-alternative" : "outline"}>
      <CardHeader
        image={<Avatar className="agentMessageAvatar" icon={icon} color={message.role === "system" ? "neutral" : "colorful"} shape="square" size={32} />}
        header={<strong>{roleName}</strong>}
      />
      <div className="agentMessageContent">
        {typeof message.content === "string"
          ? <p>{message.content}</p>
          : message.content.map((item, index) => (
              <AgentMessageContent key={item.type === "message" ? `message-${index}` : item.id ?? `${item.type}-${index}`} item={item} />
            ))}
      </div>
    </Card>
  );
}

function AgentMessageContent({ item }: { item: AgentDialogueContentItem }) {
  if (item.type === "message") {
    return (
      <>
        {item.content.map((part, index) => <p key={`${part.type}-${index}`}>{part.text}</p>)}
      </>
    );
  }
  return <RuntimeCallBlock kind={item.type === "mcp_call" ? "mcp" : "tool"} item={item as unknown as Record<string, unknown>} />;
}

function RuntimeCallBlock({ kind, item }: { kind: "tool" | "mcp"; item: Record<string, unknown> }) {
  const failed = item.status === "failed" || item.status === "declined" || item.status === "canceled";
  const input = item.runtimeInput ?? item.arguments;
  const output = item.runtimeOutput;
  const error = item.runtimeError;
  return (
    <div className={`runtimeCallBlock ${kind}`}>
      <div className="runtimeCallHead">
        <span className="runtimeCallKind">
          {kind === "mcp" ? <Server24Regular /> : <Wrench24Regular />}
          <strong>{kind === "mcp" ? "MCP call" : "Tool call"}</strong>
        </span>
        <Badge
          size="small"
          appearance="tint"
          color={failed ? "danger" : item.status === "inProgress" ? "informative" : "success"}
        >
          {String(item.status ?? "completed")}
        </Badge>
      </div>
      <div className="runtimeCallName mono">{String(item.name ?? "unknown")}</div>
      {input !== undefined && <RuntimeValue label="Input" value={input} />}
      {output !== undefined && <RuntimeValue label="Output" value={output} />}
      {error !== undefined && <RuntimeValue label="Error" value={error} tone="error" />}
    </div>
  );
}

function RuntimeValue({ label, value, tone }: { label: string; value: unknown; tone?: "error" }) {
  return (
    <Accordion collapsible>
      <AccordionItem className={`runtimeValue ${tone ?? ""}`} value={label}>
        <AccordionHeader size="small">{label}</AccordionHeader>
        <AccordionPanel><pre>{formatRuntimeValue(value)}</pre></AccordionPanel>
      </AccordionItem>
    </Accordion>
  );
}

function InteractionHeader({
  icon,
  name,
  kind,
  status,
  workflowActive,
  onStop
}: {
  icon: React.ReactNode;
  name: string;
  kind: "Agent" | "Shell";
  status?: string;
  workflowActive: boolean;
  onStop: () => Promise<void>;
}) {
  const displayStatus = status ?? (workflowActive ? "starting" : "ready");
  return (
    <header className="interactionHeader">
      <span className="interactionIdentity">{icon}<strong>{name}</strong></span>
      <Badge size="small" appearance="tint" color={kind === "Agent" ? "brand" : "informative"}>{kind}</Badge>
      <StatusBadge className="interactionStatus" status={displayStatus} />
      {workflowActive && (
        <Button className="interactionStop" appearance="secondary" size="small" icon={<Stop16Regular />} type="button" onClick={() => void onStop()}>
          Stop
        </Button>
      )}
    </header>
  );
}

function ShellNodeTerminal({
  node,
  runGraph,
  runNode,
  active,
  error,
  onSend,
  onStop
}: {
  node: UiWorkflowGraph["nodes"][number];
  runGraph: RunGraphSnapshot | null;
  runNode?: RunGraphSnapshot["nodes"][number];
  active: boolean;
  error: string;
  onSend: (commandLine: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const [command, setCommand] = useState("");
  const commandInputRef = useRef<HTMLInputElement>(null);
  const transcript = useMemo(() => collectShellTranscript(runGraph?.events ?? [], node.id), [runGraph, node.id]);
  const latestExecution = [...(runGraph?.executions ?? [])].reverse().find((execution) => execution.workflowNodeId === node.id);
  const inputPacket = runGraph?.packets.find((packet) => packet.id === latestExecution?.inputPacketId);
  const resolvedInput = asRecord(inputPacket?.valueJson);
  const commandLine = String(resolvedInput.commandLine ?? "");
  const configuredCwd = literalBindingValue(node, "/cwd");
  const cwd = typeof resolvedInput.cwd === "string" && resolvedInput.cwd.trim()
    ? resolvedInput.cwd.trim()
    : typeof configuredCwd === "string" && configuredCwd.trim()
      ? configuredCwd.trim()
      : "~";
  const prompt = `${cwd} %`;
  const submit = () => {
    const next = command.trim();
    if (!next || active) return;
    setCommand("");
    void onSend(next);
  };
  return (
    <div className="shellTerminal">
      <InteractionHeader icon={<WindowConsole20Regular />} name={node.name} kind="Shell" status={runNode?.status} workflowActive={active} onStop={onStop} />
      <div className="terminalViewport" role="log" aria-live="polite" onClick={() => commandInputRef.current?.focus()}>
        {commandLine && <div className="terminalCommand"><span>{prompt}</span> {commandLine}</div>}
        {transcript.length > 0 && (
          <div className="terminalOutput">
            {transcript.map((item) => <span key={item.id} className={item.stream === "stderr" ? "terminalErrorOutput" : ""}>{item.chunk}</span>)}
          </div>
        )}
        {!active && runNode?.status === "succeeded" && <div className="terminalExit">Process exited successfully.</div>}
        {!active && runNode?.status === "failed" && <div className="terminalExit failed">Process failed.</div>}
        {error && <div className="terminalExit failed">{error}</div>}
        <div className={`terminalInputLine ${active ? "disabled" : ""}`}>
          <span title={cwd}>{prompt}</span>
          <input
            ref={commandInputRef}
            type="text"
            aria-label={`Command for ${node.name}`}
            autoComplete="off"
            autoFocus
            spellCheck={false}
            value={command}
            disabled={active}
            onChange={(event) => setCommand(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submit();
              }
            }}
          />
        </div>
      </div>
    </div>
  );
}

function WorkflowCanvas({
  graph,
  selectedNodeId,
  selectedNodeIds,
  runGraph,
  agents,
  onSelectNode,
  onSelectEdge,
  onGraphChange,
  onDeleteNode
}: {
  graph: UiWorkflowGraph | null;
  selectedNodeId: string;
  selectedNodeIds: string[];
  runGraph: RunGraphSnapshot | null;
  agents: AgentDetection[];
  onSelectNode: (id: string, ids?: string[]) => void;
  onSelectEdge: (id: string) => void;
  onGraphChange: (graph: UiWorkflowGraph) => void;
  onDeleteNode: (nodeId: string) => void;
}) {
  const runNodes = useMemo(() => new Map(runGraph?.nodes.map((node) => [node.workflowNodeId, node]) ?? []), [runGraph]);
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
            nodeType: node.type,
            status: statusForNode(node.type, terminalPendingStatus(runGraph, runNodes.get(node.id)?.status)),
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
          <Controls position="bottom-left" />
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

function WorkflowInspector({
  workflow,
  graph,
  validation,
  dslText,
  onMeta,
  onValidate,
  onPublish,
  onExportDsl,
  onImportDsl
}: {
  workflow: WorkflowRecord | undefined;
  graph: UiWorkflowGraph | null;
  validation: WorkflowValidationResult | null;
  dslText: string;
  onMeta: (patch: { name?: string; description?: string }) => void;
  onValidate: () => void;
  onPublish: () => void;
  onExportDsl: () => void;
  onImportDsl: () => void;
}) {
  const [advanced, setAdvanced] = useState(() => window.localStorage.getItem(workflowInspectorModeStorageKey) === "true");
  useEffect(() => window.localStorage.setItem(workflowInspectorModeStorageKey, String(advanced)), [advanced]);

  return (
    <div className="inspectorBody v03Inspector">
      <InspectorTabs
        advanced={advanced}
        onAdvancedChange={setAdvanced}
        ariaLabel="Workflow inspector view"
        secondaryLabel="DSL"
      />

      {!advanced ? (
        <>
          <InspectorSection title="General">
            <Field label="Workflow name">
              <Input value={graph?.name ?? ""} onChange={(event) => onMeta({ name: event.target.value })} />
            </Field>
            <Field label="Description">
              <Input value={workflow?.description ?? ""} onChange={(event) => onMeta({ description: event.target.value })} />
            </Field>
          </InspectorSection>

          <InspectorSection title="Review and publish" description="Check this workflow before making it available to run.">
            <div className="workflowMetricList">
              <Card className="workflowMetric" appearance="filled-alternative" size="small">
                <Text size={200}>Nodes</Text>
                <Badge appearance="tint" color="informative" size="small">{graph?.nodes.length ?? 0}</Badge>
              </Card>
              <Card className="workflowMetric" appearance="filled-alternative" size="small">
                <Text size={200}>Edges</Text>
                <Badge appearance="tint" color="informative" size="small">{graph?.edges.length ?? 0}</Badge>
              </Card>
              <Card className="workflowMetric" appearance="filled-alternative" size="small">
                <Text size={200}>DSL version</Text>
                <Badge appearance="tint" color="subtle" size="small">{workflow?.dslVersion ?? 1}</Badge>
              </Card>
              <Card className="workflowMetric" appearance="filled-alternative" size="small">
                <Text size={200}>Status</Text>
                <StatusBadge status={validation ? (validation.ok ? "pass" : "review") : "draft"} />
              </Card>
            </div>
            {validation?.errors[0] && <MessageBar intent="error" layout="multiline"><MessageBarBody>{validation.errors[0]}</MessageBarBody></MessageBar>}
            <div className="buttonGrid">
              <Button onClick={onValidate}>Validate</Button>
              <Button appearance="primary" onClick={onPublish}>Publish</Button>
            </div>
          </InspectorSection>
        </>
      ) : (
        <InspectorSection title="Workflow DSL" description="Repository representation and canvas metadata for this workflow.">
          <Badge appearance="tint" color="informative">Repository source</Badge>
          <div className="buttonGrid">
            <Button onClick={onExportDsl}>Export DSL</Button>
            <Button onClick={onImportDsl}>Import DSL</Button>
          </div>
          <Textarea className="jsonBox" value={dslText} readOnly resize="vertical" placeholder="Export or import a repository DSL to preview its workflow metadata, version, and canvas layout." />
        </InspectorSection>
      )}
    </div>
  );
}

function createNodeIo(type: WorkflowNodeType): UiWorkflowGraph["nodes"][number]["io"] {
  const objectSchema = { type: "object", additionalProperties: true };
  if (type === "agent") return {
    inputSchema: {
      type: "object",
      properties: {
        systemPrompt: { type: "string" },
        prompt: { type: "string", minLength: 1 },
        cwd: { type: "string", minLength: 1 },
        skills: { type: "array", items: { type: "string", minLength: 1 } },
        mcp: { type: "object", additionalProperties: true }
      },
      required: ["prompt", "cwd"],
      additionalProperties: false
    },
    bindings: [
      { target: "/systemPrompt", value: { kind: "literal", value: "" } },
      { target: "/skills", value: { kind: "literal", value: [] } },
      { target: "/mcp", value: { kind: "literal", value: {} } }
    ],
    outputSchema: {}
  };
  if (type === "shell") return {
    inputSchema: { type: "object", properties: { command: { type: "string" }, commandLine: { type: "string", minLength: 1 }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" }, stdin: { type: "string" }, env: { type: "object" } }, required: ["command"], additionalProperties: true },
    bindings: [{ target: "/command", value: { kind: "literal", value: "node" } }, { target: "/args", value: { kind: "literal", value: ["--version"] } }],
    outputSchema: { type: "object", properties: { exitCode: { type: ["integer", "null"] }, processStatus: { enum: ["completed", "failed", "canceled", "timed_out"] }, stdout: { type: "string" }, stderr: { type: "string" } }, required: ["exitCode", "processStatus", "stdout", "stderr"], additionalProperties: false }
  };
  if (type === "if" || type === "loop") return { inputSchema: objectSchema, bindings: [], outputSchema: {} };
  return { inputSchema: objectSchema, bindings: [], outputSchema: objectSchema };
}

function buildInitialRunPayload(node: UiWorkflowGraph["nodes"][number]) {
  const result: Record<string, JsonValue> = {};
  for (const [name, definition] of Object.entries(asRecord(node.io.inputSchema.properties))) {
    const field = asRecord(definition);
    if (isJsonValue(field.default)) result[name] = structuredClone(field.default);
    else if (field.type === "boolean") result[name] = false;
  }
  for (const binding of node.io.bindings) {
    const match = binding.target.match(/^\/([^/]+)$/);
    if (!match || binding.value.kind !== "literal") continue;
    result[match[1].replace(/~1/g, "/").replace(/~0/g, "~")] = structuredClone(binding.value.value);
  }
  return result;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return true;
  if (Array.isArray(value)) return value.every(isJsonValue);
  return Boolean(value && typeof value === "object" && Object.values(value).every(isJsonValue));
}

function humanizeFieldName(value: string) {
  const words = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function outletsForNode(node: UiWorkflowGraph["nodes"][number], edges: UiWorkflowGraph["edges"]) {
  if (node.type === "if") return ["true", "false"];
  if (node.type === "loop") return ["body", "done"];
  if (node.type === "approval") return ["approved", "rejected"];
  if (["agent", "shell"].includes(node.type)) return ["success", "failure"];
  if (node.type === "parallel") {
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

function statusForNode(type: WorkflowNodeType, runStatus?: string) {
  if (runStatus) return runStatus;
  if (type === "if" || type === "approval") return "review";
  if (type === "shell") return "awaiting";
  return "ready";
}

function terminalPendingStatus(runGraph: RunGraphSnapshot | null, status?: string) {
  if (status === "pending" && runGraph && ["succeeded", "failed", "canceled"].includes(runGraph.run.status)) return "skipped";
  return status;
}

function StatusBadge({ status, className }: { status: string; className?: string }) {
  const normalized = status.toLowerCase();
  let color: BadgeProps["color"] = "subtle";
  if (["succeeded", "pass", "validated", "valid", "ready"].includes(normalized)) color = "success";
  else if (["running", "starting", "inprogress"].includes(normalized)) color = "informative";
  else if (["failed", "canceled", "gated", "needs review"].includes(normalized)) color = "danger";
  else if (["review", "waiting", "awaiting", "draft"].includes(normalized)) color = "warning";
  return <Badge className={className} size="small" appearance="tint" color={color}>{status}</Badge>;
}

function isRunnableNode(node: UiWorkflowGraph["nodes"][number] | undefined): node is UiWorkflowGraph["nodes"][number] {
  return node?.type === "agent" || node?.type === "shell";
}

function isActiveRun(run: RunRecord | undefined) {
  return run?.status === "created" || run?.status === "preparing" || run?.status === "running" || run?.status === "waiting";
}

function literalBindingValue(node: UiWorkflowGraph["nodes"][number], target: string) {
  const value = node.io.bindings.find((binding) => binding.target === target)?.value;
  return value?.kind === "literal" ? value.value : undefined;
}

createRoot(document.getElementById("root")!).render(
  <FluentProvider className="fluentAppRoot" theme={webLightTheme}>
    <App />
  </FluentProvider>
);

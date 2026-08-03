import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Avatar,
  Badge,
  Button,
  Card,
  Field,
  FluentProvider,
  Input,
  MessageBar,
  MessageBarBody,
  NavCategory,
  NavCategoryItem,
  NavDrawer,
  NavDrawerBody,
  NavDrawerFooter,
  NavDrawerHeader,
  NavSectionHeader,
  NavSubItem,
  NavSubItemGroup,
  Select,
  SplitNavItem,
  Spinner,
  Switch,
  Text,
  Textarea,
  Toast,
  ToastBody,
  Toaster,
  ToastTitle,
  Tooltip,
  useId,
  useToastController,
  webLightTheme,
  type BadgeProps
} from "@fluentui/react-components";
import {
  Add20Regular,
  ArrowUp20Regular,
  BranchFork20Regular,
  CheckmarkCircle20Filled,
  Delete16Regular,
  DocumentFlowchart20Regular,
  Dismiss16Regular,
  ErrorCircle20Filled,
  FlashFlow20Regular,
  Folder20Regular,
  FolderAdd20Regular,
  Save20Regular,
  Stop16Regular,
  WindowConsole20Regular
} from "@fluentui/react-icons";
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
import type { JsonValue } from "@any-harness/core";
import type { BuiltinNodeKind, NodeKind } from "@any-harness/node-schema";
import type { ExecutionRun, ExecutionSnapshot } from "@any-harness/execution-engine";
import { editableGraphFromDocument, type EditableWorkflowGraph, type WorkflowRecord, type WorkflowValidationResult } from "@any-harness/workflow";
import type { AgentProfile } from "@any-harness/sdk/api";
import type { ProjectRecord } from "../shared/project";
import {
  buildAgentDialogue,
  buildAgentInputDialogue,
  collectShellTranscript
} from "./node-interaction-model";
import { AgentChatTimeline } from "./agent-chat-timeline";
import { agentDialogueToTimeline } from "./agent-timeline";
import { NodeInspectorV03 } from "./node-inspector-v03";
import { InspectorDrawer, InspectorSection } from "./inspector-components";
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

const workflowViewStorageKey = "any-harness.workflow-view";
type WorkflowViewMode = "canvas" | "cards";
const cardAgentPanelMinHeight = 180;
const cardAgentPanelFallbackHeight = 520;
const cardWorkspaceMinHeight = 260;

type NodeTemplate = { kind: BuiltinNodeKind; name: string; description: string; config: Record<string, unknown>; disabled?: boolean };

const nodeTemplates: NodeTemplate[] = [
  {
    kind: "any-harness:agent",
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
    kind: "any-harness:shell",
    name: "Shell node",
    description: "Run a scoped command",
    config: {
      output: { maxOutputBytes: 256000, stripAnsi: true },
      successPolicy: { exitCodes: [0], failOnStderr: false },
      permissions: { requiresApproval: false, destructiveCommands: "ask" }
    }
  },
  { kind: "any-harness:parallel", name: "Parallel node", description: "Fan out and merge", config: { branches: ["branch-1", "branch-2"], maxConcurrency: 2, failPolicy: "waitAll", joinId: "" }, disabled: true },
  { kind: "any-harness:join", name: "Join node", description: "Wait for branches", config: { waitFor: "all", gatewayId: "" }, disabled: true },
  { kind: "any-harness:if", name: "If node", description: "Route by condition", config: { condition: { mode: "expression", expression: { language: "javascript", source: "" } } } },
  { kind: "any-harness:loop", name: "Loop node", description: "Repeat a bounded region", config: { condition: { mode: "expression", expression: { language: "javascript", source: "" } }, maxIterations: 3 } },
  { kind: "any-harness:approval", name: "Approval node", description: "Pause for decision", config: { message: "Approve this step?", options: ["approved", "rejected"] }, disabled: true }
];

function App() {
  const saveToasterId = useId("save-toaster");
  const { dispatchToast } = useToastController(saveToasterId);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [graph, setGraph] = useState<EditableWorkflowGraph | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState("");
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState("");
  const [validation, setValidation] = useState<WorkflowValidationResult | null>(null);
  const [runs, setRuns] = useState<ExecutionRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [runGraph, setRunGraph] = useState<ExecutionSnapshot | null>(null);
  const [agents, setAgents] = useState<AgentDetection[]>([]);
  const [interactionError, setInteractionError] = useState("");
  const [startingRun, setStartingRun] = useState(false);
  const [stoppingRunId, setStoppingRunId] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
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
  const cardPanelInitializedRef = useRef(false);
  const startingRunRef = useRef(false);
  const inspectorBaselineRef = useRef<{
    selectionKey: string;
    node?: EditableWorkflowGraph["nodes"][number];
    edge?: EditableWorkflowGraph["edges"][number];
    workflow?: { name: string; description: string };
  }>();

  const selectedWorkflow = workflows.find((item) => item.id === selectedWorkflowId);
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = graph?.edges.find((edge) => edge.id === selectedEdgeId);
  const selectedRun = runs.find((run) => run.id === selectedRunId && run.workflowId === selectedWorkflowId);
  const visibleRunGraph = runGraph?.run.workflowId === selectedWorkflowId ? runGraph : null;
  const isRunActive = isActiveRun(selectedRun);
  const isRunStopping = selectedRun?.status === "canceling" || Boolean(stoppingRunId && stoppingRunId === selectedRunId);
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
    if (!cardEditorRef.current) return;
    const syncPanelLimit = (useDefault: boolean) => {
      const nextLimit = availableCardAgentPanelMaxHeight();
      setCardAgentPanelLimit(nextLimit);
      setCardAgentPanelHeight((height) => useDefault
        ? nextLimit
        : Math.max(cardAgentPanelMinHeight, Math.min(height, nextLimit)));
    };
    syncPanelLimit(!cardPanelInitializedRef.current);
    cardPanelInitializedRef.current = true;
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
    const offEvent = window.anyHarness.onExecutionEvent(() => {
      void refreshRunState(selectedRunId);
    });
    const offUpdated = window.anyHarness.onExecutionUpdated((runId) => {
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
      setSaveState("saving");
      void window.anyHarness.updateWorkflowDraft(selectedWorkflowId, selectedWorkflow?.revision ?? 0, graph)
        .then((updated: WorkflowRecord) => {
          setWorkflows((rows) => rows.map((item) => (item.id === updated.id ? updated : item)));
          setSaveState("saved");
        })
        .catch((error: unknown) => {
          setSaveState("error");
          setInteractionError(error instanceof Error ? error.message : String(error));
        });
    }, 500);
    return () => window.clearTimeout(timeout);
  }, [graph, selectedWorkflowId]);

  async function bootstrap() {
    const [projectRows, runRows, agentRows] = await Promise.all([
      window.anyHarness.listProjects() as Promise<ProjectRecord[]>,
      window.anyHarness.listRuns() as Promise<ExecutionRun[]>,
      (window.anyHarness.detectAgents() as Promise<AgentDetection[]>).catch(() => [])
    ]);
    const workflowRows = (await window.anyHarness.listWorkflows()) as WorkflowRecord[];
    setProjects(projectRows);
    setWorkflows(workflowRows);
    setRuns(runRows);
    setAgents(agentRows);
    const firstProject = projectRows[0];
    setSelectedProjectId(firstProject?.id ?? "");
    const workflow = workflowRows.find((item) => firstProject?.workflowIds.includes(item.id)) ?? workflowRows[0];
    if (workflow) await selectWorkflow(workflow);
    if (runRows[0]) await refreshRunState(runRows[0].id);
  }

  async function loadWorkflows(nextSelectedId?: string, nextProjectId?: string) {
    const projectRows = (await window.anyHarness.listProjects()) as ProjectRecord[];
    const rows = (await window.anyHarness.listWorkflows()) as WorkflowRecord[];
    setProjects(projectRows);
    setWorkflows(rows);
    const next = rows.find((item) => item.id === nextSelectedId) ?? rows.find((item) => item.id === selectedWorkflowId) ?? rows[0];
    const project = projectRows.find((item) => item.id === nextProjectId)
      ?? projectRows.find((item) => item.workflowIds.includes(next?.id ?? ""))
      ?? projectRows[0];
    setSelectedProjectId(project?.id ?? "");
    if (next && project?.workflowIds.includes(next.id)) await selectWorkflow(next);
    else if (project?.workflowIds[0]) {
      const projectWorkflow = rows.find((item) => item.id === project.workflowIds[0]);
      if (projectWorkflow) await selectWorkflow(projectWorkflow);
    }
    else {
      setSelectedWorkflowId("");
      setGraph(null);
      setSelectedNodeId("");
      setSelectedNodeIds([]);
    }
  }

  async function selectWorkflow(workflow: WorkflowRecord) {
    const fresh = (await window.anyHarness.getWorkflow(workflow.id)) as WorkflowRecord;
    const project = projects.find((item) => item.workflowIds.includes(fresh.id));
    if (project) setSelectedProjectId(project.id);
    setSelectedWorkflowId(fresh.id);
    setGraph(editableGraphFromDocument(fresh.document));
    setSelectedNodeId("");
    setSelectedNodeIds([]);
    setSelectedEdgeId("");
    setValidation(null);
  }

  async function loadRuns() {
    const rows = (await window.anyHarness.listRuns()) as ExecutionRun[];
    setRuns(rows);
    if (selectedRunId && !rows.some((run) => run.id === selectedRunId)) {
      setSelectedRunId("");
      setRunGraph((current) => current?.run.id === selectedRunId ? null : current);
    }
    return rows;
  }

  async function refreshRunState(runId: string) {
    if (!runId) return;
    try {
      const snapshot = (await window.anyHarness.getRunGraph(runId)) as ExecutionSnapshot;
      setRunGraph(snapshot);
      setSelectedRunId(runId);
    } catch (error) {
      const rows = (await window.anyHarness.listRuns()) as ExecutionRun[];
      setRuns(rows);
      if (!rows.some((run) => run.id === runId)) {
        setSelectedRunId((current) => current === runId ? "" : current);
        setRunGraph((current) => current?.run.id === runId ? null : current);
        return;
      }
      setInteractionError(error instanceof Error ? error.message : String(error));
    }
  }

  async function createWorkflowInProject(projectId: string) {
    const created = (await window.anyHarness.createWorkflow(projectId, { description: "Draft workflow" })) as WorkflowRecord;
    await loadWorkflows(created.id, projectId);
  }

  async function addProject() {
    const projectPath = await window.anyHarness.selectProjectDirectory() as string | undefined;
    if (!projectPath) return;
    const project = await window.anyHarness.addProject(projectPath) as ProjectRecord;
    if (project.workflowIds[0]) await loadWorkflows(project.workflowIds[0], project.id);
    else await createWorkflowInProject(project.id);
  }

  async function selectProject(project: ProjectRecord) {
    setSelectedProjectId(project.id);
    const workflow = workflows.find((item) => project.workflowIds.includes(item.id));
    if (workflow) await selectWorkflow(workflow);
    else {
      setSelectedWorkflowId("");
      setGraph(null);
      setSelectedNodeId("");
      setSelectedNodeIds([]);
      setSelectedEdgeId("");
    }
  }

  async function deleteWorkflowById(workflowId: string) {
    const projectId = projects.find((project) => project.workflowIds.includes(workflowId))?.id;
    await window.anyHarness.deleteWorkflow(workflowId);
    await loadWorkflows(workflowId === selectedWorkflowId ? undefined : selectedWorkflowId, projectId);
  }

  async function saveDraft() {
    if (!graph) return;
    setSaveState("saving");
    try {
      const updated = (await window.anyHarness.updateWorkflowDraft(graph.id, selectedWorkflow?.revision ?? 0, graph)) as WorkflowRecord;
      setWorkflows((rows) => rows.map((item) => (item.id === updated.id ? updated : item)));
      setSaveState("saved");
    } catch (error) {
      setSaveState("error");
      throw error;
    }
  }

  async function saveDraftWithToast() {
    try {
      await saveDraft();
      dispatchToast(
        <Toast className="saveToast">
          <ToastTitle media={<CheckmarkCircle20Filled />}>Saved to project</ToastTitle>
        </Toast>,
        { intent: "success", timeout: 2500 }
      );
    } catch (error) {
      dispatchToast(
        <Toast className="saveToast">
          <ToastTitle media={<ErrorCircle20Filled />}>Save failed</ToastTitle>
          <ToastBody>{error instanceof Error ? error.message : String(error)}</ToastBody>
        </Toast>,
        { intent: "error", timeout: 5000 }
      );
    }
  }

  async function validateDraft() {
    if (!graph) return;
    const result = (await window.anyHarness.validateWorkflow(graph)) as WorkflowValidationResult;
    setValidation(result);
  }

  async function startFromNode(node: EditableWorkflowGraph["nodes"][number], payload: Record<string, JsonValue>) {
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
      })) as ExecutionRun;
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
    if (!selectedNode || selectedNode.kind !== "any-harness:agent") return;
    await startFromNode(selectedNode, { ...buildInitialRunPayload(selectedNode), prompt });
  }

  async function startShell(commandLine: string) {
    if (!selectedNode || selectedNode.kind !== "any-harness:shell") return;
    const payload = buildInitialRunPayload(selectedNode);
    const submittedCommand = commandLine.trim();
    if (submittedCommand) payload.commandLine = submittedCommand;
    else delete payload.commandLine;
    await startFromNode(selectedNode, payload);
  }

  async function stopRun() {
    if (!selectedRunId) return;
    const runId = selectedRunId;
    try {
      setStoppingRunId(runId);
      setInteractionError("");
      await window.anyHarness.cancelRun({ runId, reason: "Stopped from node interaction" });
      const rows = await loadRuns();
      if (rows.some((run) => run.id === runId)) await refreshRunState(runId);
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : String(error));
    } finally {
      setStoppingRunId((current) => current === runId ? "" : current);
    }
  }

  function availableCardAgentPanelMaxHeight() {
    const layoutHeight = cardEditorRef.current?.getBoundingClientRect().height ?? 0;
    const availableHeight = layoutHeight - cardWorkspaceMinHeight;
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

  function updateWorkflowMeta(patch: { name?: string; description?: string }) {
    if (!graph || !selectedWorkflow) return;
    setSaveState("saving");
    void window.anyHarness.renameWorkflow(selectedWorkflow.id, selectedWorkflow.revision, patch)
      .then((updated: WorkflowRecord) => {
        setWorkflows((rows) => rows.map((item) => (item.id === updated.id ? updated : item)));
        if (patch.name !== undefined) {
          setGraph((current) => current ? { ...current, name: updated.document.definition.name } : current);
        }
        setSaveState("saved");
      })
      .catch((error: unknown) => {
        setSaveState("error");
        setInteractionError(error instanceof Error ? error.message : String(error));
      });
  }

  function addWorkflowNode(template: NodeTemplate, connection?: { sourceId: string; outlet: string }) {
    if (!graph || template.disabled) return;
    const id = `${template.kind.split(":").at(-1)}_${Date.now().toString(36)}`;
    const source = connection ? graph.nodes.find((node) => node.id === connection.sourceId) : undefined;
    const outgoingCount = source ? graph.edges.filter((edge) => edge.from === source.id).length : 0;
    const column = graph.nodes.length % 3;
    const row = Math.floor(graph.nodes.length / 3);
    const node = {
      id,
      kind: template.kind,
      kindVersion: 1,
      name: template.name,
      config: structuredClone(template.config),
      io: createNodeIo(template.kind),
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

  function updateSelectedNode(patch: Partial<EditableWorkflowGraph["nodes"][number]>) {
    if (!selectedNode) return;
    const nodeId = selectedNode.id;
    setGraph((current) => current
      ? { ...current, nodes: current.nodes.map((node) => (node.id === nodeId ? { ...node, ...patch } : node)) }
      : current);
  }

  function updateSelectedNodeConfig(patch: Record<string, unknown>) {
    if (!selectedNode) return;
    const nodeId = selectedNode.id;
    const nodeType = selectedNode.kind;
    setGraph((current) => {
      if (!current) return current;
      const currentNode = current.nodes.find((node) => node.id === nodeId);
      if (!currentNode) return current;
      const previousBranches = Array.isArray(currentNode.config.branches) ? currentNode.config.branches.map(String) : [];
      const nextBranches = Array.isArray(patch.branches) ? patch.branches.map(String) : undefined;
      let nodes = current.nodes.map((node) => node.id === nodeId ? { ...node, config: { ...node.config, ...patch } } : node);
      if (nodeType === "any-harness:parallel" && typeof patch.joinId === "string" && patch.joinId) {
        nodes = nodes.map((node) => node.id === patch.joinId ? { ...node, config: { ...node.config, gatewayId: nodeId } } : node);
      }
      if (nodeType === "any-harness:join" && typeof patch.gatewayId === "string" && patch.gatewayId) {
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
          description: selectedWorkflow.document.definition.description ?? ""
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

  const inspectorTypeLabel = selectedNode
    ? `${workflowNodeTypeLabel(selectedNode.kind)} node`
    : selectedEdge
      ? "Connection"
      : "Workflow";
  const inspectorTitle = selectedNode
    ? selectedNode.name
    : selectedEdge
      ? `${graph?.nodes.find((node) => node.id === selectedEdge.from)?.name ?? "Source"} → ${graph?.nodes.find((node) => node.id === selectedEdge.to)?.name ?? "Target"}`
      : selectedWorkflow?.document.definition.name ?? "Workflow";
  const inspectorObjectId = selectedNode?.id ?? selectedEdge?.id ?? selectedWorkflow?.id;
  const inspectorAvatar = selectedNode
    ? <Avatar size={36} {...workflowNodeAvatarProps(selectedNode.kind)} />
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
          onMeta={updateWorkflowMeta}
          onValidate={validateDraft}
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
      onReset={resetInspectorValues}
      onApply={() => void applyInspectorValues()}
    >
      {inspectorBody}
    </InspectorDrawer>
  );

  const interactionResizeHandle = (
    <div
      className="cardAgentResizeHandle"
      role="separator"
      tabIndex={0}
      aria-label="Resize workflow and interaction areas"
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
  );

  return (
    <main className="app">
      <header className="topbar">
        <div className="brand">
          <div className="mark">A</div>
          <strong>any harness</strong>
        </div>
        <Switch
          className="workflowViewSwitch"
          checked={viewMode === "cards"}
          label={viewMode === "cards" ? "Cards" : "Canvas"}
          onChange={(_event, data) => setViewMode(data.checked ? "cards" : "canvas")}
        />
        <Button
          appearance="subtle"
          size="small"
          icon={<Save20Regular />}
          disabled={!graph || saveState === "saving"}
          onClick={() => void saveDraftWithToast()}
        >
          {saveState === "saving" ? "Saving…" : "Save"}
        </Button>
      </header>

      <Toaster toasterId={saveToasterId} position="top" />

      <div className="workspaceShell">
        <ProjectNavigation
          projects={projects}
          workflows={workflows}
          selectedProjectId={selectedProjectId}
          selectedWorkflowId={selectedWorkflowId}
          onAddProject={() => void addProject()}
          onSelectProject={(project) => void selectProject(project)}
          onSelectWorkflow={(workflow) => void selectWorkflow(workflow)}
          onCreateWorkflow={(projectId) => void createWorkflowInProject(projectId)}
          onDeleteWorkflow={(workflowId) => void deleteWorkflowById(workflowId)}
        />

        <section className="workspaceMain">
        {viewMode === "canvas" ? (
          <section
            ref={cardEditorRef}
            className="layout"
            style={{ "--card-agent-height": `${cardAgentPanelHeight}px` } as React.CSSProperties}
          >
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

            <div className="nodeDock">
              {nodeTemplates.map((template) => (
                <Button key={template.kind} className="dockButton" disabled={template.disabled} title={template.disabled ? `${workflowNodeTypeLabel(template.kind)} node is unavailable` : `Add ${workflowNodeTypeLabel(template.kind)} node`} onClick={() => addWorkflowNode(template)}>
                  <Avatar
                    className="dockNodeAvatar"
                    size={28}
                    {...workflowNodeAvatarProps(template.kind)}
                    aria-label={`${workflowNodeTypeLabel(template.kind)} node`}
                  />
                  <strong>{workflowNodeTypeLabel(template.kind)}</strong>
                </Button>
              ))}
            </div>
          </section>

          {inspectorContent}

          <div className={`canvasInteractionPanel ${resizingCardAgentPanel ? "resizing" : ""}`}>
            {interactionResizeHandle}
            <NodeInteractionPanel
              selectedNode={selectedNode}
              runGraph={visibleRunGraph}
              active={isRunActive || startingRun}
              stopping={isRunStopping}
              error={interactionError}
              onAgentSend={startAgent}
              onShellSend={startShell}
              onStop={stopRun}
            />
          </div>
        </section>
        ) : (
        <section
          ref={cardEditorRef}
          className="cardEditorLayout"
          style={{ "--card-agent-height": `${cardAgentPanelHeight}px` } as React.CSSProperties}
        >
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
                const template = nodeTemplates.find((item) => item.kind === type);
                if (template) addWorkflowNode(template, { sourceId, outlet });
              }}
            />
          </section>
          {inspectorContent}
          <div className={`cardAgentPanel ${resizingCardAgentPanel ? "resizing" : ""}`}>
            {interactionResizeHandle}
            <NodeInteractionPanel
              selectedNode={selectedNode}
              runGraph={visibleRunGraph}
              active={isRunActive || startingRun}
              stopping={isRunStopping}
              error={interactionError}
              onAgentSend={startAgent}
              onShellSend={startShell}
              onStop={stopRun}
            />
          </div>
        </section>
        )}
        </section>
      </div>
    </main>
  );
}

function ProjectNavigation({
  projects,
  workflows,
  selectedProjectId,
  selectedWorkflowId,
  onAddProject,
  onSelectProject,
  onSelectWorkflow,
  onCreateWorkflow,
  onDeleteWorkflow
}: {
  projects: ProjectRecord[];
  workflows: WorkflowRecord[];
  selectedProjectId: string;
  selectedWorkflowId: string;
  onAddProject: () => void;
  onSelectProject: (project: ProjectRecord) => void;
  onSelectWorkflow: (workflow: WorkflowRecord) => void;
  onCreateWorkflow: (projectId: string) => void;
  onDeleteWorkflow: (workflowId: string) => void;
}) {
  const [openProjects, setOpenProjects] = useState<string[]>(() => projects.map((project) => project.id));
  useEffect(() => {
    setOpenProjects((current) => [...new Set([...current, ...projects.map((project) => project.id)])]);
  }, [projects]);

  return (
    <NavDrawer
      className="projectNav"
      open
      type="inline"
      density="small"
      selectedValue={selectedWorkflowId}
      selectedCategoryValue={selectedProjectId}
      openCategories={openProjects}
      onNavCategoryItemToggle={(_event, data) => {
        const projectId = String(data.categoryValue ?? "");
        setOpenProjects((current) => current.includes(projectId)
          ? current.filter((item) => item !== projectId)
          : [...current, projectId]);
      }}
      onNavItemSelect={(_event, data) => {
        const value = String(data.value);
        if (value.startsWith("new:")) {
          onCreateWorkflow(value.slice(4));
          return;
        }}
      }
    >
      <NavDrawerHeader className="projectNavHeader">
        <div>
          <Text weight="semibold" size={400}>Projects</Text>
          <Text size={200}>Workflows saved with your code</Text>
        </div>
        <Tooltip content="Add project folder" relationship="label">
          <Button appearance="subtle" size="small" icon={<FolderAdd20Regular />} onClick={onAddProject} aria-label="Add project folder" />
        </Tooltip>
      </NavDrawerHeader>
      <NavDrawerBody className="projectNavBody">
        <NavSectionHeader>Workspace</NavSectionHeader>
        {projects.map((project) => (
          <NavCategory key={project.id} value={project.id}>
            <NavCategoryItem
              icon={<Folder20Regular />}
              title={project.path}
              onClick={() => onSelectProject(project)}
            >
              {project.name}
            </NavCategoryItem>
            <NavSubItemGroup>
              {project.workflowIds.map((workflowId) => {
                const workflow = workflows.find((item) => item.id === workflowId);
                if (!workflow) return null;
                return (
                  <SplitNavItem
                    key={workflow.id}
                    navItem={{
                      value: workflow.id,
                      onClick: () => onSelectWorkflow(workflow),
                      children: workflow.document.definition.name
                    }}
                    actionButton={{
                      icon: <Dismiss16Regular />,
                      "aria-label": `Delete ${workflow.document.definition.name}`,
                      onClick: () => onDeleteWorkflow(workflow.id)
                    }}
                    actionButtonTooltip={{ content: "Delete workflow", relationship: "label" }}
                  />
                );
              })}
              <NavSubItem value={`new:${project.id}`}>
                + New workflow
              </NavSubItem>
            </NavSubItemGroup>
          </NavCategory>
        ))}
        {!projects.length && (
          <div className="projectNavEmpty">
            <DocumentFlowchart20Regular />
            <Text>No projects yet</Text>
            <Button appearance="primary" icon={<FolderAdd20Regular />} onClick={onAddProject}>Add project</Button>
          </div>
        )}
        {projects.flatMap((project) => project.issues).slice(0, 3).map((issue) => (
          <MessageBar key={issue} intent="warning" layout="multiline">
            <MessageBarBody>{issue}</MessageBarBody>
          </MessageBar>
        ))}
      </NavDrawerBody>
      <NavDrawerFooter className="projectNavFooter">
        <DocumentFlowchart20Regular />
        <Text size={200} truncate>
          {workflows.length} workflow{workflows.length === 1 ? "" : "s"}
        </Text>
      </NavDrawerFooter>
    </NavDrawer>
  );
}

function NodeInteractionPanel({
  selectedNode,
  runGraph,
  active,
  stopping,
  error,
  onAgentSend,
  onShellSend,
  onStop
}: {
  selectedNode?: EditableWorkflowGraph["nodes"][number];
  runGraph: ExecutionSnapshot | null;
  active: boolean;
  stopping: boolean;
  error: string;
  onAgentSend: (prompt: string) => Promise<void>;
  onShellSend: (commandLine: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const runNode = selectedNode ? runGraph?.nodeSummaries.find((node) => node.workflowNodeId === selectedNode.id) : undefined;

  return (
    <section className="nodeInteraction" aria-label="Node interaction">
      {selectedNode?.kind === "any-harness:agent" ? (
        <AgentNodeChat
          node={selectedNode}
          runGraph={runGraph}
          active={active}
          stopping={stopping}
          error={error}
          onSend={onAgentSend}
          onStop={onStop}
        />
      ) : selectedNode?.kind === "any-harness:shell" ? (
        <ShellNodeTerminal
          node={selectedNode}
          runGraph={runGraph}
          runNode={runNode}
          active={active}
          stopping={stopping}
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
  active,
  stopping,
  error,
  onSend,
  onStop
}: {
  node: EditableWorkflowGraph["nodes"][number];
  runGraph: ExecutionSnapshot | null;
  active: boolean;
  stopping: boolean;
  error: string;
  onSend: (prompt: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const chats = useMemo(() => runGraph ? [...buildAgentInputDialogue(runGraph, node.id), ...buildAgentDialogue(runGraph.events, node.id)] : [], [runGraph, node.id]);
  const timelineItems = useMemo(() => agentDialogueToTimeline(chats), [chats]);
  const [prompt, setPrompt] = useState("");
  const submit = () => {
    const next = prompt.trim();
    if (!next || active) return;
    setPrompt("");
    void onSend(next);
  };
  return (
    <div className="agentChat">
      <div className="agentMessages">
        <AgentChatTimeline
          items={timelineItems}
          agentName={node.name}
        />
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
            placeholder={stopping ? "Stopping workflow…" : active ? "Workflow is running…" : `Message ${node.name}…`}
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
          <Tooltip content={stopping ? "Stopping workflow" : active ? "Stop workflow" : "Send message"} relationship="label">
            <Button
              appearance={active ? "secondary" : "primary"}
              className={`agentComposerSend ${active ? "agentComposerStop" : ""}`}
              aria-label={stopping ? "Stopping workflow" : active ? "Stop workflow" : "Send message"}
              type={active ? "button" : "submit"}
              disabled={stopping || (!active && !prompt.trim())}
              onClick={active ? () => void onStop() : undefined}
              icon={stopping ? <Spinner size="tiny" /> : active ? <Stop16Regular /> : <ArrowUp20Regular />}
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

function ShellNodeTerminal({
  node,
  runGraph,
  runNode,
  active,
  stopping,
  error,
  onSend,
  onStop
}: {
  node: EditableWorkflowGraph["nodes"][number];
  runGraph: ExecutionSnapshot | null;
  runNode?: ExecutionSnapshot["nodeSummaries"][number];
  active: boolean;
  stopping: boolean;
  error: string;
  onSend: (commandLine: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const [command, setCommand] = useState("");
  const commandInputRef = useRef<HTMLInputElement>(null);
  const transcript = useMemo(() => collectShellTranscript(runGraph?.events ?? [], node.id), [runGraph, node.id]);
  const latestExecution = [...(runGraph?.attempts ?? [])].reverse().find((execution) => execution.workflowNodeId === node.id);
  const inputPacket = runGraph?.packets.find((packet) => packet.id === latestExecution?.inputPacketId);
  const resolvedInput = asRecord(inputPacket?.value);
  const commandLine = String(resolvedInput.commandLine ?? "");
  const configuredCommand = String(resolvedInput.command ?? "").trim();
  const configuredArgs = Array.isArray(resolvedInput.args)
    ? resolvedInput.args.filter((value): value is string => typeof value === "string")
    : [];
  const configuredCommandLine = [configuredCommand, ...configuredArgs].filter(Boolean).join(" ");
  const configuredCwd = literalBindingValue(node, "/cwd");
  const cwd = typeof resolvedInput.cwd === "string" && resolvedInput.cwd.trim()
    ? resolvedInput.cwd.trim()
    : typeof configuredCwd === "string" && configuredCwd.trim()
      ? configuredCwd.trim()
      : "~";
  const prompt = `${cwd} %`;
  const submit = () => {
    const next = command.trim();
    if (active) return;
    setCommand("");
    void onSend(next);
  };
  return (
    <div className="shellTerminal">
      <div className="terminalViewport" role="log" aria-live="polite" onClick={() => commandInputRef.current?.focus()}>
        {configuredCommandLine && <div className="terminalCommand"><span>{prompt}</span> {configuredCommandLine}</div>}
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
          {active && (
            <Tooltip content={stopping ? "Stopping workflow" : "Stop workflow"} relationship="label">
              <Button
                className="terminalStop"
                appearance="subtle"
                size="small"
                aria-label={stopping ? "Stopping workflow" : "Stop workflow"}
                type="button"
                disabled={stopping}
                onClick={(event) => {
                  event.stopPropagation();
                  void onStop();
                }}
                icon={stopping ? <Spinner size="tiny" /> : <Stop16Regular />}
              />
            </Tooltip>
          )}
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
  graph: EditableWorkflowGraph | null;
  selectedNodeId: string;
  selectedNodeIds: string[];
  runGraph: ExecutionSnapshot | null;
  agents: AgentDetection[];
  onSelectNode: (id: string, ids?: string[]) => void;
  onSelectEdge: (id: string) => void;
  onGraphChange: (graph: EditableWorkflowGraph) => void;
  onDeleteNode: (nodeId: string) => void;
}) {
  const runNodes = useMemo(() => new Map(runGraph?.nodeSummaries.map((node) => [node.workflowNodeId, node]) ?? []), [runGraph]);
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
            status: statusForNode(node.kind, terminalPendingStatus(runGraph, runNodes.get(node.id)?.status)),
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

function WorkflowInspector({
  workflow,
  graph,
  validation,
  onMeta,
  onValidate
}: {
  workflow: WorkflowRecord | undefined;
  graph: EditableWorkflowGraph | null;
  validation: WorkflowValidationResult | null;
  onMeta: (patch: { name?: string; description?: string }) => void;
  onValidate: () => void;
}) {
  return (
    <div className="inspectorBody v03Inspector">
      <InspectorSection title="General">
        <Field label="Workflow name">
          <Input value={graph?.name ?? ""} onChange={(event) => onMeta({ name: event.target.value })} />
        </Field>
        <Field label="Description">
          <Input value={workflow?.document.definition.description ?? ""} onChange={(event) => onMeta({ description: event.target.value })} />
        </Field>
        <Field label="Project file">
          <Input value={workflow?.filePath ?? "Saved after a project is selected"} readOnly />
        </Field>
      </InspectorSection>

      <InspectorSection title="Workflow checks" description="Drafts are always saved. Run performs the same checks and stops when the workflow is invalid.">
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
            <Badge appearance="tint" color="subtle" size="small">{workflow?.document.schemaVersion ?? 1}</Badge>
          </Card>
          <Card className="workflowMetric" appearance="filled-alternative" size="small">
            <Text size={200}>Status</Text>
            <StatusBadge status={validation ? (validation.ok ? "pass" : "review") : "draft"} />
          </Card>
        </div>
        {validation?.errors[0] && <MessageBar intent="error" layout="multiline"><MessageBarBody>{validation.errors[0]}</MessageBarBody></MessageBar>}
        <Button onClick={onValidate}>Check workflow</Button>
      </InspectorSection>
    </div>
  );
}

function createNodeIo(type: BuiltinNodeKind): EditableWorkflowGraph["nodes"][number]["io"] {
  const objectSchema = { type: "object", additionalProperties: true };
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
  if (type === "any-harness:shell") return {
    inputSchema: { type: "object", properties: { command: { type: "string" }, commandLine: { type: "string", minLength: 1 }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" }, stdin: { type: "string" }, env: { type: "object" } }, required: ["command"], additionalProperties: true },
    bindings: [{ target: "/command", value: { kind: "literal", value: "node" } }, { target: "/args", value: { kind: "literal", value: ["--version"] } }],
    outputSchema: { type: "object", properties: { exitCode: { type: ["integer", "null"] }, processStatus: { enum: ["completed", "failed", "canceled", "timed_out"] }, stdout: { type: "string" }, stderr: { type: "string" } }, required: ["exitCode", "processStatus", "stdout", "stderr"], additionalProperties: false }
  };
  if (type === "any-harness:if" || type === "any-harness:loop") return { inputSchema: objectSchema, bindings: [], outputSchema: {} };
  return { inputSchema: objectSchema, bindings: [], outputSchema: objectSchema };
}

function buildInitialRunPayload(node: EditableWorkflowGraph["nodes"][number]) {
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

function statusForNode(type: NodeKind, runStatus?: string) {
  if (runStatus) return runStatus;
  if (type === "any-harness:if" || type === "any-harness:approval") return "review";
  if (type === "any-harness:shell") return "awaiting";
  return "ready";
}

function terminalPendingStatus(runGraph: ExecutionSnapshot | null, status?: string) {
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

function isRunnableNode(node: EditableWorkflowGraph["nodes"][number] | undefined): node is EditableWorkflowGraph["nodes"][number] {
  return node?.kind === "any-harness:agent" || node?.kind === "any-harness:shell";
}

function isActiveRun(run: ExecutionRun | undefined) {
  return run?.status === "created" || run?.status === "preparing" || run?.status === "running" || run?.status === "waiting" || run?.status === "canceling";
}

function literalBindingValue(node: EditableWorkflowGraph["nodes"][number], target: string) {
  const value = node.io.bindings.find((binding) => binding.target === target)?.value;
  return value?.kind === "literal" ? value.value : undefined;
}

createRoot(document.getElementById("root")!).render(
  <FluentProvider className="fluentAppRoot" theme={webLightTheme}>
    <App />
  </FluentProvider>
);

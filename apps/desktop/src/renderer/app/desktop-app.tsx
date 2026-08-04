import React, { useEffect, useRef, useState } from "react";
import {
  Avatar,
  Button,
  Switch,
  Toast,
  ToastBody,
  Toaster,
  ToastTitle,
  useId,
  useToastController
} from "@fluentui/react-components";
import {
  CheckmarkCircle20Filled,
  ErrorCircle20Filled,
  Save20Regular
} from "@fluentui/react-icons";
import type { JsonValue } from "@any-harness/core";
import type { BuiltinNodeKind } from "@any-harness/node-schema";
import type { ExecutionRun, ExecutionSnapshot } from "@any-harness/execution-engine";
import { editableGraphFromDocument, type EditableWorkflowGraph, type WorkflowRecord, type WorkflowValidationResult } from "@any-harness/workflow";
import type { ProjectRecord } from "../../shared/project";
import appIconUrl from "../assets/app-icon.png";
import type { AgentDetection } from "../features/agents/types";
import { SelectionInspectorPanel } from "../features/inspector/selection-inspector-panel";
import { NodeInteractionPanel } from "../features/node-interaction";
import {
  agentThreadId,
  currentAgentConversation,
  type AgentConversation,
  upsertAgentConversationGraph
} from "../features/node-interaction/agent-conversation";
import { ProjectNavigationPanel } from "../features/projects/project-navigation-panel";
import {
  WorkflowCardComposer
} from "../features/workflow-editor/workflow-card-composer";
import { WorkflowCanvas } from "../features/workflow-editor/workflow-canvas";
import {
  workflowNodeAvatarProps,
  workflowNodeTypeLabel,
} from "../features/workflow-editor/workflow-node-visuals";
import { applyDefaultNodeCwds, createNodeIo } from "./workflow-node-defaults";
import "../styles.css";

const workflowViewStorageKey = "any-harness.workflow-view";
const agentConversationResetStoragePrefix = "any-harness.agent-conversation-reset.";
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

export function DesktopApp() {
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
  const [agentConversations, setAgentConversations] = useState<Record<string, AgentConversation>>({});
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
  const selectedProject = projects.find((item) => item.id === selectedProjectId);
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = graph?.edges.find((edge) => edge.id === selectedEdgeId);
  const selectedRun = runs.find((run) => run.id === selectedRunId && run.workflowId === selectedWorkflowId);
  const selectedAgentConversationKey = selectedNode?.kind === "any-harness:agent"
    ? agentConversationKey(selectedWorkflowId, selectedNode.id)
    : "";
  const selectedAgentConversation = selectedAgentConversationKey ? agentConversations[selectedAgentConversationKey] : undefined;
  const selectedAgentConversationLoading = Boolean(
    selectedAgentConversationKey && (!selectedAgentConversation?.loaded || selectedAgentConversation.loading)
  );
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
    if (!selectedAgentConversationKey || !selectedNode || selectedNode.kind !== "any-harness:agent") return;
    const existing = agentConversations[selectedAgentConversationKey];
    if (existing?.loaded || existing?.loading) return;
    const resetAt = readAgentConversationReset(selectedAgentConversationKey);
    setAgentConversations((current) => ({
      ...current,
      [selectedAgentConversationKey]: { graphs: [], loading: true, loaded: false, resetAt }
    }));
    const matchingRuns = runs.filter((run) =>
      run.workflowId === selectedWorkflowId &&
      run.startNodeId === selectedNode.id &&
      (!resetAt || Date.parse(run.createdAt) >= resetAt)
    );
    void Promise.all(matchingRuns.map((run) => window.anyHarness.getRunGraph(run.id) as Promise<ExecutionSnapshot>))
      .then((snapshots) => {
        const conversation = currentAgentConversation(snapshots, selectedNode.id);
        setAgentConversations((current) => {
          const currentValue = current[selectedAgentConversationKey];
          if (currentValue?.loaded) return current;
          return {
            ...current,
            [selectedAgentConversationKey]: { ...conversation, loading: false, loaded: true, resetAt }
          };
        });
      })
      .catch((error: unknown) => {
        setAgentConversations((current) => ({
          ...current,
          [selectedAgentConversationKey]: { graphs: [], loading: false, loaded: true, resetAt }
        }));
        setInteractionError(error instanceof Error ? error.message : String(error));
      });
  }, [selectedAgentConversationKey, runs]);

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
    const workflow = workflowRows.find((item) => firstProject?.workflowIds.includes(item.id)) ?? workflowRows[0];
    const workflowProject = projectRows.find((item) => item.workflowIds.includes(workflow?.id ?? "")) ?? firstProject;
    setSelectedProjectId(workflowProject?.id ?? "");
    if (workflow) await selectWorkflow(workflow, workflowProject?.path);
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
    if (next && project?.workflowIds.includes(next.id)) await selectWorkflow(next, project.path);
    else if (project?.workflowIds[0]) {
      const projectWorkflow = rows.find((item) => item.id === project.workflowIds[0]);
      if (projectWorkflow) await selectWorkflow(projectWorkflow, project.path);
    }
    else {
      setSelectedWorkflowId("");
      setGraph(null);
      setSelectedNodeId("");
      setSelectedNodeIds([]);
    }
  }

  async function selectWorkflow(workflow: WorkflowRecord, workspacePath?: string) {
    const fresh = (await window.anyHarness.getWorkflow(workflow.id)) as WorkflowRecord;
    const project = projects.find((item) => item.workflowIds.includes(fresh.id));
    if (project) setSelectedProjectId(project.id);
    setSelectedWorkflowId(fresh.id);
    setGraph(applyDefaultNodeCwds(editableGraphFromDocument(fresh.document), workspacePath ?? project?.path ?? ""));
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
      updateAgentConversation(snapshot);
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

  async function chooseWorkflowForProject(project: ProjectRecord) {
    try {
      const workflowPath = await window.anyHarness.selectWorkflowFile(project.path) as string | undefined;
      if (!workflowPath) return;
      const imported = (await window.anyHarness.importWorkflow(project.id, workflowPath)) as WorkflowRecord;
      await loadWorkflows(imported.id, project.id);
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : String(error));
    }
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
    if (workflow) await selectWorkflow(workflow, project.path);
    else {
      setSelectedWorkflowId("");
      setGraph(null);
      setSelectedNodeId("");
      setSelectedNodeIds([]);
      setSelectedEdgeId("");
    }
  }

  async function removeProjectById(projectId: string) {
    try {
      await window.anyHarness.removeProject(projectId);
      await loadWorkflows();
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : String(error));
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

  async function startFromNode(node: EditableWorkflowGraph["nodes"][number], payload: Record<string, JsonValue>, agentThreadId?: string) {
    if (!selectedWorkflowId || !isRunnableNode(node) || isRunActive || startingRunRef.current) return;
    try {
      startingRunRef.current = true;
      setStartingRun(true);
      setInteractionError("");
      await saveDraft();
      const run = (await window.anyHarness.createAndStartRun({
        workflowId: selectedWorkflowId,
        startNodeId: node.id,
        payload,
        agentThreadId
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
    if (!selectedAgentConversation?.loaded || selectedAgentConversation.loading) return;
    await startFromNode(selectedNode, { ...buildInitialRunPayload(selectedNode), prompt }, selectedAgentConversation?.threadId);
  }

  function resetAgentConversation() {
    if (!selectedAgentConversationKey || isRunActive || startingRun) return;
    const resetAt = Date.now();
    window.localStorage.setItem(agentConversationResetStorageKey(selectedAgentConversationKey), String(resetAt));
    setAgentConversations((current) => ({
      ...current,
      [selectedAgentConversationKey]: { graphs: [], loading: false, loaded: true, resetAt }
    }));
    setInteractionError("");
  }

  function updateAgentConversation(snapshot: ExecutionSnapshot) {
    const nodeId = snapshot.run.startNodeId;
    const key = agentConversationKey(snapshot.run.workflowId, nodeId);
    setAgentConversations((current) => {
      const conversation = current[key];
      if (!conversation) return current;
      if (conversation.resetAt && Date.parse(snapshot.run.createdAt) < conversation.resetAt) return current;
      const snapshotThreadId = agentThreadId(snapshot, nodeId);
      if (conversation.threadId && snapshotThreadId && conversation.threadId !== snapshotThreadId) return current;
      return {
        ...current,
        [key]: {
          ...conversation,
          graphs: upsertAgentConversationGraph(conversation.graphs, snapshot),
          threadId: conversation.threadId ?? snapshotThreadId,
          loading: false,
          loaded: true
        }
      };
    });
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
      io: createNodeIo(template.kind, selectedProject?.path),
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

  const inspectorContent = (
    <SelectionInspectorPanel
      bodyRef={inspectorRef}
      className={`inspectorPanel ${viewMode === "cards" ? "cardInspectorPanel" : ""}`}
      workflow={selectedWorkflow}
      graph={graph}
      selectedNode={selectedNode}
      selectedEdge={selectedEdge}
      runGraph={runGraph}
      agents={agents}
      validation={validation}
      onNodePatch={updateSelectedNode}
      onNodeConfigPatch={updateSelectedNodeConfig}
      onEdgeOutletChange={updateSelectedEdgeOutlet}
      onDeleteEdge={deleteSelectedEdge}
      onWorkflowMetaChange={updateWorkflowMeta}
      onValidateWorkflow={() => void validateDraft()}
      onReset={resetInspectorValues}
      onApply={applyInspectorValues}
    />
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
          <img className="mark" src={appIconUrl} alt="" aria-hidden="true" />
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
        <ProjectNavigationPanel
          projects={projects}
          workflows={workflows}
          selectedProjectId={selectedProjectId}
          selectedWorkflowId={selectedWorkflowId}
          onAddProject={() => void addProject()}
          onSelectProject={(project) => void selectProject(project)}
          onSelectWorkflow={(workflow) => void selectWorkflow(workflow)}
          onCreateWorkflow={(projectId) => void createWorkflowInProject(projectId)}
          onChooseWorkflow={(project) => void chooseWorkflowForProject(project)}
          onRemoveProject={(projectId) => void removeProjectById(projectId)}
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
              agentRunGraphs={selectedAgentConversation?.graphs ?? []}
              agentConversationLoading={selectedAgentConversationLoading}
              active={isRunActive || startingRun}
              stopping={isRunStopping}
              error={interactionError}
              onAgentSend={startAgent}
              onAgentReset={resetAgentConversation}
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
              agentRunGraphs={selectedAgentConversation?.graphs ?? []}
              agentConversationLoading={selectedAgentConversationLoading}
              active={isRunActive || startingRun}
              stopping={isRunStopping}
              error={interactionError}
              onAgentSend={startAgent}
              onAgentReset={resetAgentConversation}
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

function agentConversationKey(workflowId: string, nodeId: string) {
  return `${workflowId}:${nodeId}`;
}

function agentConversationResetStorageKey(conversationKey: string) {
  return `${agentConversationResetStoragePrefix}${conversationKey}`;
}

function readAgentConversationReset(conversationKey: string) {
  const value = Number(window.localStorage.getItem(agentConversationResetStorageKey(conversationKey)));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return true;
  if (Array.isArray(value)) return value.every(isJsonValue);
  return Boolean(value && typeof value === "object" && Object.values(value).every(isJsonValue));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function isRunnableNode(node: EditableWorkflowGraph["nodes"][number] | undefined): node is EditableWorkflowGraph["nodes"][number] {
  return node?.kind === "any-harness:agent" || node?.kind === "any-harness:shell";
}

function isActiveRun(run: ExecutionRun | undefined) {
  return run?.status === "created" || run?.status === "preparing" || run?.status === "running" || run?.status === "waiting" || run?.status === "canceling";
}

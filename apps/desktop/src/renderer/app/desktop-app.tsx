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
import type { ExecutionRun, NodeExecutionActions } from "@any-harness/execution-engine";
import { editableGraphFromDocument, type EditableWorkflowGraph, type WorkflowRecord, type WorkflowValidationResult } from "@any-harness/workflow";
import type { ProjectRecord } from "../../shared/contracts/project.contract";
import appIconUrl from "../assets/app-icon.png";
import type { AgentDetection } from "@any-harness/sdk/api";
import { useRunTracker } from "../features/execution";
import { ExecutionControlBar } from "../features/execution/components/execution-control-bar";
import { buildInitialRunPayload } from "../features/execution/model/initial-run-payload";
import { SelectionInspectorPanel } from "../features/inspector/components/selection-inspector-panel";
import {
  agentConversationClearedThreadStoragePrefix,
  agentConversationResetStoragePrefix,
  NodeInteractionPanel,
  useAgentConversation,
} from "../features/node-interaction";
import { ProjectNavigationPanel } from "../features/projects/components/project-navigation-panel";
import {
  WorkflowCardEditor
} from "../features/workflow-editor/components/workflow-card-editor";
import { WorkflowCanvas } from "../features/workflow-editor/components/workflow-canvas";
import {
  workflowNodeAvatarProps,
  workflowNodeTypeLabel,
} from "../features/workflow-editor/components/workflow-node-presentation";
import { nodeTemplates, type NodeTemplate } from "../features/workflow-editor/model/node-templates";
import { desktopClient } from "./desktop-client";
import { useResizableInteractionPanel } from "./hooks/use-resizable-interaction-panel";
import { applyDefaultNodeCwds, createNodeIo } from "../features/workflow-editor/model/workflow-node-defaults";
import "../styles.css";

const workflowViewStorageKey = "any-harness.workflow-view";
type WorkflowViewMode = "canvas" | "cards";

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
  const [agents, setAgents] = useState<AgentDetection[]>([]);
  const [interactionError, setInteractionError] = useState("");
  const [hasManualDraft, setHasManualDraft] = useState(false);
  const [nodeActions, setNodeActions] = useState<NodeExecutionActions>({
    start: { enabled: false, reason: "Select an Agent or Shell node" },
    retry: { enabled: false, reason: "Select a run with a failed node" }
  });
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [viewMode, setViewMode] = useState<WorkflowViewMode>(() =>
    window.localStorage.getItem(workflowViewStorageKey) === "cards" ? "cards" : "canvas"
  );
  const inspectorRef = useRef<HTMLDivElement>(null);
  const interactionPanel = useResizableInteractionPanel(viewMode);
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
  const selectedAgentNodeId = selectedNode?.kind === "any-harness:agent" ? selectedNode.id : undefined;
  const handleInteractionError = React.useCallback((message: string) => setInteractionError(message), []);
  const execution = useRunTracker({
    client: desktopClient,
    workflowId: selectedWorkflowId,
    onError: handleInteractionError
  });
  const agentConversation = useAgentConversation({
    client: desktopClient,
    workflowId: selectedWorkflowId,
    nodeId: selectedAgentNodeId,
    runs: execution.runs,
    runsLoaded: execution.runsLoaded,
    onError: handleInteractionError
  });
  const visibleRunSnapshot = execution.runSnapshot;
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

  useEffect(() => {
    inspectorRef.current?.scrollTo({ top: 0 });
    setInteractionError("");
    setHasManualDraft(false);
  }, [selectedWorkflowId, selectedNodeId, selectedEdgeId]);

  useEffect(() => {
    let disposed = false;
    if (!selectedWorkflowId || !selectedNodeId) {
      setNodeActions({
        start: { enabled: false, reason: "Select an Agent or Shell node" },
        retry: { enabled: false, reason: "Select a run with a failed node" }
      });
      return;
    }
    void desktopClient.getNodeExecutionActions({
      workflowId: selectedWorkflowId,
      nodeId: selectedNodeId,
      runId: execution.selectedRunId || undefined
    }).then((actions) => {
      if (!disposed) setNodeActions(actions);
    }).catch((error: unknown) => {
      if (!disposed) setNodeActions({
        start: { enabled: false, reason: error instanceof Error ? error.message : String(error) },
        retry: { enabled: false, reason: "Unable to inspect the selected node" }
      });
    });
    return () => { disposed = true; };
  }, [execution.runSnapshot?.run.revision, execution.selectedRunId, selectedNodeId, selectedWorkflowId, selectedWorkflow?.revision]);

  useEffect(() => {
    captureInspectorBaseline();
  }, [inspectorSelectionKey]);

  useEffect(() => {
    if (execution.runSnapshot) agentConversation.acceptSnapshot(execution.runSnapshot);
  }, [agentConversation.acceptSnapshot, execution.runSnapshot]);

  useEffect(() => {
    if (!graph || !selectedWorkflowId) return;
    const timeout = window.setTimeout(() => {
      setSaveState("saving");
      void desktopClient.updateWorkflowDraft(selectedWorkflowId, selectedWorkflow?.revision ?? 0, graph)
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (event.key === "F5" && event.shiftKey) {
        event.preventDefault();
        void stopRun();
        return;
      }
      if (event.key === "F5") {
        event.preventDefault();
        const mode = execution.runSnapshot?.run.control?.mode;
        if (mode === "paused") void runControl(execution.continueRun);
        else void runControl(startSelectedNode);
        return;
      }
      if (event.key === "F10") {
        event.preventDefault();
        void runControl(execution.stepRun);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [execution.continueRun, execution.runSnapshot?.run.control?.mode, execution.stepRun, hasManualDraft, nodeActions.start.enabled, selectedNodeId]);

  async function bootstrap() {
    const [projectRows, agentRows] = await Promise.all([
      desktopClient.listProjects(),
      desktopClient.detectAgents().catch(() => [])
    ]);
    const workflowRows = await desktopClient.listWorkflows();
    setProjects(projectRows);
    setWorkflows(workflowRows);
    setAgents(agentRows);
    const firstProject = projectRows[0];
    const workflow = workflowRows.find((item) => firstProject?.workflowIds.includes(item.id)) ?? workflowRows[0];
    const workflowProject = projectRows.find((item) => item.workflowIds.includes(workflow?.id ?? "")) ?? firstProject;
    setSelectedProjectId(workflowProject?.id ?? "");
    if (workflow) await selectWorkflow(workflow, workflowProject?.path);
  }

  async function loadWorkflows(nextSelectedId?: string, nextProjectId?: string) {
    const projectRows = await desktopClient.listProjects();
    const rows = await desktopClient.listWorkflows();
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
    const fresh = await desktopClient.getWorkflow(workflow.id);
    const project = projects.find((item) => item.workflowIds.includes(fresh.id));
    if (project) setSelectedProjectId(project.id);
    setSelectedWorkflowId(fresh.id);
    setGraph(applyDefaultNodeCwds(editableGraphFromDocument(fresh.document), workspacePath ?? project?.path ?? ""));
    setSelectedNodeId("");
    setSelectedNodeIds([]);
    setSelectedEdgeId("");
    setValidation(null);
  }

  async function createWorkflowInProject(projectId: string) {
    const created = await desktopClient.createWorkflow(projectId, { description: "Draft workflow" });
    await loadWorkflows(created.id, projectId);
  }

  async function chooseWorkflowForProject(project: ProjectRecord) {
    try {
      const workflowPath = await desktopClient.selectWorkflowFile(project.path);
      if (!workflowPath) return;
      const imported = await desktopClient.importWorkflow(project.id, workflowPath);
      await loadWorkflows(imported.id, project.id);
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : String(error));
    }
  }

  async function addProject() {
    const projectPath = await desktopClient.selectProjectDirectory();
    if (!projectPath) return;
    const project = await desktopClient.addProject(projectPath);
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
      await desktopClient.removeProject(projectId);
      await loadWorkflows();
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : String(error));
    }
  }

  async function deleteWorkflowById(workflowId: string) {
    const projectId = projects.find((project) => project.workflowIds.includes(workflowId))?.id;
    await desktopClient.deleteWorkflow(workflowId);
    await loadWorkflows(workflowId === selectedWorkflowId ? undefined : selectedWorkflowId, projectId);
  }

  async function saveDraft() {
    if (!graph) return;
    setSaveState("saving");
    try {
      const updated = await desktopClient.updateWorkflowDraft(graph.id, selectedWorkflow?.revision ?? 0, graph);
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
    const result = await desktopClient.validateWorkflow(graph);
    setValidation(result);
  }

  async function startFromNode(
    node: EditableWorkflowGraph["nodes"][number],
    payload: Record<string, JsonValue>,
    agentThreadId?: string,
    submittedInput?: JsonValue,
    inputSource: "manual" | "node" = submittedInput === undefined ? "node" : "manual"
  ) {
    if (!selectedWorkflowId || !isRunnableNode(node) || execution.active) return;
    try {
      setInteractionError("");
      await execution.startRun({
        workflowId: selectedWorkflowId,
        startNodeId: node.id,
        payload,
        submittedInput,
        inputSource,
        agentThreadId
      }, saveDraft);
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : String(error));
    }
  }

  async function startAgent(prompt: string) {
    if (!selectedNode || selectedNode.kind !== "any-harness:agent") return;
    if (!agentConversation.loaded || agentConversation.loading) return;
    await startFromNode(selectedNode, { ...buildInitialRunPayload(selectedNode), prompt }, agentConversation.threadId, { prompt }, "manual");
  }

  function resetAgentConversation() {
    if (execution.active) return;
    agentConversation.reset();
    setInteractionError("");
  }

  async function startShell(commandLine: string) {
    if (!selectedNode || selectedNode.kind !== "any-harness:shell") return;
    const payload = buildInitialRunPayload(selectedNode);
    const submittedCommand = commandLine.trim();
    if (submittedCommand) payload.commandLine = submittedCommand;
    else delete payload.commandLine;
    await startFromNode(selectedNode, payload, undefined, submittedCommand ? { commandLine: submittedCommand } : undefined, submittedCommand ? "manual" : "node");
  }

  async function startSelectedNode() {
    if (!selectedNode || !isRunnableNode(selectedNode) || !nodeActions.start.enabled || hasManualDraft) return;
    await startFromNode(selectedNode, buildInitialRunPayload(selectedNode), undefined, undefined, "node");
  }

  async function stopRun() {
    try {
      setInteractionError("");
      await execution.stopRun("Stopped from node interaction");
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : String(error));
    }
  }

  async function runControl(action: () => Promise<unknown>) {
    try {
      setInteractionError("");
      await action();
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : String(error));
    }
  }

  function updateWorkflowMeta(patch: { name?: string; description?: string }) {
    if (!graph || !selectedWorkflow) return;
    setSaveState("saving");
    void desktopClient.renameWorkflow(selectedWorkflow.id, selectedWorkflow.revision, patch)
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
      runSnapshot={execution.runSnapshot}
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
      aria-valuemin={interactionPanel.minimumHeight}
      aria-valuemax={Math.round(interactionPanel.limit)}
      aria-valuenow={Math.round(interactionPanel.height)}
      onPointerDown={interactionPanel.beginResize}
      onPointerMove={interactionPanel.moveResize}
      onPointerUp={interactionPanel.endResize}
      onPointerCancel={interactionPanel.endResize}
      onLostPointerCapture={interactionPanel.cancelResize}
      onKeyDown={interactionPanel.resizeWithKeyboard}
    >
      <span aria-hidden="true" />
    </div>
  );

  const executionControlBar = (
    <ExecutionControlBar
      selectedNode={selectedNode}
      selectedRun={execution.selectedRun}
      snapshot={visibleRunSnapshot}
      nodeActions={nodeActions}
      hasManualDraft={hasManualDraft}
      starting={execution.starting}
      stopping={execution.stopping}
      controlAction={execution.controlAction}
      onStart={() => runControl(startSelectedNode)}
      onPause={() => runControl(execution.pauseRun)}
      onContinue={() => runControl(execution.continueRun)}
      onStop={stopRun}
      onRestart={() => runControl(() => execution.restartRun(clearedAgentThreadIds(execution.selectedRun)))}
      onStep={() => runControl(execution.stepRun)}
      onRetry={() => runControl(() => execution.retryAttempt(nodeActions.retry.attemptId ?? ""))}
    />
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
            ref={interactionPanel.editorRef}
            className="layout"
            style={{ "--card-agent-height": `${interactionPanel.height}px` } as React.CSSProperties}
          >
          <section className="canvas" aria-label="Flow canvas">
            <WorkflowCanvas
              graph={graph}
              selectedNodeId={selectedNodeId}
              selectedNodeIds={selectedNodeIds}
              runSnapshot={visibleRunSnapshot}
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

          <div className={`canvasInteractionPanel ${interactionPanel.resizing ? "resizing" : ""}`}>
            {interactionResizeHandle}
            {executionControlBar}
            <NodeInteractionPanel
              selectedNode={selectedNode}
              runSnapshot={visibleRunSnapshot}
              agentRunSnapshots={agentConversation.snapshots}
              agentConversationLoading={agentConversation.loading}
              active={execution.active}
              stopping={execution.stopping}
              error={interactionError}
              onAgentSend={startAgent}
              onAgentReset={resetAgentConversation}
              onShellSend={startShell}
              onDraftStateChange={setHasManualDraft}
            />
          </div>
        </section>
        ) : (
        <section
          ref={interactionPanel.editorRef}
          className="cardEditorLayout"
          style={{ "--card-agent-height": `${interactionPanel.height}px` } as React.CSSProperties}
        >
          <section className="cardWorkspacePanel" aria-label="Card workflow composer">
            <WorkflowCardEditor
              graph={graph}
              selectedNodeId={selectedNodeId}
              runSnapshot={visibleRunSnapshot}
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
          <div className={`cardAgentPanel ${interactionPanel.resizing ? "resizing" : ""}`}>
            {interactionResizeHandle}
            {executionControlBar}
            <NodeInteractionPanel
              selectedNode={selectedNode}
              runSnapshot={visibleRunSnapshot}
              agentRunSnapshots={agentConversation.snapshots}
              agentConversationLoading={agentConversation.loading}
              active={execution.active}
              stopping={execution.stopping}
              error={interactionError}
              onAgentSend={startAgent}
              onAgentReset={resetAgentConversation}
              onShellSend={startShell}
              onDraftStateChange={setHasManualDraft}
            />
          </div>
        </section>
        )}
        </section>
      </div>
    </main>
  );
}

function isRunnableNode(node: EditableWorkflowGraph["nodes"][number] | undefined): node is EditableWorkflowGraph["nodes"][number] {
  return node?.kind === "any-harness:agent" || node?.kind === "any-harness:shell";
}

function clearedAgentThreadIds(run: ExecutionRun | undefined) {
  if (!run) return undefined;
  const threadIds = { ...(run.agentThreadIds ?? {}) };
  if (run.agentThreadId && !threadIds[run.startNodeId]) threadIds[run.startNodeId] = run.agentThreadId;
  const cleared = Object.fromEntries(Object.entries(threadIds).filter(([nodeId, threadId]) => {
    const conversationKey = `${run.workflowId}:${nodeId}`;
    const clearedThreadId = window.localStorage.getItem(`${agentConversationClearedThreadStoragePrefix}${conversationKey}`);
    const legacyResetAt = Number(window.localStorage.getItem(`${agentConversationResetStoragePrefix}${conversationKey}`));
    return clearedThreadId === threadId
      || (Number.isFinite(legacyResetAt) && legacyResetAt > Date.parse(run.createdAt));
  }));
  return Object.keys(cleared).length ? cleared : undefined;
}

function isTypingTarget(target: EventTarget | null) {
  return target instanceof HTMLElement
    && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT");
}

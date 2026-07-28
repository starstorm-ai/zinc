import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AIChatDialogue, Tag } from "@douyinfe/semi-ui";
import { IconClose, IconCode, IconFolderOpen, IconServer, IconTerminal, IconUser, IconWrench } from "@douyinfe/semi-icons";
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
  JsonSchema,
  JsonValue,
  RunEvent,
  RunGraphSnapshot,
  RunRecord,
  UiWorkflowGraph,
  WorkflowNodeType,
  WorkflowRecord,
  WorkflowValidationResult,
  WorkflowVersionRecord
} from "../shared/types";
import { buildAgentDialogue, buildAgentInputDialogue, collectShellOutput, formatRuntimeValue } from "./run-trace-model";
import { NodeInspectorV03 } from "./node-inspector-v03";
import { WorkflowCardComposer } from "./workflow-card-composer";
import "./styles.css";

type AgentDetection = { profile: AgentProfile; installed: boolean; modes: string[] };
type WorkflowFlowNodeData = {
  nodeId: string;
  label: string;
  description: string;
  nodeType: WorkflowNodeType;
  status?: string;
  badges: string[];
  outlets: string[];
  pendingSource?: { nodeId: string; handleId: string };
  deletable: boolean;
  onDelete: (nodeId: string) => void;
  onHandleClick: (input: { nodeId: string; handleId: string; handleType: "source" | "target" }) => void;
};
type WorkflowFlowNode = Node<WorkflowFlowNodeData>;
type WorkflowFlowEdge = Edge;

const traceHeightStorageKey = "any-harness.trace-height";
const defaultTraceHeight = 184;
const minTraceHeight = 144;
const minCanvasHeight = 260;
const appHeaderHeight = 48;
const workflowViewStorageKey = "any-harness.workflow-view";
type WorkflowViewMode = "canvas" | "cards";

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
  const [runDialogOpen, setRunDialogOpen] = useState(false);
  const [runStartNodeId, setRunStartNodeId] = useState("");
  const [runPayload, setRunPayload] = useState<Record<string, JsonValue>>({});
  const [runError, setRunError] = useState("");
  const [dslText, setDslText] = useState("");
  const [traceHeight, setTraceHeight] = useState(readStoredTraceHeight);
  const [viewMode, setViewMode] = useState<WorkflowViewMode>(() =>
    window.localStorage.getItem(workflowViewStorageKey) === "cards" ? "cards" : "canvas"
  );
  const inspectorRef = useRef<HTMLElement>(null);

  const selectedWorkflow = workflows.find((item) => item.id === selectedWorkflowId);
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = graph?.edges.find((edge) => edge.id === selectedEdgeId);
  const runNodes = runGraph?.nodes ?? [];
  const traceRows = runGraph?.events.slice(-16) ?? [];
  const selectedRun = runs.find((run) => run.id === selectedRunId);

  useEffect(() => {
    void bootstrap();
  }, []);

  useEffect(() => {
    window.localStorage.setItem(traceHeightStorageKey, String(traceHeight));
  }, [traceHeight]);

  useEffect(() => {
    window.localStorage.setItem(workflowViewStorageKey, viewMode);
  }, [viewMode]);

  useEffect(() => {
    inspectorRef.current?.scrollTo({ top: 0 });
  }, [selectedWorkflowId, selectedNodeId, selectedEdgeId]);

  useEffect(() => {
    const constrainTraceHeight = () => setTraceHeight((height) => clampTraceHeight(height));
    window.addEventListener("resize", constrainTraceHeight);
    return () => window.removeEventListener("resize", constrainTraceHeight);
  }, []);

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

  function openRunDialog() {
    if (!selectedNode || !isRunnableNode(selectedNode)) return;
    setRunStartNodeId(selectedNode.id);
    setRunPayload(buildInitialRunPayload(selectedNode));
    setRunError("");
    setRunDialogOpen(true);
  }

  async function startRun(payload: Record<string, JsonValue>) {
    if (!selectedWorkflowId || !runStartNodeId) return;
    try {
      await saveDraft();
      const run = (await window.anyHarness.createAndStartRun({
        workflowId: selectedWorkflowId,
        startNodeId: runStartNodeId,
        payload
      })) as RunRecord;
      setRunDialogOpen(false);
      setSelectedRunId(run.id);
      await loadRuns();
      await refreshRunState(run.id);
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error));
    }
  }

  async function selectRepoDirectory(currentPath: string) {
    return (await window.anyHarness.selectDirectory(currentPath)) ?? "";
  }

  async function stepFromSelection() {
    if (!selectedRunId || !selectedNodeId) return;
    await window.anyHarness.resumeFromNode({ runId: selectedRunId, nodeId: selectedNodeId });
    await refreshRunState(selectedRunId);
  }

  async function retrySelection() {
    if (!selectedRunId || !selectedNodeId) return;
    await window.anyHarness.retryNode({ runId: selectedRunId, nodeId: selectedNodeId });
    await refreshRunState(selectedRunId);
  }

  async function stopRun() {
    if (!selectedRunId) return;
    await window.anyHarness.cancelRun({ runId: selectedRunId, reason: "Stopped from workflow controls" });
    await refreshRunState(selectedRunId);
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

  const inspectorContent = (
    <>
      <div className="sectionHead">
        <h2>{selectedNode?.name ?? selectedWorkflow?.name ?? "Workflow"}</h2>
        <span className={`status ${validation ? (validation.ok ? "pass" : "stop") : "ready"}`}>{validation ? (validation.ok ? "valid" : "needs review") : "not validated"}</span>
      </div>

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
        <div className="fieldStack">
          <label>
            Edge outlet
            <select value={selectedEdge.outlet ?? "default"} onChange={(event) => updateSelectedEdgeOutlet(event.target.value)}>
              <option value="default">default</option>
              <option value="success">success</option>
              <option value="failure">failure</option>
              <option value="true">true</option>
              <option value="false">false</option>
              <option value="body">body</option>
              <option value="done">done</option>
              <option value="approved">approved</option>
              <option value="rejected">rejected</option>
            </select>
          </label>
          <button className="dangerButton" type="button" onClick={deleteSelectedEdge}>Delete connection</button>
        </div>
      ) : (
        <WorkflowInspector
          workflow={selectedWorkflow}
          graph={graph}
          validation={validation}
          dslText={dslText}
          onMeta={updateWorkflowMeta}
          onSave={saveDraft}
          onValidate={validateDraft}
          onPublish={publishDraft}
          onExportDsl={exportDraftDsl}
          onImportDsl={importWorkflowDsl}
        />
      )}
    </>
  );

  return (
    <main className={`app ${viewMode === "cards" ? "cardApp" : ""}`}>
      <header className={`topbar ${viewMode === "cards" ? "cardTopbar" : ""}`}>
        <div className="brand">
          <div className="mark">A</div>
          <strong>any harness</strong>
        </div>
        <div className="workflowViewSwitch" role="tablist" aria-label="Workflow editor view">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "canvas"}
            className={viewMode === "canvas" ? "active" : ""}
            onClick={() => setViewMode("canvas")}
          >
            Canvas
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "cards"}
            className={viewMode === "cards" ? "active" : ""}
            onClick={() => setViewMode("cards")}
          >
            Cards
          </button>
        </div>
        {viewMode === "cards" && (
          <>
            <div className="cardTopbarMeta">
              <span><strong>{graph?.nodes.length ?? 0}</strong> nodes</span>
              <i />
              <span><strong>{graph?.edges.length ?? 0}</strong> routes</span>
              <span className="savedState"><i />local draft</span>
            </div>
            <RunControlToast
              run={selectedRun}
              selectedNodeId={selectedNodeId}
              canRun={isRunnableNode(selectedNode)}
              onRun={openRunDialog}
              onStep={stepFromSelection}
              onRetry={retrySelection}
              onStop={stopRun}
            />
          </>
        )}
      </header>

      {viewMode === "canvas" ? (
        <section className="layout" style={{ "--trace-height": `${traceHeight}px` } as React.CSSProperties}>
          <section className="canvas" aria-label="Flow canvas">
            <WorkflowCanvas
              graph={graph}
              selectedNodeId={selectedNodeId}
              selectedNodeIds={selectedNodeIds}
              runGraph={runGraph}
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

            <RunControlToast
              run={selectedRun}
              selectedNodeId={selectedNodeId}
              canRun={isRunnableNode(selectedNode)}
              onRun={openRunDialog}
              onStep={stepFromSelection}
              onRetry={retrySelection}
              onStop={stopRun}
            />

            <div className="workflowCards" aria-label="Workflow list">
              <div className="workflowCardList">
                <button className="workflowCard workflowCardAdd" onClick={createWorkflow} title="New workflow">
                  <span>+</span>
                </button>
                {workflows.map((workflow) => (
                  <button key={workflow.id} className={`workflowCard ${workflow.id === selectedWorkflowId ? "selected" : ""}`} onClick={() => selectWorkflow(workflow)}>
                    <span
                      className="workflowDeleteBubble"
                      title="Delete workflow"
                      onClick={(event) => {
                        event.stopPropagation();
                        void deleteWorkflowById(workflow.id);
                      }}
                    >
                      ×
                    </span>
                    <strong>{workflow.name}</strong>
                  </button>
                ))}
              </div>
            </div>

            <div className="nodeDock">
              {nodeTemplates.map((template) => (
                <button key={template.type} className="dockButton" disabled={template.disabled} title={template.disabled ? `${labelForType(template.type)} node is unavailable` : `Add ${labelForType(template.type)} node`} onClick={() => addWorkflowNode(template)}>
                  <span className={`glyph ${colorForType(template.type)}`}>{symbolForType(template.type)}</span>
                  <strong>{labelForType(template.type)}</strong>
                </button>
              ))}
            </div>
          </section>

          <aside ref={inspectorRef} className="inspectorPanel" aria-label="Node inspector">
            {inspectorContent}
          </aside>

          <RunTracePanel
            selectedNode={selectedNode}
            runGraph={runGraph}
            selectedRunId={selectedRunId}
            traceRows={traceRows}
            runNodes={runNodes}
            height={traceHeight}
            onHeightChange={setTraceHeight}
          />
        </section>
      ) : (
        <section className="cardEditorLayout">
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
              runGraph={runGraph}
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
          <aside ref={inspectorRef} className="cardInspectorPanel" aria-label="Node inspector">
            {inspectorContent}
          </aside>
          <div className="cardAgentPanel">
            <RunTracePanel
              selectedNode={selectedNode}
              runGraph={runGraph}
              selectedRunId={selectedRunId}
              traceRows={traceRows}
              runNodes={runNodes}
              height={traceHeight}
              onHeightChange={setTraceHeight}
              embedded
            />
          </div>
        </section>
      )}
      {runDialogOpen && graph && (() => {
        const initialNode = graph.nodes.find((node) => node.id === runStartNodeId);
        if (!initialNode || !isRunnableNode(initialNode)) return null;
        return (
        <RunFormDialog
          workflowName={graph.name}
          nodeName={initialNode.name}
          schema={initialNode.io.inputSchema}
          value={runPayload}
          error={runError}
          onChange={setRunPayload}
          onSelectDirectory={selectRepoDirectory}
          onClose={() => setRunDialogOpen(false)}
          onSubmit={() => void startRun(runPayload)}
        />
        );
      })()}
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
      <div className="workflowTabList" role="tablist">
        {workflows.map((workflow) => (
          <button
            type="button"
            role="tab"
            aria-selected={workflow.id === selectedId}
            className={`workflowTab ${workflow.id === selectedId ? "active" : ""}`}
            key={workflow.id}
            onClick={() => onSelect(workflow)}
          >
            <span className="workflowTabDot" />
            <strong>{workflow.name}</strong>
            <i
              role="button"
              tabIndex={0}
              aria-label={`Close ${workflow.name}`}
              onClick={(event) => {
                event.stopPropagation();
                onDelete(workflow.id);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  onDelete(workflow.id);
                }
              }}
            >
              ×
            </i>
          </button>
        ))}
        <button className="workflowTabAdd" type="button" onClick={onCreate} title="New workflow" aria-label="New workflow">+</button>
      </div>
      <span className="workflowTabHint">Local workflow windows</span>
    </nav>
  );
}

function RunTracePanel({
  selectedNode,
  runGraph,
  selectedRunId,
  traceRows,
  runNodes,
  height,
  onHeightChange,
  embedded = false
}: {
  selectedNode?: UiWorkflowGraph["nodes"][number];
  runGraph: RunGraphSnapshot | null;
  selectedRunId: string;
  traceRows: RunEvent[];
  runNodes: RunGraphSnapshot["nodes"];
  height: number;
  onHeightChange: (height: number) => void;
  embedded?: boolean;
}) {
  const isAgent = selectedNode?.type === "agent";
  const isShell = selectedNode?.type === "shell";
  const isNodeDetail = Boolean(selectedNode);
  const runNode = selectedNode ? runNodes.find((node) => node.workflowNodeId === selectedNode.id) : undefined;
  const title = isAgent ? selectedNode?.name ?? "Agent messages" : isShell ? selectedNode?.name ?? "Shell output" : "Run trace";

  return (
    <section className={`trace ${embedded ? "embeddedTrace" : ""}`} aria-label={isAgent ? "Agent messages" : isShell ? "Shell output" : "Run trace"}>
      {!embedded && <TraceResizeHandle height={height} onHeightChange={onHeightChange} />}
      <div className="traceHead">
        <div className="sectionHead compact traceTitle">
          {isAgent ? <IconCode /> : isShell ? <IconTerminal /> : null}
          <h2>{title}</h2>
          {isAgent && <Tag size="small" color="indigo" type="light">Agent</Tag>}
          {isShell && <Tag size="small" color="teal" type="light">Shell</Tag>}
          {selectedRunId ? <span className="chip mono">{selectedRunId}</span> : <span className="chip">No run selected</span>}
          {runNode && <span className={`status ${statusClass(runNode.status)}`}>{runNode.status}</span>}
        </div>
      </div>

      {isAgent && selectedNode ? (
        <AgentNodeRunDetail node={selectedNode} runGraph={runGraph} />
      ) : isShell && selectedNode ? (
        <ShellNodeRunDetail nodeId={selectedNode.id} events={runGraph?.events ?? []} runNode={runNode} />
      ) : isNodeDetail && selectedNode ? (
        <NodeExecutionDetail node={selectedNode} runGraph={runGraph} />
      ) : (
        <RunTraceTable runGraph={runGraph} traceRows={traceRows} runNodes={runNodes} />
      )}
    </section>
  );
}

function TraceResizeHandle({ height, onHeightChange }: { height: number; onHeightChange: (height: number) => void }) {
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const pointerId = event.pointerId;
    const startY = event.clientY;
    const startHeight = height;

    const resize = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return;
      onHeightChange(clampTraceHeight(startHeight + startY - pointerEvent.clientY));
    };
    const stopResize = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return;
      document.body.classList.remove("resizingTrace");
      window.removeEventListener("pointermove", resize);
      window.removeEventListener("pointerup", stopResize);
      window.removeEventListener("pointercancel", stopResize);
    };

    document.body.classList.add("resizingTrace");
    window.addEventListener("pointermove", resize);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);
  };

  const resizeWithKeyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 24;
    let nextHeight: number | undefined;
    if (event.key === "ArrowUp") nextHeight = height + step;
    if (event.key === "ArrowDown") nextHeight = height - step;
    if (event.key === "Home") nextHeight = minTraceHeight;
    if (event.key === "End") nextHeight = traceHeightBounds().max;
    if (nextHeight === undefined) return;
    event.preventDefault();
    onHeightChange(clampTraceHeight(nextHeight));
  };

  return (
    <div
      className="traceResizeHandle"
      role="separator"
      aria-label="Resize run trace"
      aria-orientation="horizontal"
      aria-valuemin={minTraceHeight}
      aria-valuemax={traceHeightBounds().max}
      aria-valuenow={height}
      tabIndex={0}
      onPointerDown={startResize}
      onKeyDown={resizeWithKeyboard}
    >
      <span aria-hidden="true" />
    </div>
  );
}

function RunTraceTable({
  runGraph,
  traceRows,
  runNodes
}: {
  runGraph: RunGraphSnapshot | null;
  traceRows: RunEvent[];
  runNodes: RunGraphSnapshot["nodes"];
}) {
  if (!runGraph) {
    return <div className="traceEmpty"><span>Select a run to view its trace.</span></div>;
  }
  if (traceRows.length === 0) {
    return <div className="traceEmpty"><span>No trace events for this run yet.</span></div>;
  }
  return (
    <div className="traceTable">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Block</th>
            <th>Status</th>
            <th>Observation</th>
            <th>Tokens</th>
          </tr>
        </thead>
        <tbody>
          {traceRows.map((event) => <TraceRow key={event.id} event={event} runNodes={runNodes} />)}
        </tbody>
      </table>
    </div>
  );
}

function AgentNodeRunDetail({ node, runGraph }: { node: UiWorkflowGraph["nodes"][number]; runGraph: RunGraphSnapshot | null }) {
  const chats = useMemo(() => runGraph ? [...buildAgentInputDialogue(runGraph, node.id), ...buildAgentDialogue(runGraph.events, node.id)] : [], [runGraph, node.id]);
  if (chats.length === 0) {
    const runNode = runGraph?.nodes.find((item) => item.workflowNodeId === node.id);
    const runError = asRecord(runGraph?.run.errorJson);
    const didNotRun = runGraph?.run.status === "failed" && (runNode?.status === "pending" || runNode?.status === "skipped");
    return <div className={`traceEmpty ${didNotRun ? "traceError" : ""}`}><IconCode size="extra-large" /><span>{didNotRun ? `This step did not run. ${String(runError.message ?? "The run failed before this step was scheduled.")}` : "No agent messages for this run yet."}</span></div>;
  }
  return (
    <div className="agentRunDetail">
      <AIChatDialogue
        chats={chats}
        align="leftAlign"
        mode="noBubble"
        roleConfig={{
          assistant: { name: node.name, color: "indigo" },
          user: { name: "Input", color: "blue" },
          system: { name: "Runtime", color: "grey" }
        }}
        dialogueRenderConfig={{
          renderDialogueAction: () => null,
          renderDialogueAvatar: ({ message }) => (
            <span className={`aiRuntimeAvatar ${message?.role ?? "assistant"}`}>
              {message?.role === "system" ? <IconServer /> : message?.role === "user" ? <IconUser /> : <IconCode />}
            </span>
          )
        }}
        renderDialogueContentItem={{
          function_call: (item) => <RuntimeCallBlock kind="tool" item={asRecord(item)} />,
          mcp_call: (item) => <RuntimeCallBlock kind="mcp" item={asRecord(item)} />
        }}
      />
    </div>
  );
}

function NodeExecutionDetail({ node, runGraph }: { node: UiWorkflowGraph["nodes"][number]; runGraph: RunGraphSnapshot | null }) {
  const executions = runGraph?.executions.filter((item) => item.workflowNodeId === node.id) ?? [];
  if (!runGraph || executions.length === 0) return <div className="traceEmpty"><span>No execution details for this step yet.</span></div>;
  return (
    <div className="nodeExecutionDetail">
      {[...executions].reverse().map((execution) => {
        const input = runGraph.packets.find((packet) => packet.id === execution.inputPacketId);
        const output = runGraph.packets.find((packet) => packet.id === execution.outputPacketId);
        return (
          <section key={execution.id} className="executionRecord">
            <header>
              <strong>Attempt {execution.attempt}</strong>
              <span className={`status ${statusClass(execution.status)}`}>{execution.status}</span>
              {execution.selectedOutlets?.map((outlet) => <span className="chip" key={outlet}>{outletLabel(outlet)}</span>)}
              <span className="mono executionContext">{execution.branchId ? `branch ${execution.branchId}` : `scope ${execution.scopeId}`}{execution.iteration !== undefined ? ` · iteration ${execution.iteration}` : ""}</span>
            </header>
            <div className="executionPayloads">
              <RuntimeValue label="Input packet" value={input?.valueJson} />
              <RuntimeValue label="Output packet" value={output?.valueJson ?? execution.outputJson} tone={execution.status === "failed" ? "error" : undefined} />
              <RuntimeValue label="State snapshot" value={{ before: execution.stateSnapshotId, after: execution.outputStateSnapshotId ?? execution.stateSnapshotId }} />
            </div>
          </section>
        );
      })}
    </div>
  );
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
          {kind === "mcp" ? <IconServer /> : <IconWrench />}
          <strong>{kind === "mcp" ? "MCP call" : "Tool call"}</strong>
        </span>
        <Tag size="small" color={failed ? "red" : item.status === "inProgress" ? "blue" : "green"} type="light">
          {String(item.status ?? "completed")}
        </Tag>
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
    <details className={`runtimeValue ${tone ?? ""}`}>
      <summary>{label}</summary>
      <pre>{formatRuntimeValue(value)}</pre>
    </details>
  );
}

function ShellNodeRunDetail({
  nodeId,
  events,
  runNode
}: {
  nodeId: string;
  events: RunEvent[];
  runNode?: RunGraphSnapshot["nodes"][number];
}) {
  const output = useMemo(() => collectShellOutput(events, nodeId), [events, nodeId]);
  return (
    <div className="shellRunDetail">
      <section className="terminalStream stdoutStream">
        <header><span><IconTerminal /> stdout</span><span className="mono">{output.stdout.length} chars</span></header>
        <pre>{output.stdout || "No stdout captured."}</pre>
      </section>
      <section className="terminalStream stderrStream">
        <header><span><IconTerminal /> stderr</span><span className="mono">{output.stderr.length} chars</span></header>
        <pre>{output.stderr || (runNode?.status === "running" ? "Waiting for stderr..." : "No stderr captured.")}</pre>
      </section>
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
      graph?.nodes.map<WorkflowFlowNode>((node) => ({
        id: node.id,
        type: "workflow",
        position: { x: node.x, y: node.y },
          selected: selectedNodeIdSet.has(node.id) || node.id === selectedNodeId,
          data: {
          nodeId: node.id,
          label: node.name,
          description: descriptionForNode(node),
          nodeType: node.type,
          status: statusForNode(node.type, terminalPendingStatus(runGraph, runNodes.get(node.id)?.status)),
          badges: badgesForNode(node, agents),
          outlets: outletsForNode(node, graph.edges),
          pendingSource,
          deletable: true,
          onDelete: onDeleteNode,
          onHandleClick
        }
      })) ?? [],
    [agents, graph, onDeleteNode, onHandleClick, pendingSource, runNodes, selectedNodeId, selectedNodeIdSet]
  );
  const edges = useMemo(
    () =>
      graph?.edges.map<WorkflowFlowEdge>((edge) => ({
        id: edge.id,
        source: edge.from,
        target: edge.to,
        sourceHandle: edge.outlet,
        animated: Boolean(runNodes.get(edge.from)?.status === "running"),
        label: edge.outlet && edge.outlet !== "default" ? edge.outlet : undefined,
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
      {data.deletable && (
        <button
          className="nodeDeleteBubble"
          title="Delete node"
          onClick={(event) => {
            event.stopPropagation();
            data.onDelete(data.nodeId);
          }}
        >
          ×
        </button>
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
      <div className="nodeHead">
        <span className={`glyph ${colorForType(data.nodeType)}`}>{symbolForType(data.nodeType)}</span>
        <div className="nodeTitle">
          <strong>{data.label}</strong>
          <span>{data.description}</span>
        </div>
        <span className={`nodeRunState status ${statusClass(data.status)}`}>{data.status ?? "ready"}</span>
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
  onSave,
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
  onSave: () => void;
  onValidate: () => void;
  onPublish: () => void;
  onExportDsl: () => void;
  onImportDsl: () => void;
}) {
  return (
    <>
      <div className="fieldStack">
        <label>
          Workflow name
          <input value={graph?.name ?? ""} onChange={(event) => onMeta({ name: event.target.value })} />
        </label>
        <label>
          Description
          <input value={workflow?.description ?? ""} onChange={(event) => onMeta({ description: event.target.value })} />
        </label>
      </div>

      <div className="panel">
        <div className="panelTitle">
          <strong>Promotion readiness</strong>
          <span className={`status ${validation?.ok === false ? "stop" : validation?.ok ? "pass" : "warn"}`}>{validation ? (validation.ok ? "pass" : "review") : "draft"}</span>
        </div>
        <div className="kv">
          <span>Nodes</span>
          <b>{graph?.nodes.length ?? 0}</b>
        </div>
        <div className="kv">
          <span>Edges</span>
          <b>{graph?.edges.length ?? 0}</b>
        </div>
        <div className="kv">
          <span>DSL version</span>
          <b>{workflow?.dslVersion ?? 1}</b>
        </div>
        {validation?.errors[0] && <p className="errorText">{validation.errors[0]}</p>}
        <div className="buttonGrid">
          <button onClick={onSave}>Save draft</button>
          <button onClick={onValidate}>Validate</button>
          <button className="primary" onClick={onPublish}>
            Publish
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="panelTitle">
          <strong>Workflow DSL</strong>
          <span className="chip">repository source</span>
        </div>
        <div className="buttonGrid">
          <button onClick={onExportDsl}>Export DSL</button>
          <button onClick={onImportDsl}>
            Import DSL
          </button>
        </div>
        <textarea className="jsonBox" value={dslText} readOnly placeholder="Export or import a repository DSL to preview its workflow metadata, version, and canvas layout." />
      </div>
    </>
  );
}

function RunFormDialog({
  workflowName,
  nodeName,
  schema,
  value,
  error,
  onChange,
  onSelectDirectory,
  onClose,
  onSubmit
}: {
  workflowName: string;
  nodeName: string;
  schema: JsonSchema;
  value: Record<string, JsonValue>;
  error: string;
  onChange: (value: Record<string, JsonValue>) => void;
  onSelectDirectory: (currentPath: string) => Promise<string>;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const properties = asRecord(schema.properties);
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const fields = Object.entries(properties);
  const complete = [...required].every((name) => value[name] !== undefined && value[name] !== "");
  const update = (name: string, next: JsonValue | undefined) => {
    const payload = { ...value };
    if (next === undefined || next === "") delete payload[name];
    else payload[name] = next;
    onChange(payload);
  };

  return (
    <div className="modalBlanket" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="runFormDialog" role="dialog" aria-modal="true" aria-labelledby="run-form-title">
        <header className="modalHeader">
          <div><h2 id="run-form-title">Run {nodeName}</h2><p>{workflowName} will start from this node.</p></div>
          <button className="iconButton" title="Close" aria-label="Close run form" onClick={onClose}><IconClose /></button>
        </header>
        <div className="runFormFields">
          {fields.length === 0 && <p className="runFormEmpty">This node does not require any input.</p>}
          {fields.map(([name, definition]) => (
            <RunFormField
              key={name}
              name={name}
              definition={asRecord(definition)}
              required={required.has(name)}
              value={value[name]}
              onChange={(next) => update(name, next)}
              onSelectDirectory={onSelectDirectory}
            />
          ))}
          {error && <div className="runFormError" role="alert">{error}</div>}
        </div>
        <footer className="modalActions">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!complete} onClick={onSubmit}>Start run</button>
        </footer>
      </section>
    </div>
  );
}

function RunFormField({
  name,
  definition,
  required,
  value,
  onChange,
  onSelectDirectory
}: {
  name: string;
  definition: Record<string, unknown>;
  required: boolean;
  value: JsonValue | undefined;
  onChange: (value: JsonValue | undefined) => void;
  onSelectDirectory: (currentPath: string) => Promise<string>;
}) {
  const type = String(definition.type ?? "string");
  const label = name;
  const description = typeof definition.description === "string" ? definition.description : "";
  const pathLike = type === "string" && /(path|directory|folder|workspace|repository|repo|cwd)/i.test(name);
  const choices = Array.isArray(definition.enum) ? definition.enum.filter(isJsonValue) : [];
  return (
    <div className="runFormField">
      <span className="runFieldLabel">{label}{required && <b aria-label="required">Required</b>}</span>
      {description && <small>{description}</small>}
      {choices.length ? (
        <select aria-label={label} value={value === undefined ? "" : String(value)} onChange={(event) => onChange(choices.find((item) => String(item) === event.target.value))}>
          <option value="" disabled>Select {label.toLowerCase()}</option>
          {choices.map((choice) => <option key={String(choice)} value={String(choice)}>{String(choice)}</option>)}
        </select>
      ) : type === "boolean" ? (
        <label className="checkLine"><input aria-label={label} type="checkbox" checked={Boolean(value)} onChange={(event) => onChange(event.target.checked)} />Enabled</label>
      ) : type === "number" || type === "integer" ? (
        <input aria-label={label} type="number" step={type === "integer" ? 1 : "any"} value={typeof value === "number" ? value : ""} onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))} />
      ) : type === "object" || type === "array" ? (
        <RunJsonInput value={value ?? (type === "array" ? [] : {})} onChange={onChange} />
      ) : pathLike ? (
        <span className="pathPicker">
          <input aria-label={label} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />
          <button type="button" className="iconButton" title="Select directory" aria-label={`Select ${label}`} onClick={() => void onSelectDirectory(typeof value === "string" ? value : "").then((path) => path && onChange(path))}><IconFolderOpen /></button>
        </span>
      ) : (
        <textarea aria-label={label} rows={name.toLowerCase().includes("task") || name.toLowerCase().includes("prompt") ? 4 : 2} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />
      )}
    </div>
  );
}

function RunJsonInput({ value, onChange }: { value: JsonValue; onChange: (value: JsonValue | undefined) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  return <><textarea className={`mono ${invalid ? "invalid" : ""}`} rows={5} value={text} onChange={(event) => {
    setText(event.target.value);
    try {
      const next = JSON.parse(event.target.value);
      if (!isJsonValue(next)) throw new Error("Value must be JSON.");
      setInvalid(false);
      onChange(next);
    } catch { setInvalid(true); }
  }} />{invalid && <small className="errorText">Enter valid JSON.</small>}</>;
}

function RunControlToast({
  run,
  selectedNodeId,
  canRun,
  onRun,
  onStep,
  onRetry,
  onStop
}: {
  run: RunRecord | undefined;
  selectedNodeId: string;
  canRun: boolean;
  onRun: () => void;
  onStep: () => void;
  onRetry: () => void;
  onStop: () => void;
}) {
  const isActive = run?.status === "running" || run?.status === "preparing" || run?.status === "waiting";
  return (
    <div className="runControlToast" aria-label="Run controls">
      <button className="controlButton primaryControl" title={canRun ? "Run from selected node" : "Select an Agent or Shell node"} onClick={onRun} disabled={!canRun}>
        Run
      </button>
      <button className="controlButton" title="Resume from selected node" onClick={onStep} disabled={!run || !selectedNodeId}>
        Step
      </button>
      <button className="controlButton" title="Retry selected node" onClick={onRetry} disabled={!run || !selectedNodeId}>
        Retry
      </button>
      <button className="controlButton stopControl" title="Stop current run" onClick={onStop} disabled={!isActive}>
        Stop
      </button>
      <span className={`status ${statusClass(run?.status)}`}>{run?.status ?? "idle"}</span>
    </div>
  );
}

function TraceRow({ event, runNodes }: { event: RunEvent; runNodes: RunGraphSnapshot["nodes"] }) {
  const node = runNodes.find((item) => item.workflowNodeId === event.nodeId);
  return (
    <tr>
      <td className="mono">{new Date(event.createdAt).toISOString().slice(14, 23)}</td>
      <td>
        <strong>{node?.name ?? event.nodeId ?? "Run"}</strong>
      </td>
      <td>
        <span className={`status ${statusClass(node?.status)}`}>{node?.status ?? event.type}</span>
      </td>
      <td>{event.type}</td>
      <td className="mono">{event.sequence}</td>
    </tr>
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
    inputSchema: { type: "object", properties: { command: { type: "string" }, args: { type: "array", items: { type: "string" } }, cwd: { type: "string" }, stdin: { type: "string" }, env: { type: "object" } }, required: ["command"], additionalProperties: true },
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

function readStoredTraceHeight() {
  const stored = Number(window.localStorage.getItem(traceHeightStorageKey));
  return clampTraceHeight(Number.isFinite(stored) && stored > 0 ? stored : defaultTraceHeight);
}

function traceHeightBounds() {
  return {
    min: minTraceHeight,
    max: Math.max(minTraceHeight, window.innerHeight - appHeaderHeight - minCanvasHeight)
  };
}

function clampTraceHeight(height: number) {
  const bounds = traceHeightBounds();
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(height)));
}

function descriptionForNode(node: UiWorkflowGraph["nodes"][number]) {
  if (node.type === "agent") return String((node.config.prompt as { template?: string } | undefined)?.template ?? "Task graph and tool plan").slice(0, 42);
  if (node.type === "shell") return "Execute scoped connector command";
  if (node.type === "if") return "Choose safe execution path";
  if (node.type === "approval") return "Human gate for side effects";
  if (node.type === "loop") return "Repeat while the condition is true";
  if (node.type === "parallel") return "Fan out independent work";
  return "Workflow card";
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

function labelForType(type: WorkflowNodeType) {
  if (type === "shell") return "shell";
  return type;
}

function symbolForType(type: WorkflowNodeType) {
  if (type === "shell") return ">";
  if (type === "if") return "?";
  if (type === "loop") return "↻";
  if (type === "parallel") return "∥";
  if (type === "approval") return "✓";
  return "▣";
}

function colorForType(type: WorkflowNodeType) {
  if (type === "shell") return "teal";
  if (type === "if" || type === "approval") return "orange";
  if (type === "loop") return "green";
  if (type === "parallel") return "blue";
  return "purple";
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

function statusClass(status?: string) {
  if (status === "succeeded" || status === "pass" || status === "validated" || status === "ready") return "pass";
  if (status === "running") return "running";
  if (status === "failed" || status === "canceled" || status === "gated") return "stop";
  if (status === "review" || status === "waiting") return "warn";
  return "ready";
}

function isRunnableNode(node: UiWorkflowGraph["nodes"][number] | undefined): node is UiWorkflowGraph["nodes"][number] {
  return node?.type === "agent" || node?.type === "shell";
}

function badgesForNode(node: UiWorkflowGraph["nodes"][number], agents: AgentDetection[]) {
  const config = node.config;
  if (node.type === "agent") {
    const profileId = String(config.agentProfileId ?? "");
    const profile = agents.find((agent) => agent.profile.id === profileId)?.profile;
    const skills = literalBindingValue(node, "/skills");
    const skillCount = Array.isArray(skills) ? skills.length : 0;
    const mcp = literalBindingValue(node, "/mcp");
    const mcpCount = mcp && typeof mcp === "object" && !Array.isArray(mcp) ? Object.keys(mcp).length : 0;
    const cwd = node.io.bindings.find((binding) => binding.target === "/cwd")?.value;
    const permissions = asRecord(config.permissions);
    return [
      profile?.name ?? (profileId || "agent"),
      permissions.access === "full" ? "full access" : "project only",
      `${skillCount} skill${skillCount === 1 ? "" : "s"}`,
      mcpCount ? `${mcpCount} MCP` : "MCP off",
      cwd ? "cwd set" : "cwd required"
    ];
  }
  if (node.type === "shell") {
    const shell = asRecord(config.shell);
    const command = node.io.bindings.find((binding) => binding.target === "/command")?.value;
    const permissions = asRecord(config.permissions);
    return [
      String(shell.kind ?? "direct"),
      command?.kind === "literal" ? String(command.value) : command?.kind ?? "command",
      permissions.requiresApproval ? "approval" : "auto"
    ];
  }
  if (node.type === "parallel") return [`max ${String(config.maxConcurrency ?? 2)}`, String(config.failPolicy ?? "waitAll")];
  if (node.type === "if") return ["logic", String(config.expression ?? "expression").slice(0, 18)];
  if (node.type === "loop") return [`max ${String(config.maxIterations ?? 1)}`];
  if (node.type === "join") return [`wait ${String(config.waitFor ?? "all")}`];
  if (node.type === "approval") return [`${Array.isArray(config.options) ? config.options.length : 2} options`, "human"];
  return [];
}

function literalBindingValue(node: UiWorkflowGraph["nodes"][number], target: string) {
  const value = node.io.bindings.find((binding) => binding.target === target)?.value;
  return value?.kind === "literal" ? value.value : undefined;
}

createRoot(document.getElementById("root")!).render(<App />);

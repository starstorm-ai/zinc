import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { AIChatDialogue, Tag } from "@douyinfe/semi-ui";
import { IconCode, IconFolderOpen, IconServer, IconTerminal, IconUser, IconWrench } from "@douyinfe/semi-icons";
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
  RunEvent,
  RunGraphSnapshot,
  RunRecord,
  UiWorkflowGraph,
  WorkflowNodeType,
  WorkflowRecord,
  WorkflowValidationResult,
  WorkflowVersionRecord
} from "../shared/types";
import { buildAgentDialogue, collectShellOutput, formatRuntimeValue } from "./run-trace-model";
import "./styles.css";

type AgentDetection = { profile: AgentProfile; installed: boolean; modes: string[] };
type WorkflowFlowNodeData = {
  nodeId: string;
  label: string;
  description: string;
  nodeType: WorkflowNodeType;
  status?: string;
  badges: string[];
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

const nodeTemplates: Array<{ type: WorkflowNodeType; name: string; description: string; config: Record<string, unknown> }> = [
  {
    type: "agent",
    name: "Agent node",
    description: "Define role, model, instructions",
    config: {
      agentProfileId: "",
      executionMode: "oneshot",
      prompt: { template: "Handle {{ inputs.task }}", system: "Prefer small, verified changes.", renderMode: "markdown" },
      context: { includeRepoSummary: true, includeGitDiff: true, includeChangedFiles: true, includePreviousNodeOutputs: [], includeArtifacts: [], maxContextBytes: 64000 },
      mcp: { enabled: false, servers: [], toolPolicy: { default: "deny", requireApprovalFor: ["write_file", "run_command"], deny: [] } },
      skills: { enabled: false, injectionMode: "prompt", skills: [] },
      result: { submission: "optional", maxBytes: 256000, allowRevisions: true, evidence: { artifacts: true, metrics: true, issues: true } },
      permissions: { readFiles: true, writeFiles: true, runShell: true, network: false, mcpTools: false, destructiveCommands: "ask" },
      budget: { timeoutSec: 1800, maxTurns: 12, maxToolCalls: 40, maxOutputBytes: 256000 },
      output: { captureStdout: true, captureStderr: true, stripAnsi: true, parseJson: false, expectedArtifacts: [] },
      workspace: { mode: "inherit", cleanBeforeRun: false },
      env: []
    }
  },
  {
    type: "shell",
    name: "Shell node",
    description: "Run a scoped command",
    config: {
      shell: { kind: "bash" },
      command: { mode: "argv", command: "node", args: ["--version"] },
      cwdStrategy: "workspaceRoot",
      env: [],
      output: { maxOutputBytes: 256000, stripAnsi: true, parseJson: false },
      success: { successExitCodes: [0] },
      permissions: { requiresApproval: false, destructiveCommands: "ask", network: false, writeFiles: false, gitWrite: false },
      artifacts: []
    }
  },
  { type: "parallel", name: "Parallel node", description: "Fan out and merge", config: { maxConcurrency: 2, failPolicy: "waitAll", joinId: "" } },
  { type: "join", name: "Join node", description: "Wait for branches", config: { mode: "parallel", waitFor: "all", gatewayId: "" } },
  { type: "if", name: "If node", description: "Route by condition", config: { expression: "nodes.verify.verificationStatus == 'passed'" } },
  { type: "loop", name: "Loop node", description: "Retry until condition", config: { condition: "nodes.verify.verificationStatus == 'failed'", maxIterations: 3 } },
  { type: "approval", name: "Approval node", description: "Pause for decision", config: { message: "Approve this step?", options: ["approved", "rejected"] } },
  {
    type: "verify",
    name: "Verify node",
    description: "Assert output quality",
    config: {
      shell: { kind: "bash" },
      command: { mode: "argv", command: "node", args: ["--version"] },
      cwdStrategy: "workspaceRoot",
      output: { maxOutputBytes: 256000, stripAnsi: true },
      success: { successExitCodes: [0], verificationStatus: "passed" },
      permissions: { requiresApproval: false, destructiveCommands: "ask", network: false, writeFiles: false, gitWrite: false }
    }
  },
  { type: "report", name: "Report node", description: "Write final artifact", config: { title: "Run Summary" } }
];

function App() {
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [graph, setGraph] = useState<UiWorkflowGraph | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState("");
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState("");
  const [validation, setValidation] = useState<WorkflowValidationResult | null>(null);
  const [versions, setVersions] = useState<WorkflowVersionRecord[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [runGraph, setRunGraph] = useState<RunGraphSnapshot | null>(null);
  const [agents, setAgents] = useState<AgentDetection[]>([]);
  const [task, setTask] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [exportText, setExportText] = useState("");
  const [dslText, setDslText] = useState("");
  const [traceHeight, setTraceHeight] = useState(readStoredTraceHeight);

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
    setRepoPath(String(fresh.draftGraphJson.inputs.repoPath?.default ?? ""));
    setVersions((await window.anyHarness.listWorkflowVersions(fresh.id)) as WorkflowVersionRecord[]);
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
    setVersions((await window.anyHarness.listWorkflowVersions(graph.id)) as WorkflowVersionRecord[]);
    await loadWorkflows(graph.id);
  }

  async function startRun() {
    if (!selectedWorkflowId) return;
    await saveDraft();
    const run = (await window.anyHarness.createAndStartRun({ workflowId: selectedWorkflowId, inputJson: { task, repoPath } })) as RunRecord;
    setSelectedRunId(run.id);
    await loadRuns();
    await refreshRunState(run.id);
  }

  async function selectRepoDirectory() {
    const selected = await window.anyHarness.selectDirectory(repoPath);
    if (selected) setRepoPath(selected);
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

  async function exportWorkflow() {
    if (!selectedWorkflowId) return;
    const file = await window.anyHarness.exportWorkflow(selectedWorkflowId);
    setExportText(JSON.stringify(file, null, 2));
  }

  function exportDraftDsl() {
    if (!graph) return;
    const dsl = buildDraftDsl(graph);
    setDslText(JSON.stringify(dsl, null, 2));
  }

  async function importWorkflow() {
    if (!exportText.trim()) return;
    const imported = (await window.anyHarness.importWorkflow(JSON.parse(exportText))) as WorkflowRecord;
    setExportText("");
    await loadWorkflows(imported.id);
  }

  function updateWorkflowMeta(patch: { name?: string; description?: string }) {
    if (!graph || !selectedWorkflow) return;
    if (patch.name !== undefined) setGraph({ ...graph, name: patch.name });
    void window.anyHarness.renameWorkflow(selectedWorkflow.id, patch).then((updated: WorkflowRecord) => {
      setWorkflows((rows) => rows.map((item) => (item.id === updated.id ? updated : item)));
    });
  }

  function addWorkflowNode(template: (typeof nodeTemplates)[number]) {
    if (!graph) return;
    const id = `${template.type}_${Date.now().toString(36)}`;
    const column = graph.nodes.length % 3;
    const row = Math.floor(graph.nodes.length / 3);
    const node = {
      id,
      type: template.type,
      name: template.name,
      config: structuredClone(template.config),
      x: 72 + column * 292,
      y: 108 + row * 176
    };
    setGraph({ ...graph, nodes: [...graph.nodes, node] });
    setSelectedNodeId(id);
    setSelectedNodeIds([id]);
    setSelectedEdgeId("");
  }

  function deleteNodeById(nodeId: string) {
    if (!graph) return;
    const node = graph.nodes.find((item) => item.id === nodeId);
    if (!node || node.type === "start") return;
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
    if (!graph || !selectedNode) return;
    setGraph({ ...graph, nodes: graph.nodes.map((node) => (node.id === selectedNode.id ? { ...node, ...patch } : node)) });
  }

  function updateSelectedNodeConfig(patch: Record<string, unknown>) {
    if (!selectedNode) return;
    updateSelectedNode({ config: { ...selectedNode.config, ...patch } });
  }

  function updateSelectedEdgeOutlet(outlet: string) {
    if (!graph || !selectedEdge) return;
    setGraph({ ...graph, edges: graph.edges.map((edge) => (edge.id === selectedEdge.id ? { ...edge, outlet: outlet || undefined } : edge)) });
  }

  return (
    <main className="app">
      <header className="topbar">
        <div className="brand">
          <div className="mark">A</div>
          <strong>any harness</strong>
        </div>
      </header>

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
            onRun={startRun}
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
              <button key={template.type} className="dockButton" onClick={() => addWorkflowNode(template)}>
                <span className={`glyph ${colorForType(template.type)}`}>{symbolForType(template.type)}</span>
                <strong>{labelForType(template.type)}</strong>
              </button>
            ))}
          </div>
        </section>

        <aside className="inspectorPanel" aria-label="Node inspector">
          <div className="sectionHead">
            <h2>{selectedNode?.name ?? selectedWorkflow?.name ?? "Workflow"}</h2>
            <span className={`status ${validation ? (validation.ok ? "pass" : "stop") : "ready"}`}>{validation ? (validation.ok ? "valid" : "needs review") : "not validated"}</span>
          </div>

          {selectedNode ? (
            <NodeInspector
              node={selectedNode}
              graph={graph}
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
                  <option value="true">true</option>
                  <option value="false">false</option>
                  <option value="loop">loop</option>
                  <option value="done">done</option>
                </select>
              </label>
            </div>
          ) : (
            <WorkflowInspector
              workflow={selectedWorkflow}
              graph={graph}
              task={task}
              repoPath={repoPath}
              versions={versions}
              validation={validation}
              exportText={exportText}
              dslText={dslText}
              onTask={setTask}
              onRepoPath={setRepoPath}
              onSelectRepoPath={selectRepoDirectory}
              onMeta={updateWorkflowMeta}
              onSave={saveDraft}
              onValidate={validateDraft}
              onPublish={publishDraft}
              onExport={exportWorkflow}
              onExportDsl={exportDraftDsl}
              onImport={importWorkflow}
              onExportText={setExportText}
              onDslText={setDslText}
            />
          )}
        </aside>

        <RunTracePanel
          selectedNode={selectedNode}
          runGraph={runGraph}
          selectedRunId={selectedRunId}
          traceRows={traceRows}
          runNodes={runNodes}
          height={traceHeight}
          onHeightChange={setTraceHeight}
          onExport={() => setExportText(JSON.stringify(runGraph ?? {}, null, 2))}
        />
      </section>
    </main>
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
  onExport
}: {
  selectedNode?: UiWorkflowGraph["nodes"][number];
  runGraph: RunGraphSnapshot | null;
  selectedRunId: string;
  traceRows: RunEvent[];
  runNodes: RunGraphSnapshot["nodes"];
  height: number;
  onHeightChange: (height: number) => void;
  onExport: () => void;
}) {
  const isAgent = selectedNode?.type === "agent";
  const isShell = selectedNode?.type === "shell" || selectedNode?.type === "verify";
  const runNode = selectedNode ? runNodes.find((node) => node.workflowNodeId === selectedNode.id) : undefined;
  const title = isAgent ? selectedNode?.name ?? "Agent messages" : isShell ? selectedNode?.name ?? "Shell output" : "Run trace";

  return (
    <section className="trace" aria-label={isAgent ? "Agent messages" : isShell ? "Shell output" : "Run trace"}>
      <TraceResizeHandle height={height} onHeightChange={onHeightChange} />
      <div className="traceHead">
        <div className="sectionHead compact traceTitle">
          {isAgent ? <IconCode /> : isShell ? <IconTerminal /> : null}
          <h2>{title}</h2>
          {isAgent && <Tag size="small" color="indigo" type="light">Agent</Tag>}
          {isShell && <Tag size="small" color="teal" type="light">{selectedNode?.type === "verify" ? "Verify" : "Shell"}</Tag>}
          {selectedRunId ? <span className="chip mono">{selectedRunId}</span> : <span className="chip">No run selected</span>}
          {runNode && <span className={`status ${statusClass(runNode.status)}`}>{runNode.status}</span>}
        </div>
        <div className="toolbarGroup">
          <button onClick={onExport}>Export JSON</button>
        </div>
      </div>

      {isAgent && selectedNode ? (
        <AgentNodeRunDetail node={selectedNode} events={runGraph?.events ?? []} />
      ) : isShell && selectedNode ? (
        <ShellNodeRunDetail nodeId={selectedNode.id} events={runGraph?.events ?? []} runNode={runNode} />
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

function AgentNodeRunDetail({ node, events }: { node: UiWorkflowGraph["nodes"][number]; events: RunEvent[] }) {
  const chats = useMemo(() => buildAgentDialogue(events, node.id), [events, node.id]);
  if (chats.length === 0) {
    return <div className="traceEmpty"><IconCode size="extra-large" /><span>No agent messages for this run yet.</span></div>;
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
          status: statusForNode(node.type, runNodes.get(node.id)?.status),
          badges: badgesForNode(node, agents),
          pendingSource,
          deletable: node.type !== "start",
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
          .filter((node) => !removed.has(node.id) || node.type === "start")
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
        edges: changed.map((edge) => ({ id: edge.id, from: edge.source, to: edge.target, outlet: typeof edge.sourceHandle === "string" ? edge.sourceHandle : undefined }))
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
  const outlets = data.nodeType === "if" ? ["true", "false"] : data.nodeType === "loop" ? ["loop", "done"] : ["default"];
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
      </div>
      <div className="nodeMeta">
        <span className={`nodeBubble status ${statusClass(data.status)}`}>{data.status ?? "ready"}</span>
        {data.badges.map((badge) => (
          <span key={badge} className="nodeBubble">
            {badge}
          </span>
        ))}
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
          onClick={(event) => {
            event.stopPropagation();
            data.onHandleClick({ nodeId: data.nodeId, handleId: outlet, handleType: "source" });
          }}
        />
      ))}
    </div>
  );
}

function NodeInspector({
  node,
  graph,
  agents,
  onPatch,
  onConfigPatch
}: {
  node: UiWorkflowGraph["nodes"][number];
  graph: UiWorkflowGraph | null;
  agents: AgentDetection[];
  onPatch: (patch: Partial<UiWorkflowGraph["nodes"][number]>) => void;
  onConfigPatch: (patch: Record<string, unknown>) => void;
}) {
  const config = node.config;
  const prompt = asRecord(config.prompt);
  const context = asRecord(config.context);
  const mcp = asRecord(config.mcp);
  const skills = asRecord(config.skills);
  const result = asRecord(config.result);
  const resultEvidence = asRecord(result.evidence);
  const permissions = asRecord(config.permissions);
  const budget = asRecord(config.budget);
  const output = asRecord(config.output);
  const workspace = asRecord(config.workspace);
  const command = asRecord(config.command);
  const shell = asRecord(config.shell);
  const success = asRecord(config.success);
  return (
    <>
      <div className="fieldStack">
        <label>
          Node type
          <select value={node.type} disabled={node.type === "start"} onChange={(event) => onPatch({ type: event.target.value as WorkflowNodeType })}>
            {node.type === "start" && <option value="start">Start trigger</option>}
            {nodeTemplates.map((item) => (
              <option key={item.type} value={item.type}>
                {labelForType(item.type)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name
          <input value={node.name} onChange={(event) => onPatch({ name: event.target.value })} />
        </label>
        <label>
          Timeout
          <input value={String(node.timeoutSec ?? "")} onChange={(event) => onPatch({ timeoutSec: Number(event.target.value) || undefined })} />
        </label>
      </div>

      {node.type === "start" && (
        <div className="panel">
          <div className="panelTitle">
            <strong>Trigger</strong>
            <span className="chip">entry</span>
          </div>
          <label>
            Mode
            <input value={String(node.config.mode ?? "manual")} onChange={(event) => onConfigPatch({ mode: event.target.value })} />
          </label>
        </div>
      )}

      {node.type === "agent" && (
        <>
          <div className="panel">
            <div className="panelTitle">
              <strong>Agent runtime</strong>
              <span className="chip">{String(config.executionMode ?? "oneshot")}</span>
            </div>
            <label>
              Agent profile
              <select value={String(config.agentProfileId ?? "")} onChange={(event) => onConfigPatch({ agentProfileId: event.target.value })}>
                <option value="" disabled>Select agent profile</option>
                {agents.map((agent) => (
                  <option key={agent.profile.id} value={agent.profile.id}>
                    {agent.profile.name}{agent.installed ? "" : " (unavailable)"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Execution mode
              <select value={String(config.executionMode ?? "oneshot")} onChange={(event) => onConfigPatch({ executionMode: event.target.value })}>
                <option value="oneshot">oneshot</option>
                <option value="interactive">interactive</option>
              </select>
            </label>
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>Prompt</strong>
              <span className="chip">{String(prompt.renderMode ?? "markdown")}</span>
            </div>
            <label>
              Objective template
              <textarea value={String(prompt.template ?? "")} onChange={(event) => onConfigPatch({ prompt: { ...prompt, template: event.target.value } })} />
            </label>
            <label>
              System instructions
              <textarea value={String(prompt.system ?? "")} onChange={(event) => onConfigPatch({ prompt: { ...prompt, system: event.target.value } })} />
            </label>
            <label>
              Render mode
              <select value={String(prompt.renderMode ?? "markdown")} onChange={(event) => onConfigPatch({ prompt: { ...prompt, renderMode: event.target.value } })}>
                <option value="plain">plain</option>
                <option value="markdown">markdown</option>
                <option value="xml">xml</option>
              </select>
            </label>
            <JsonField label="Attachments JSON" value={prompt.attachments ?? []} onChange={(value) => onConfigPatch({ prompt: { ...prompt, attachments: value } })} />
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>Context</strong>
              <span className="chip">{String(context.maxContextBytes ?? 64000)} bytes</span>
            </div>
            <div className="checkGrid">
              <ToggleField label="Repo summary" value={Boolean(context.includeRepoSummary)} onChange={(value) => onConfigPatch({ context: { ...context, includeRepoSummary: value } })} />
              <ToggleField label="Git diff" value={Boolean(context.includeGitDiff)} onChange={(value) => onConfigPatch({ context: { ...context, includeGitDiff: value } })} />
              <ToggleField label="Changed files" value={Boolean(context.includeChangedFiles)} onChange={(value) => onConfigPatch({ context: { ...context, includeChangedFiles: value } })} />
            </div>
            <label>
              Previous node outputs
              <input value={toCsv(context.includePreviousNodeOutputs)} onChange={(event) => onConfigPatch({ context: { ...context, includePreviousNodeOutputs: fromCsv(event.target.value) } })} />
            </label>
            <label>
              Artifact refs
              <input value={toCsv(context.includeArtifacts)} onChange={(event) => onConfigPatch({ context: { ...context, includeArtifacts: fromCsv(event.target.value) } })} />
            </label>
            <NumberField label="Max context bytes" value={context.maxContextBytes} onChange={(value) => onConfigPatch({ context: { ...context, maxContextBytes: value } })} />
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>MCP</strong>
              <span className={`status ${mcp.enabled ? "pass" : "ready"}`}>{mcp.enabled ? "enabled" : "off"}</span>
            </div>
            <ToggleField label="Enable MCP" value={Boolean(mcp.enabled)} onChange={(value) => onConfigPatch({ mcp: { ...mcp, enabled: value } })} />
            <JsonField label="Servers JSON" value={mcp.servers ?? []} onChange={(value) => onConfigPatch({ mcp: { ...mcp, servers: value } })} />
            <JsonField label="Tool policy JSON" value={mcp.toolPolicy ?? { default: "deny" }} onChange={(value) => onConfigPatch({ mcp: { ...mcp, toolPolicy: value } })} />
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>Skills</strong>
              <span className={`status ${skills.enabled ? "pass" : "ready"}`}>{skills.enabled ? "enabled" : "off"}</span>
            </div>
            <ToggleField label="Enable skills" value={Boolean(skills.enabled)} onChange={(value) => onConfigPatch({ skills: { ...skills, enabled: value } })} />
            <label>
              Injection mode
              <select value={String(skills.injectionMode ?? "prompt")} onChange={(event) => onConfigPatch({ skills: { ...skills, injectionMode: event.target.value } })}>
                <option value="prompt">prompt</option>
                <option value="filesystem">filesystem</option>
                <option value="agentNative">agentNative</option>
              </select>
            </label>
            <JsonField label="Skills JSON" value={skills.skills ?? []} onChange={(value) => onConfigPatch({ skills: { ...skills, skills: value } })} />
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>Structured result</strong>
              <span className={`status ${result.submission === "required" ? "pass" : "ready"}`}>{String(result.submission ?? "optional")}</span>
            </div>
            <label>
              Submission
              <select value={String(result.submission ?? "optional")} onChange={(event) => onConfigPatch({ result: { ...result, submission: event.target.value } })}>
                <option value="disabled">disabled</option>
                <option value="optional">optional</option>
                <option value="required">required</option>
              </select>
            </label>
            <NumberField label="Max bytes" value={result.maxBytes ?? 256000} onChange={(value) => onConfigPatch({ result: { ...result, maxBytes: value ?? 256000 } })} />
            <div className="checkGrid">
              <ToggleField label="Revisions" value={Boolean(result.allowRevisions ?? true)} onChange={(value) => onConfigPatch({ result: { ...result, allowRevisions: value } })} />
              <ToggleField label="Artifacts" value={Boolean(resultEvidence.artifacts ?? true)} onChange={(value) => onConfigPatch({ result: { ...result, evidence: { ...resultEvidence, artifacts: value } } })} />
              <ToggleField label="Metrics" value={Boolean(resultEvidence.metrics ?? true)} onChange={(value) => onConfigPatch({ result: { ...result, evidence: { ...resultEvidence, metrics: value } } })} />
              <ToggleField label="Issues" value={Boolean(resultEvidence.issues ?? true)} onChange={(value) => onConfigPatch({ result: { ...result, evidence: { ...resultEvidence, issues: value } } })} />
            </div>
            <JsonField label="Output JSON Schema" value={result.outputSchema ?? { type: "object" }} onChange={(value) => onConfigPatch({ result: { ...result, outputSchema: value } })} />
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>Permissions</strong>
              <span className="chip">{String(permissions.destructiveCommands ?? "ask")}</span>
            </div>
            <div className="checkGrid">
              <ToggleField label="Read files" value={Boolean(permissions.readFiles ?? true)} onChange={(value) => onConfigPatch({ permissions: { ...permissions, readFiles: value } })} />
              <ToggleField label="Write files" value={Boolean(permissions.writeFiles ?? true)} onChange={(value) => onConfigPatch({ permissions: { ...permissions, writeFiles: value } })} />
              <ToggleField label="Run shell" value={Boolean(permissions.runShell ?? true)} onChange={(value) => onConfigPatch({ permissions: { ...permissions, runShell: value } })} />
              <ToggleField label="Network" value={Boolean(permissions.network)} onChange={(value) => onConfigPatch({ permissions: { ...permissions, network: value } })} />
              <ToggleField label="MCP tools" value={Boolean(permissions.mcpTools)} onChange={(value) => onConfigPatch({ permissions: { ...permissions, mcpTools: value } })} />
            </div>
            <label>
              Destructive commands
              <select value={String(permissions.destructiveCommands ?? "ask")} onChange={(event) => onConfigPatch({ permissions: { ...permissions, destructiveCommands: event.target.value } })}>
                <option value="deny">deny</option>
                <option value="ask">ask</option>
                <option value="allow">allow</option>
              </select>
            </label>
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>Budget and output</strong>
              <span className="chip">{String(budget.timeoutSec ?? node.timeoutSec ?? "default")} sec</span>
            </div>
            <div className="inlineFields">
              <NumberField label="Max turns" value={budget.maxTurns} onChange={(value) => onConfigPatch({ budget: { ...budget, maxTurns: value } })} />
              <NumberField label="Max tool calls" value={budget.maxToolCalls} onChange={(value) => onConfigPatch({ budget: { ...budget, maxToolCalls: value } })} />
            </div>
            <div className="inlineFields">
              <NumberField label="Max cost USD" value={budget.maxCostUsd} onChange={(value) => onConfigPatch({ budget: { ...budget, maxCostUsd: value } })} />
              <NumberField label="Max output bytes" value={budget.maxOutputBytes} onChange={(value) => onConfigPatch({ budget: { ...budget, maxOutputBytes: value }, output: { ...output, maxOutputBytes: value } })} />
            </div>
            <div className="checkGrid">
              <ToggleField label="Stdout" value={Boolean(output.captureStdout ?? true)} onChange={(value) => onConfigPatch({ output: { ...output, captureStdout: value } })} />
              <ToggleField label="Stderr" value={Boolean(output.captureStderr ?? true)} onChange={(value) => onConfigPatch({ output: { ...output, captureStderr: value } })} />
              <ToggleField label="Strip ANSI" value={Boolean(output.stripAnsi ?? true)} onChange={(value) => onConfigPatch({ output: { ...output, stripAnsi: value } })} />
              <ToggleField label="Parse JSON" value={Boolean(output.parseJson)} onChange={(value) => onConfigPatch({ output: { ...output, parseJson: value } })} />
            </div>
            <JsonField label="Expected artifacts JSON" value={output.expectedArtifacts ?? []} onChange={(value) => onConfigPatch({ output: { ...output, expectedArtifacts: value } })} />
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>Workspace and env</strong>
              <span className="chip">{String(workspace.mode ?? "inherit")}</span>
            </div>
            <label>
              Workspace mode
              <select value={String(workspace.mode ?? "inherit")} onChange={(event) => onConfigPatch({ workspace: { ...workspace, mode: event.target.value } })}>
                <option value="inherit">inherit</option>
                <option value="isolatedPerRun">isolatedPerRun</option>
                <option value="isolatedPerBranch">isolatedPerBranch</option>
                <option value="custom">custom</option>
              </select>
            </label>
            <label>
              Branch id
              <input value={String(workspace.branchId ?? "")} onChange={(event) => onConfigPatch({ workspace: { ...workspace, branchId: event.target.value } })} />
            </label>
            <ToggleField label="Clean before run" value={Boolean(workspace.cleanBeforeRun)} onChange={(value) => onConfigPatch({ workspace: { ...workspace, cleanBeforeRun: value } })} />
            <JsonField label="Env JSON" value={config.env ?? []} onChange={(value) => onConfigPatch({ env: value })} />
          </div>
        </>
      )}

      {(node.type === "shell" || node.type === "verify") && (
        <>
          <div className="panel">
            <div className="panelTitle">
              <strong>{node.type === "verify" ? "Verification command" : "Shell command"}</strong>
              <span className="chip">{String(shell.kind ?? "bash")}</span>
            </div>
            <div className="inlineFields">
              <label>
                Shell
                <select value={String(shell.kind ?? "bash")} onChange={(event) => onConfigPatch({ shell: { ...shell, kind: event.target.value } })}>
                  <option value="bash">bash</option>
                  <option value="powershell">powershell</option>
                  <option value="pwsh">pwsh</option>
                  <option value="cmd">cmd</option>
                  <option value="git-bash">git-bash</option>
                  <option value="wsl">wsl</option>
                  <option value="custom">custom</option>
                </select>
              </label>
              <label>
                Mode
                <select value={String(command.mode ?? "argv")} onChange={(event) => onConfigPatch({ command: { ...command, mode: event.target.value } })}>
                  <option value="argv">argv</option>
                  <option value="script">script</option>
                </select>
              </label>
            </div>
            {String(command.mode ?? "argv") === "script" ? (
              <label>
                Script
                <textarea value={String(command.script ?? "")} onChange={(event) => onConfigPatch({ command: { ...command, script: event.target.value } })} />
              </label>
            ) : (
              <>
                <label>
                  Command
                  <input value={String(command.command ?? "")} onChange={(event) => onConfigPatch({ command: { ...command, command: event.target.value } })} />
                </label>
                <label>
                  Args
                  <input value={toCsv(command.args)} onChange={(event) => onConfigPatch({ command: { ...command, args: fromCsv(event.target.value) } })} />
                </label>
              </>
            )}
            <label>
              CWD strategy
              <select value={String(config.cwdStrategy ?? "workspaceRoot")} onChange={(event) => onConfigPatch({ cwdStrategy: event.target.value })}>
                <option value="workspaceRoot">workspaceRoot</option>
                <option value="repoRoot">repoRoot</option>
                <option value="nodeWorkspace">nodeWorkspace</option>
                <option value="custom">custom</option>
              </select>
            </label>
            {String(config.cwdStrategy ?? "workspaceRoot") === "custom" && (
              <label>
                Custom CWD
                <input value={String(asRecord(config.cwd).path ?? "")} onChange={(event) => onConfigPatch({ cwd: { ...asRecord(config.cwd), strategy: "custom", path: event.target.value } })} />
              </label>
            )}
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>Output and success</strong>
              <span className="chip">{String(output.maxOutputBytes ?? 256000)} bytes</span>
            </div>
            <NumberField label="Max output bytes" value={output.maxOutputBytes} onChange={(value) => onConfigPatch({ output: { ...output, maxOutputBytes: value } })} />
            <div className="checkGrid">
              <ToggleField label="Strip ANSI" value={Boolean(output.stripAnsi ?? true)} onChange={(value) => onConfigPatch({ output: { ...output, stripAnsi: value } })} />
              <ToggleField label="Parse JSON" value={Boolean(output.parseJson)} onChange={(value) => onConfigPatch({ output: { ...output, parseJson: value } })} />
            </div>
            <label>
              Success exit codes
              <input value={toCsv(success.successExitCodes ?? [0])} onChange={(event) => onConfigPatch({ success: { ...success, successExitCodes: fromCsv(event.target.value).map(Number).filter((value) => !Number.isNaN(value)) } })} />
            </label>
          </div>

          <div className="panel">
            <div className="panelTitle">
              <strong>Shell permissions</strong>
              <span className="chip">{String(permissions.destructiveCommands ?? "ask")}</span>
            </div>
            <div className="checkGrid">
              <ToggleField label="Requires approval" value={Boolean(permissions.requiresApproval)} onChange={(value) => onConfigPatch({ permissions: { ...permissions, requiresApproval: value } })} />
              <ToggleField label="Network" value={Boolean(permissions.network)} onChange={(value) => onConfigPatch({ permissions: { ...permissions, network: value } })} />
              <ToggleField label="Write files" value={Boolean(permissions.writeFiles)} onChange={(value) => onConfigPatch({ permissions: { ...permissions, writeFiles: value } })} />
              <ToggleField label="Git write" value={Boolean(permissions.gitWrite)} onChange={(value) => onConfigPatch({ permissions: { ...permissions, gitWrite: value } })} />
            </div>
            <label>
              Destructive commands
              <select value={String(permissions.destructiveCommands ?? "ask")} onChange={(event) => onConfigPatch({ permissions: { ...permissions, destructiveCommands: event.target.value } })}>
                <option value="deny">deny</option>
                <option value="ask">ask</option>
                <option value="allow">allow</option>
              </select>
            </label>
            <JsonField label="Env JSON" value={config.env ?? []} onChange={(value) => onConfigPatch({ env: value })} />
            <JsonField label="Artifacts JSON" value={config.artifacts ?? []} onChange={(value) => onConfigPatch({ artifacts: value })} />
          </div>
        </>
      )}

      {node.type === "if" && (
        <label className="panel">
          Expression
          <input value={String(node.config.expression ?? "")} onChange={(event) => onConfigPatch({ expression: event.target.value })} />
        </label>
      )}

      {node.type === "loop" && (
        <div className="panel">
          <label>
            Condition
            <input value={String(node.config.condition ?? "")} onChange={(event) => onConfigPatch({ condition: event.target.value })} />
          </label>
          <label>
            Max iterations
            <input value={String(node.config.maxIterations ?? 3)} onChange={(event) => onConfigPatch({ maxIterations: Number(event.target.value) || 1 })} />
          </label>
          <label>
            On limit
            <select value={String(node.config.onLimit ?? "fail")} onChange={(event) => onConfigPatch({ onLimit: event.target.value })}>
              <option value="fail">fail</option>
              <option value="done">done</option>
            </select>
          </label>
        </div>
      )}

      {node.type === "parallel" && (
        <div className="panel">
          <NumberField label="Max concurrency" value={config.maxConcurrency ?? 2} onChange={(value) => onConfigPatch({ maxConcurrency: value || 1 })} />
          <label>
            Join node
            <select value={String(config.joinId ?? "")} onChange={(event) => onConfigPatch({ joinId: event.target.value })}>
              <option value="">Select join</option>
              {(graph?.nodes ?? []).filter((candidate) => candidate.type === "join").map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
            </select>
          </label>
          <label>
            Fail policy
            <select value={String(config.failPolicy ?? "waitAll")} onChange={(event) => onConfigPatch({ failPolicy: event.target.value })}>
              <option value="waitAll">waitAll</option>
              <option value="failFast">failFast</option>
              <option value="continueOnError">continueOnError</option>
            </select>
          </label>
        </div>
      )}

      {node.type === "join" && (
        <div className="panel">
          <div className="panelTitle">
            <strong>Join strategy</strong>
            <span className="chip">{String(config.waitFor ?? "all")}</span>
          </div>
          <label>
            Mode
            <select value={String(config.mode ?? "parallel")} onChange={(event) => onConfigPatch({ mode: event.target.value })}>
              <option value="parallel">parallel</option>
              <option value="exclusive">exclusive</option>
            </select>
          </label>
          <label>
            Wait for
            <select value={String(config.waitFor ?? "all")} onChange={(event) => onConfigPatch({ waitFor: event.target.value })}>
              <option value="all">all</option>
              <option value="any">any</option>
            </select>
          </label>
          <label>
            Parallel gateway
            <select value={String(config.gatewayId ?? "")} onChange={(event) => onConfigPatch({ gatewayId: event.target.value })}>
              <option value="">Select parallel</option>
              {(graph?.nodes ?? []).filter((candidate) => candidate.type === "parallel" || candidate.type === "if").map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
            </select>
          </label>
        </div>
      )}

      {node.type === "approval" && (
        <div className="panel">
          <label>
            Message
            <input value={String(config.message ?? "")} onChange={(event) => onConfigPatch({ message: event.target.value })} />
          </label>
          <label>
            Options
            <input value={toCsv(config.options ?? ["approved", "rejected"])} onChange={(event) => onConfigPatch({ options: fromCsv(event.target.value) })} />
          </label>
        </div>
      )}

      {node.type === "report" && (
        <div className="panel">
          <label>
            Title
            <input value={String(config.title ?? "")} onChange={(event) => onConfigPatch({ title: event.target.value })} />
          </label>
          <label>
            Format
            <select value={String(config.format ?? "markdown")} onChange={(event) => onConfigPatch({ format: event.target.value })}>
              <option value="markdown">markdown</option>
              <option value="json">json</option>
              <option value="text">text</option>
            </select>
          </label>
        </div>
      )}

    </>
  );
}

function ToggleField({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="toggleField">
      <input type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: unknown; onChange: (value: number | undefined) => void }) {
  return (
    <label>
      {label}
      <input value={value === undefined || value === null ? "" : String(value)} onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))} />
    </label>
  );
}

function JsonField({ label, value, onChange }: { label: string; value: unknown; onChange: (value: unknown) => void }) {
  const [draft, setDraft] = useState(() => JSON.stringify(value, null, 2));
  const [error, setError] = useState("");
  useEffect(() => {
    setDraft(JSON.stringify(value, null, 2));
    setError("");
  }, [value]);
  return (
    <label>
      {label}
      <textarea
        className={`jsonBox compactJson ${error ? "invalid" : ""}`}
        value={draft}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          try {
            onChange(JSON.parse(next || "null"));
            setError("");
          } catch (parseError) {
            setError(parseError instanceof Error ? parseError.message : "Invalid JSON");
          }
        }}
      />
      {error && <span className="errorText">{error}</span>}
    </label>
  );
}

function WorkflowInspector({
  workflow,
  graph,
  task,
  repoPath,
  versions,
  validation,
  exportText,
  dslText,
  onTask,
  onRepoPath,
  onSelectRepoPath,
  onMeta,
  onSave,
  onValidate,
  onPublish,
  onExport,
  onExportDsl,
  onImport,
  onExportText,
  onDslText
}: {
  workflow: WorkflowRecord | undefined;
  graph: UiWorkflowGraph | null;
  task: string;
  repoPath: string;
  versions: WorkflowVersionRecord[];
  validation: WorkflowValidationResult | null;
  exportText: string;
  dslText: string;
  onTask: (value: string) => void;
  onRepoPath: (value: string) => void;
  onSelectRepoPath: () => void;
  onMeta: (patch: { name?: string; description?: string }) => void;
  onSave: () => void;
  onValidate: () => void;
  onPublish: () => void;
  onExport: () => void;
  onExportDsl: () => void;
  onImport: () => void;
  onExportText: (value: string) => void;
  onDslText: (value: string) => void;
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
        <label>
          Task input
          <input value={task} onChange={(event) => onTask(event.target.value)} />
        </label>
        <label>
          Repo path
          <span className="pathPicker">
            <input value={repoPath} onChange={(event) => onRepoPath(event.target.value)} />
            <button type="button" className="iconButton" title="Select project directory" aria-label="Select project directory" onClick={onSelectRepoPath}>
              <IconFolderOpen />
            </button>
          </span>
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
          <span>Published versions</span>
          <b>{versions.length}</b>
        </div>
        {validation?.errors[0] && <p className="errorText">{validation.errors[0]}</p>}
        <div className="buttonGrid">
          <button onClick={onSave}>Save draft</button>
          <button onClick={onValidate}>Validate</button>
          <button onClick={onExportDsl}>Export DSL</button>
          <button className="primary" onClick={onPublish}>
            Publish
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="panelTitle">
          <strong>Draft DSL</strong>
          <span className="chip">executable</span>
        </div>
        <textarea className="jsonBox" value={dslText} onChange={(event) => onDslText(event.target.value)} placeholder="Click Export DSL to view the executable draft without canvas position fields." />
      </div>

      <div className="panel">
        <div className="panelTitle">
          <strong>Import / export</strong>
          <span className="chip">SQLite</span>
        </div>
        <div className="buttonGrid">
          <button onClick={onExport}>Export JSON</button>
          <button onClick={onImport} disabled={!exportText.trim()}>
            Import JSON
          </button>
        </div>
        <textarea className="jsonBox" value={exportText} onChange={(event) => onExportText(event.target.value)} placeholder="Exported workflow JSON appears here. Paste JSON here to import." />
      </div>
    </>
  );
}

function RunControlToast({
  run,
  selectedNodeId,
  onRun,
  onStep,
  onRetry,
  onStop
}: {
  run: RunRecord | undefined;
  selectedNodeId: string;
  onRun: () => void;
  onStep: () => void;
  onRetry: () => void;
  onStop: () => void;
}) {
  const isActive = run?.status === "running" || run?.status === "preparing" || run?.status === "waiting";
  return (
    <div className="runControlToast" aria-label="Run controls">
      <button className="controlButton primaryControl" title="Run workflow" onClick={onRun}>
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

function buildDraftDsl(graph: UiWorkflowGraph) {
  return {
    schemaVersion: "0.2",
    id: graph.id,
    name: graph.name,
    inputs: graph.inputs,
    settings: graph.settings,
    nodes: graph.nodes.map(({ x: _x, y: _y, ...node }) => node),
    edges: graph.edges
  };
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

function toCsv(value: unknown) {
  return Array.isArray(value) ? value.join(", ") : "";
}

function fromCsv(value: string) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function descriptionForNode(node: UiWorkflowGraph["nodes"][number]) {
  if (node.type === "start") return "Workflow entry trigger";
  if (node.type === "agent") return String((node.config.prompt as { template?: string } | undefined)?.template ?? "Task graph and tool plan").slice(0, 42);
  if (node.type === "shell" || node.type === "verify") return "Execute scoped connector command";
  if (node.type === "if") return "Choose safe execution path";
  if (node.type === "approval") return "Human gate for side effects";
  if (node.type === "report") return "Publish approved response";
  if (node.type === "loop") return "Retry until condition passes";
  if (node.type === "parallel") return "Fan out independent work";
  return "Workflow card";
}

function labelForType(type: WorkflowNodeType) {
  if (type === "shell") return "shell";
  if (type === "start") return "trigger";
  return type;
}

function symbolForType(type: WorkflowNodeType) {
  if (type === "shell" || type === "verify") return ">";
  if (type === "if") return "?";
  if (type === "loop") return "↻";
  if (type === "parallel") return "∥";
  if (type === "approval") return "✓";
  if (type === "report") return "↗";
  return "▣";
}

function colorForType(type: WorkflowNodeType) {
  if (type === "shell" || type === "verify") return "teal";
  if (type === "if" || type === "approval") return "orange";
  if (type === "loop" || type === "report") return "green";
  if (type === "parallel") return "blue";
  return "purple";
}

function statusForNode(type: WorkflowNodeType, runStatus?: string) {
  if (runStatus) return runStatus;
  if (type === "start") return "validated";
  if (type === "if" || type === "approval") return "review";
  if (type === "shell") return "awaiting";
  return "ready";
}

function statusClass(status?: string) {
  if (status === "succeeded" || status === "pass" || status === "validated" || status === "ready") return "pass";
  if (status === "running") return "running";
  if (status === "failed" || status === "canceled" || status === "gated") return "stop";
  if (status === "review" || status === "waiting") return "warn";
  return "ready";
}

function badgesForNode(node: UiWorkflowGraph["nodes"][number], agents: AgentDetection[]) {
  const config = node.config;
  if (node.type === "agent") {
    const profileId = String(config.agentProfileId ?? "");
    const profile = agents.find((agent) => agent.profile.id === profileId)?.profile;
    const skills = asRecord(config.skills);
    const skillCount = Array.isArray(skills.skills) ? skills.skills.length : 0;
    const mcp = asRecord(config.mcp);
    const workspace = asRecord(config.workspace);
    return [
      profile?.name ?? (profileId || "agent"),
      `${skillCount} skill${skillCount === 1 ? "" : "s"}`,
      mcp.enabled ? `${Array.isArray(mcp.servers) ? mcp.servers.length : 0} MCP` : "MCP off",
      String(workspace.mode ?? "inherit")
    ];
  }
  if (node.type === "shell" || node.type === "verify") {
    const shell = asRecord(config.shell);
    const command = asRecord(config.command);
    const permissions = asRecord(config.permissions);
    return [
      String(shell.kind ?? "bash"),
      String(command.command ?? "command"),
      permissions.requiresApproval ? "approval" : "auto"
    ];
  }
  if (node.type === "parallel") return [`max ${String(config.maxConcurrency ?? 2)}`, String(config.failPolicy ?? "waitAll")];
  if (node.type === "if") return ["logic", String(config.expression ?? "expression").slice(0, 18)];
  if (node.type === "loop") return [`max ${String(config.maxIterations ?? 1)}`, String(config.loopTarget ?? "target")];
  if (node.type === "join") return [`wait ${String(config.waitFor ?? "all")}`];
  if (node.type === "approval") return [`${Array.isArray(config.options) ? config.options.length : 2} options`, "human"];
  if (node.type === "report") return [String(config.format ?? "markdown"), "artifact"];
  return [];
}

createRoot(document.getElementById("root")!).render(<App />);

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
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
import "./styles.css";

type AgentDetection = { profile: AgentProfile; installed: boolean; modes: string[] };
type WorkflowFlowNodeData = {
  label: string;
  description: string;
  nodeType: WorkflowNodeType;
  status?: string;
  tokens?: string;
  tools?: string;
  mcps?: string;
};
type WorkflowFlowNode = Node<WorkflowFlowNodeData>;
type WorkflowFlowEdge = Edge;
type CanvasMode = "select" | "edit" | "delete";

const nodeTemplates: Array<{ type: WorkflowNodeType; name: string; description: string; config: Record<string, unknown> }> = [
  {
    type: "agent",
    name: "Agent node",
    description: "Define role, model, instructions",
    config: { agentProfileId: "fake-default", executionMode: "oneshot", prompt: { template: "Handle {{ inputs.task }}", appendHarnessInstructions: true } }
  },
  {
    type: "shell",
    name: "Shell node",
    description: "Run a scoped command",
    config: { shell: { kind: "powershell" }, command: { mode: "argv", command: "node", args: ["--version"] }, cwdStrategy: "workspaceRoot" }
  },
  { type: "if", name: "If node", description: "Route by condition", config: { expression: "nodes.verify.verificationStatus == 'passed'" } },
  { type: "loop", name: "Loop node", description: "Retry until condition", config: { condition: "nodes.verify.verificationStatus == 'failed'", maxIterations: 3 } },
  { type: "parallel", name: "Parallel node", description: "Fan out and merge", config: { maxConcurrency: 2, failPolicy: "waitAll" } },
  { type: "approval", name: "Approval node", description: "Pause for decision", config: { message: "Approve this step?", options: ["approved", "rejected"] } },
  { type: "verify", name: "Verify node", description: "Assert output quality", config: { command: { mode: "argv", command: "node", args: ["--version"] } } },
  { type: "report", name: "Report node", description: "Write final artifact", config: { title: "Run Summary" } }
];

function App() {
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [graph, setGraph] = useState<UiWorkflowGraph | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState("");
  const [selectedEdgeId, setSelectedEdgeId] = useState("");
  const [validation, setValidation] = useState<WorkflowValidationResult | null>(null);
  const [versions, setVersions] = useState<WorkflowVersionRecord[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [runGraph, setRunGraph] = useState<RunGraphSnapshot | null>(null);
  const [agents, setAgents] = useState<AgentDetection[]>([]);
  const [task, setTask] = useState("Add a retry guard and summarize the changed files");
  const [repoPath, setRepoPath] = useState("");
  const [mode, setMode] = useState<CanvasMode>("select");
  const [zoomLabel, setZoomLabel] = useState("92%");
  const [exportText, setExportText] = useState("");
  const [copiedNode, setCopiedNode] = useState<UiWorkflowGraph["nodes"][number] | null>(null);

  const selectedWorkflow = workflows.find((item) => item.id === selectedWorkflowId);
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = graph?.edges.find((edge) => edge.id === selectedEdgeId);
  const runNodes = runGraph?.nodes ?? [];
  const traceRows = runGraph?.events.slice(-16) ?? [];

  useEffect(() => {
    void bootstrap();
  }, []);

  useEffect(() => {
    const offEvent = window.anyHarness.onRunEvent(() => {
      void refreshRunState(selectedRunId);
    });
    const offUpdated = window.anyHarness.onRunUpdated((runId) => {
      void loadRuns();
      void refreshRunState(runId);
    });
    return () => {
      offEvent();
      offUpdated();
    };
  }, [selectedRunId]);

  async function bootstrap() {
    const [workflowRows, runRows, agentRows] = await Promise.all([
      window.anyHarness.listWorkflows() as Promise<WorkflowRecord[]>,
      window.anyHarness.listRuns() as Promise<RunRecord[]>,
      window.anyHarness.detectAgents() as Promise<AgentDetection[]>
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
    }
  }

  async function selectWorkflow(workflow: WorkflowRecord) {
    const fresh = (await window.anyHarness.getWorkflow(workflow.id)) as WorkflowRecord;
    setSelectedWorkflowId(fresh.id);
    setGraph(fresh.draftGraphJson);
    setSelectedNodeId(fresh.draftGraphJson.nodes[0]?.id ?? "");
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

  async function duplicateWorkflow() {
    if (!selectedWorkflowId) return;
    const copy = (await window.anyHarness.duplicateWorkflow(selectedWorkflowId)) as WorkflowRecord;
    await loadWorkflows(copy.id);
  }

  async function archiveWorkflow() {
    if (!selectedWorkflowId) return;
    await window.anyHarness.archiveWorkflow(selectedWorkflowId);
    await loadWorkflows();
  }

  async function deleteWorkflow() {
    if (!selectedWorkflowId) return;
    await window.anyHarness.deleteWorkflow(selectedWorkflowId);
    await loadWorkflows();
  }

  async function saveDraft() {
    if (!graph) return;
    const updated = (await window.anyHarness.updateWorkflowDraft(graph.id, graph)) as WorkflowRecord;
    setWorkflows((rows) => rows.map((item) => (item.id === updated.id ? updated : item)));
  }

  async function validateDraft() {
    if (!graph) return;
    setValidation((await window.anyHarness.validateWorkflow(graph)) as WorkflowValidationResult);
  }

  async function publishDraft() {
    if (!graph) return;
    await saveDraft();
    const version = (await window.anyHarness.publishWorkflow(graph.id)) as WorkflowVersionRecord;
    setValidation(version.validationJson);
    setVersions((await window.anyHarness.listWorkflowVersions(graph.id)) as WorkflowVersionRecord[]);
    await loadWorkflows(graph.id);
  }

  async function runWorkflow() {
    if (!graph) return;
    await saveDraft();
    const run = (await window.anyHarness.createAndStartRun({ workflowId: graph.id, inputJson: { task, repoPath: repoPath || "." } })) as RunRecord;
    await loadRuns();
    await refreshRunState(run.id);
  }

  async function exportWorkflow() {
    if (!selectedWorkflowId) return;
    const file = await window.anyHarness.exportWorkflow(selectedWorkflowId);
    setExportText(JSON.stringify(file, null, 2));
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
    setSelectedEdgeId("");
  }

  function deleteSelectedNode() {
    if (!graph || !selectedNode || selectedNode.type === "start") return;
    const nextGraph = {
      ...graph,
      nodes: graph.nodes.filter((node) => node.id !== selectedNode.id),
      edges: graph.edges.filter((edge) => edge.from !== selectedNode.id && edge.to !== selectedNode.id)
    };
    setGraph(nextGraph);
    setSelectedNodeId(nextGraph.nodes[0]?.id ?? "");
  }

  function copySelectedNode() {
    if (selectedNode) setCopiedNode(structuredClone(selectedNode));
  }

  function pasteNode() {
    if (!graph || !copiedNode) return;
    const id = `${copiedNode.type}_${Date.now().toString(36)}`;
    const node = { ...structuredClone(copiedNode), id, name: `${copiedNode.name} Copy`, x: copiedNode.x + 48, y: copiedNode.y + 48 };
    setGraph({ ...graph, nodes: [...graph.nodes, node] });
    setSelectedNodeId(id);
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

  function autoLayout() {
    if (!graph) return;
    const ordered = topologicalLayoutOrder(graph);
    setGraph({
      ...graph,
      nodes: graph.nodes.map((node) => {
        const slot = ordered.get(node.id) ?? { x: 0, y: 0 };
        return { ...node, x: 72 + slot.x * 292, y: 108 + slot.y * 176 };
      })
    });
  }

  return (
    <main className="app">
      <header className="topbar">
        <div className="brand">
          <div className="mark">A</div>
          <strong>any harness</strong>
        </div>
      </header>

      <section className="layout">
        <section className="canvas" aria-label="Flow canvas">
          <div className="canvasToolbar">
            <div className="toolbarGroup">
              <button className="iconButton" title="Auto layout" onClick={autoLayout}>
                ↶
              </button>
              <button className="iconButton" title="Paste node" onClick={pasteNode} disabled={!copiedNode}>
                ↷
              </button>
              {(["edit", "delete", "select"] as CanvasMode[]).map((item) => (
                <button
                  key={item}
                  className={`tabButton ${mode === item ? "active" : ""}`}
                  onClick={() => {
                    setMode(item);
                    if (item === "delete") deleteSelectedNode();
                  }}
                >
                  {item}
                </button>
              ))}
            </div>
            <div className="toolbarGroup">
              <button className="iconButton" title="Validate" onClick={validateDraft}>
                ↗
              </button>
              <button onClick={saveDraft}>Save</button>
              <button className="primary" onClick={runWorkflow}>
                Run
              </button>
              <button className="iconButton" onClick={() => setZoomLabel("84%")}>
                −
              </button>
              <button>{zoomLabel}</button>
              <button className="iconButton focused" onClick={() => setZoomLabel("100%")}>
                +
              </button>
            </div>
          </div>

          <WorkflowCanvas
            graph={graph}
            selectedNodeId={selectedNodeId}
            runGraph={runGraph}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              setSelectedEdgeId("");
            }}
            onSelectEdge={(id) => {
              setSelectedEdgeId(id);
              setSelectedNodeId("");
            }}
            onGraphChange={setGraph}
          />

          <div className="workflowCards" aria-label="Workflow CRUD cards">
            <div className="workflowCardActions">
              <button onClick={createWorkflow}>New</button>
              <button onClick={duplicateWorkflow} disabled={!selectedWorkflowId}>
                Duplicate
              </button>
              <button onClick={archiveWorkflow} disabled={!selectedWorkflowId}>
                Archive
              </button>
              <button className="dangerText" onClick={deleteWorkflow} disabled={!selectedWorkflowId}>
                Delete
              </button>
            </div>
            <div className="workflowCardList">
              {workflows.map((workflow) => (
                <button key={workflow.id} className={`workflowCard ${workflow.id === selectedWorkflowId ? "selected" : ""}`} onClick={() => selectWorkflow(workflow)}>
                  <strong>{workflow.name}</strong>
                  <span>{workflow.description || workflow.id}</span>
                  <em>{workflow.status}</em>
                </button>
              ))}
            </div>
          </div>

          <div className="nodeDock">
            {nodeTemplates.slice(0, 4).map((template) => (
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
            <span className={`status ${validation?.ok === false ? "stop" : "pass"}`}>{validation?.ok === false ? "needs review" : "Low risk"}</span>
          </div>

          {selectedNode ? (
            <NodeInspector
              node={selectedNode}
              graph={graph}
              agents={agents}
              onPatch={updateSelectedNode}
              onConfigPatch={updateSelectedNodeConfig}
              onCopy={copySelectedNode}
              onDelete={deleteSelectedNode}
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
              onTask={setTask}
              onRepoPath={setRepoPath}
              onMeta={updateWorkflowMeta}
              onPublish={publishDraft}
              onExport={exportWorkflow}
              onImport={importWorkflow}
              onExportText={setExportText}
            />
          )}
        </aside>

        <section className="trace" aria-label="Run trace">
          <div className="traceHead">
            <div className="sectionHead compact">
              <h2>Run trace</h2>
              <span className="chip mono">{selectedRunId || "run_8c21_preview"}</span>
            </div>
            <div className="toolbarGroup">
              <button onClick={() => setExportText(JSON.stringify(runGraph ?? {}, null, 2))}>Export JSON</button>
              <button className="primary" onClick={runWorkflow}>
                Step
              </button>
            </div>
          </div>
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
                {runGraph ? (
                  traceRows.map((event) => <TraceRow key={event.id} event={event} runNodes={runNodes} />)
                ) : (
                  previewTraceRows.map((row) => (
                    <tr key={row.time}>
                      <td className="mono">{row.time}</td>
                      <td>
                        <strong>{row.block}</strong>
                      </td>
                      <td>
                        <span className={`status ${row.statusClass}`}>{row.status}</span>
                      </td>
                      <td>{row.observation}</td>
                      <td className="mono">{row.tokens}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </section>
    </main>
  );
}

function WorkflowCanvas({
  graph,
  selectedNodeId,
  runGraph,
  onSelectNode,
  onSelectEdge,
  onGraphChange
}: {
  graph: UiWorkflowGraph | null;
  selectedNodeId: string;
  runGraph: RunGraphSnapshot | null;
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onGraphChange: (graph: UiWorkflowGraph) => void;
}) {
  const runNodes = useMemo(() => new Map(runGraph?.nodes.map((node) => [node.workflowNodeId, node]) ?? []), [runGraph]);
  const nodes = useMemo(
    () =>
      graph?.nodes.map<WorkflowFlowNode>((node) => ({
        id: node.id,
        type: "workflow",
        position: { x: node.x, y: node.y },
        selected: node.id === selectedNodeId,
        data: {
          label: node.name,
          description: descriptionForNode(node),
          nodeType: node.type,
          status: statusForNode(node.type, runNodes.get(node.id)?.status),
          tokens: tokensForType(node.type),
          tools: toolsForType(node.type),
          mcps: node.type === "agent" ? "1 MCP" : "0 MCPs"
        }
      })) ?? [],
    [graph, runNodes, selectedNodeId]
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
      if (!graph) return;
      const changed = addEdge({ ...connection, id: `e_${connection.source}_${connection.target}_${Date.now().toString(36)}`, type: "smoothstep" }, edges);
      onGraphChange({
        ...graph,
        edges: changed.map((edge) => ({ id: edge.id, from: edge.source, to: edge.target, outlet: typeof edge.sourceHandle === "string" ? edge.sourceHandle : undefined }))
      });
    },
    [edges, graph, onGraphChange]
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
          onNodeClick={(_event, node) => onSelectNode(node.id)}
          onEdgeClick={(_event, edge) => onSelectEdge(edge.id)}
          onPaneClick={() => {
            onSelectNode("");
            onSelectEdge("");
          }}
          fitView
          minZoom={0.35}
          maxZoom={1.6}
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <Background color="#0B120E24" gap={24} />
          <Controls position="bottom-right" />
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
      <Handle className="flowHandle" type="target" position={Position.Left} />
      <div className="nodeHead">
        <span className={`glyph ${colorForType(data.nodeType)}`}>{symbolForType(data.nodeType)}</span>
        <div className="nodeTitle">
          <strong>{data.label}</strong>
          <span>{data.description}</span>
        </div>
      </div>
      <div className="nodeMeta">
        <span className={`status ${statusClass(data.status)}`}>{data.status ?? "ready"}</span>
        <span className="chip">{data.nodeType === "shell" ? "bash" : "gpt-5"}</span>
        <span className="chip">{data.tokens}</span>
        <span className="chip">{data.tools}</span>
        <span className="chip">{data.mcps}</span>
      </div>
      {outlets.map((outlet, index) => (
        <Handle
          key={outlet}
          id={outlet}
          className={`flowHandle sourceHandle ${outlet}`}
          type="source"
          position={Position.Right}
          style={{ top: outlets.length === 1 ? "50%" : `${36 + index * 26}%` }}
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
  onConfigPatch,
  onCopy,
  onDelete
}: {
  node: UiWorkflowGraph["nodes"][number];
  graph: UiWorkflowGraph | null;
  agents: AgentDetection[];
  onPatch: (patch: Partial<UiWorkflowGraph["nodes"][number]>) => void;
  onConfigPatch: (patch: Record<string, unknown>) => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const command = node.config.command as { command?: string; args?: string[] } | undefined;
  const prompt = node.config.prompt as { template?: string } | undefined;
  return (
    <>
      <div className="fieldStack">
        <label>
          Node type
          <select value={node.type} onChange={(event) => onPatch({ type: event.target.value as WorkflowNodeType })}>
            {nodeTemplates.map((item) => (
              <option key={item.type} value={item.type}>
                {labelForType(item.type)}
              </option>
            ))}
            <option value="start">Webhook trigger</option>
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

      {node.type === "agent" && (
        <div className="panel">
          <div className="panelTitle">
            <strong>Model / runtime</strong>
            <span className="chip">gpt-5</span>
          </div>
          <label>
            Agent profile
            <select value={String(node.config.agentProfileId ?? "")} onChange={(event) => onConfigPatch({ agentProfileId: event.target.value })}>
              {agents.map((agent) => (
                <option key={agent.profile.id} value={agent.profile.id}>
                  {agent.profile.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Objective
            <textarea value={prompt?.template ?? ""} onChange={(event) => onConfigPatch({ prompt: { ...(prompt ?? {}), template: event.target.value } })} />
          </label>
        </div>
      )}

      {(node.type === "shell" || node.type === "verify") && (
        <div className="panel">
          <div className="panelTitle">
            <strong>Execution contract</strong>
            <span className="chip">80 ms</span>
          </div>
          <label>
            Command
            <input value={command?.command ?? ""} onChange={(event) => onConfigPatch({ command: { ...(command ?? { mode: "argv" }), command: event.target.value } })} />
          </label>
          <label>
            Args
            <input
              value={(command?.args ?? []).join(" ")}
              onChange={(event) => onConfigPatch({ command: { ...(command ?? { mode: "argv" }), args: event.target.value.split(" ").filter(Boolean) } })}
            />
          </label>
        </div>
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
        </div>
      )}

      {node.type === "parallel" && (
        <label className="panel">
          Max concurrency
          <input value={String(node.config.maxConcurrency ?? 2)} onChange={(event) => onConfigPatch({ maxConcurrency: Number(event.target.value) || 1 })} />
        </label>
      )}

      {node.type === "approval" && (
        <label className="panel">
          Message
          <input value={String(node.config.message ?? "")} onChange={(event) => onConfigPatch({ message: event.target.value })} />
        </label>
      )}

      {node.type === "report" && (
        <label className="panel">
          Title
          <input value={String(node.config.title ?? "")} onChange={(event) => onConfigPatch({ title: event.target.value })} />
        </label>
      )}

      {node.type === "loop" && (
        <label className="panel">
          Loop target
          <select value={String(node.config.loopTarget ?? "")} onChange={(event) => onConfigPatch({ loopTarget: event.target.value })}>
            {(graph?.nodes ?? []).map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="panel">
        <div className="panelTitle">
          <strong>Guardrails</strong>
          <span className="status pass">enabled</span>
        </div>
        <div className="toggleRow">
          <span>Prompt injection shield</span>
          <span className="switch" />
        </div>
        <div className="toggleRow">
          <span>PII redaction</span>
          <span className="switch" />
        </div>
        <div className="toggleRow">
          <span>Tool permission broker</span>
          <span className="switch" />
        </div>
      </div>

      <div className="buttonGrid">
        <button onClick={onCopy}>Copy card</button>
        <button className="dangerText" disabled={node.type === "start"} onClick={onDelete}>
          Delete card
        </button>
      </div>
    </>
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
  onTask,
  onRepoPath,
  onMeta,
  onPublish,
  onExport,
  onImport,
  onExportText
}: {
  workflow: WorkflowRecord | undefined;
  graph: UiWorkflowGraph | null;
  task: string;
  repoPath: string;
  versions: WorkflowVersionRecord[];
  validation: WorkflowValidationResult | null;
  exportText: string;
  onTask: (value: string) => void;
  onRepoPath: (value: string) => void;
  onMeta: (patch: { name?: string; description?: string }) => void;
  onPublish: () => void;
  onExport: () => void;
  onImport: () => void;
  onExportText: (value: string) => void;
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
          <input value={repoPath} onChange={(event) => onRepoPath(event.target.value)} />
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
        <button className="primary" onClick={onPublish}>
          Publish version
        </button>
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

function descriptionForNode(node: UiWorkflowGraph["nodes"][number]) {
  if (node.type === "start") return "Normalize incoming issue payload";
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

function tokensForType(type: WorkflowNodeType) {
  if (type === "agent") return "3.9k tokens";
  if (type === "start" || type === "shell") return "0.8k tokens";
  return "1.0k tokens";
}

function toolsForType(type: WorkflowNodeType) {
  if (type === "agent") return "2 tools";
  if (type === "shell" || type === "verify") return "1 tool";
  return "0 tools";
}

function topologicalLayoutOrder(graph: UiWorkflowGraph) {
  const incomingCount = new Map(graph.nodes.map((node) => [node.id, 0]));
  for (const edge of graph.edges) incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
  const levels = new Map<string, { x: number; y: number }>();
  let frontier = graph.nodes.filter((node) => (incomingCount.get(node.id) ?? 0) === 0).map((node) => node.id);
  if (frontier.length === 0) frontier = [graph.nodes[0]?.id].filter(Boolean);
  const visited = new Set<string>();
  let depth = 0;
  while (frontier.length > 0) {
    const next: string[] = [];
    frontier.forEach((nodeId, row) => {
      if (visited.has(nodeId)) return;
      visited.add(nodeId);
      levels.set(nodeId, { x: depth, y: row });
      for (const edge of graph.edges.filter((item) => item.from === nodeId)) {
        if (!visited.has(edge.to)) next.push(edge.to);
      }
    });
    frontier = [...new Set(next)];
    depth += 1;
  }
  graph.nodes.forEach((node, index) => {
    if (!levels.has(node.id)) levels.set(node.id, { x: depth + Math.floor(index / 3), y: index % 3 });
  });
  return levels;
}

const previewTraceRows = [
  { time: "00:00.080", block: "Intake trigger", status: "pass", statusClass: "pass", observation: "Signed payload accepted and tenant scope resolved.", tokens: "0" },
  { time: "00:00.490", block: "Context pack", status: "pass", statusClass: "pass", observation: "Fetched source chunks, prior escalations, and active SLA.", tokens: "1,842" },
  { time: "00:02.130", block: "Planner agent", status: "running", statusClass: "running", observation: "Generating task graph with billing and entitlement checks.", tokens: "3,904" }
];

createRoot(document.getElementById("root")!).render(<App />);

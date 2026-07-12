import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Input, TextArea } from "@douyinfe/semi-ui";
import {
  IconBranch,
  IconClose,
  IconDelete,
  IconPlus,
  IconPlay,
  IconRefresh,
  IconSave,
  IconShield,
  IconTerminal,
  IconTickCircle,
  IconUpload
} from "@douyinfe/semi-icons";
import type {
  AgentProfile,
  RunEvent,
  RunGraphSnapshot,
  RunRecord,
  UiWorkflowGraph,
  WorkflowRecord,
  WorkflowValidationResult
} from "../shared/types";
import {
  Background,
  Controls,
  MiniMap,
  Handle,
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
import "./styles.css";

type AgentDetection = { profile: AgentProfile; installed: boolean; modes: string[] };
type WorkflowFlowNodeData = { label: string; nodeType: UiWorkflowGraph["nodes"][number]["type"]; status?: string };
type WorkflowFlowNode = Node<WorkflowFlowNodeData>;
type WorkflowFlowEdge = Edge;

const nodeTemplates: Array<{ type: UiWorkflowGraph["nodes"][number]["type"]; name: string; config: Record<string, unknown> }> = [
  {
    type: "agent",
    name: "Agent CLI",
    config: {
      agentProfileId: "fake-default",
      executionMode: "oneshot",
      prompt: { template: "Handle {{ inputs.task }}", appendHarnessInstructions: true }
    }
  },
  {
    type: "verify",
    name: "Verify",
    config: {
      shell: { kind: "powershell" },
      command: { mode: "argv", command: "node", args: ["--version"] },
      success: { successExitCodes: [0], markVerificationStatus: true }
    }
  },
  { type: "if", name: "If / Else", config: { expression: "nodes.verify.verificationStatus == 'passed'" } },
  { type: "approval", name: "Human Approval", config: { message: "Approve this step?", options: ["approved", "rejected"] } },
  { type: "report", name: "Report", config: { title: "Run Summary" } }
];

function App() {
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string>("");
  const [graph, setGraph] = useState<UiWorkflowGraph | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("");
  const [validation, setValidation] = useState<WorkflowValidationResult | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>("");
  const [runGraph, setRunGraph] = useState<RunGraphSnapshot | null>(null);
  const [agents, setAgents] = useState<AgentDetection[]>([]);
  const [task, setTask] = useState("Add a retry guard and summarize the changed files");
  const [repoPath, setRepoPath] = useState("");

  const selectedWorkflow = workflows.find((item) => item.id === selectedWorkflowId);
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId) ?? graph?.nodes[0];
  const activeRunNode = runGraph?.nodes.find((node) => node.status === "running" || node.status === "waiting");

  useEffect(() => {
    void bootstrap();
    const offEvent = window.anyHarness.onRunEvent(() => {
      void refreshRunState(selectedRunId);
    });
    const offUpdated = window.anyHarness.onRunUpdated((runId) => {
      void loadRuns();
      if (runId === selectedRunId || !selectedRunId) void refreshRunState(runId);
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
    if (workflow) {
      setSelectedWorkflowId(workflow.id);
      setGraph(workflow.draftGraphJson);
      setSelectedNodeId(workflow.draftGraphJson.nodes[0]?.id ?? "");
      setRepoPath(String(workflow.draftGraphJson.inputs.repoPath?.default ?? ""));
    }
    if (runRows[0]) {
      setSelectedRunId(runRows[0].id);
      await refreshRunState(runRows[0].id);
    }
  }

  async function loadRuns() {
    const rows = (await window.anyHarness.listRuns()) as RunRecord[];
    setRuns(rows);
  }

  async function refreshRunState(runId: string) {
    if (!runId) return;
    const snapshot = (await window.anyHarness.getRunGraph(runId)) as RunGraphSnapshot;
    setRunGraph(snapshot);
    setSelectedRunId(runId);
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
    const version = await window.anyHarness.publishWorkflow(graph.id);
    setValidation((version as { validationJson: WorkflowValidationResult }).validationJson);
  }

  async function runWorkflow() {
    if (!graph) return;
    await saveDraft();
    const run = (await window.anyHarness.createAndStartRun({
      workflowId: graph.id,
      inputJson: { task, repoPath: repoPath || "." }
    })) as RunRecord;
    setSelectedRunId(run.id);
    await loadRuns();
    await refreshRunState(run.id);
  }

  function updateSelectedNodeConfig(value: string) {
    if (!graph || !selectedNode) return;
    try {
      const config = JSON.parse(value);
      setGraph({
        ...graph,
        nodes: graph.nodes.map((node) => (node.id === selectedNode.id ? { ...node, config } : node))
      });
    } catch {
      // Keep text editing tolerant; invalid JSON simply won't commit.
    }
  }

  function addWorkflowNode(template: (typeof nodeTemplates)[number]) {
    if (!graph) return;
    const id = `${template.type}_${Date.now().toString(36)}`;
    const maxX = Math.max(...graph.nodes.map((node) => node.x), 60);
    const maxY = Math.max(...graph.nodes.map((node) => node.y), 120);
    const nextGraph = {
      ...graph,
      nodes: [
        ...graph.nodes,
        {
          id,
          type: template.type,
          name: template.name,
          config: structuredClone(template.config),
          x: maxX + 220,
          y: maxY
        }
      ]
    };
    setGraph(nextGraph);
    setSelectedNodeId(id);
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

  const terminalEvents = useMemo(
    () => runGraph?.events.filter((event) => event.type === "node.stdout" || event.type === "node.stderr") ?? [],
    [runGraph]
  );

  return (
    <div className="appShell">
      <header className="topbar">
        <div>
          <div className="brand">Any Harness</div>
          <div className="subtle">Local AI coding workflow orchestrator</div>
        </div>
        <div className="topActions">
          <Button icon={<IconTickCircle />} onClick={validateDraft} title="Validate workflow" theme="borderless" />
          <Button icon={<IconSave />} onClick={saveDraft} title="Save draft" theme="borderless" />
          <Button icon={<IconUpload />} onClick={publishDraft} title="Publish immutable version" theme="borderless" />
          <Button icon={<IconPlay />} onClick={runWorkflow} theme="solid" type="primary">
            Run
          </Button>
        </div>
      </header>

      <main className="workspace">
        <aside className="leftRail">
          <SectionTitle icon={<IconBranch />} label="Workflows" />
          {workflows.map((workflow) => (
            <button
              key={workflow.id}
              className={`listRow ${workflow.id === selectedWorkflowId ? "selected" : ""}`}
              onClick={() => {
                setSelectedWorkflowId(workflow.id);
                setGraph(workflow.draftGraphJson);
              }}
            >
              <span>{workflow.name}</span>
              <small>{workflow.id}</small>
            </button>
          ))}

          <SectionTitle icon={<IconPlus />} label="Node Library" />
          <div className="nodeLibrary">
            {nodeTemplates.map((template) => (
              <Button key={template.type} block theme="borderless" onClick={() => addWorkflowNode(template)}>
                {template.name}
              </Button>
            ))}
          </div>

          <SectionTitle icon={<IconShield />} label="Agents" />
          <div className="agentList">
            {agents.map((agent) => (
              <div className="agentRow" key={agent.profile.id}>
                <span className={`dot ${agent.installed ? "ok" : "warn"}`} />
                <div>
                  <strong>{agent.profile.name}</strong>
                  <small>{agent.installed ? agent.modes.join(", ") : "not detected"}</small>
                </div>
              </div>
            ))}
          </div>
        </aside>

        <section className="canvasPane">
          <div className="runInputs">
            <label>
              Task
              <Input value={task} onChange={setTask} />
            </label>
            <label>
              Repo
              <Input value={repoPath} onChange={setRepoPath} />
            </label>
          </div>
          <WorkflowCanvas
            graph={graph}
            selectedNodeId={selectedNode?.id ?? ""}
            runGraph={runGraph}
            onSelectNode={setSelectedNodeId}
            onGraphChange={setGraph}
          />
          <div className="statusStrip">
            <span>{selectedWorkflow?.name ?? "No workflow"}</span>
            {validation && <span className={validation.ok ? "passText" : "failText"}>{validation.ok ? "Valid" : validation.errors[0]}</span>}
            {activeRunNode && <span>Active: {activeRunNode.name}</span>}
          </div>
        </section>

        <aside className="rightRail">
          <SectionTitle icon={<IconTerminal />} label="Node Config" />
          {selectedNode && (
            <>
              <div className="fieldPair">
                <span>{selectedNode.name}</span>
                <small>{selectedNode.type}</small>
              </div>
              <Button
                block
                icon={<IconDelete />}
                type="danger"
                theme="borderless"
                disabled={selectedNode.type === "start"}
                onClick={deleteSelectedNode}
              >
                Delete node
              </Button>
              <TextArea
                className="jsonEditor"
                autosize={false}
                value={JSON.stringify(selectedNode.config, null, 2)}
                onChange={updateSelectedNodeConfig}
              />
            </>
          )}

          <SectionTitle icon={<IconRefresh />} label="Runs" />
          <div className="runList">
            {runs.map((run) => (
              <button
                key={run.id}
                className={`runRow ${run.id === selectedRunId ? "selected" : ""}`}
                onClick={() => refreshRunState(run.id)}
              >
                <span>{run.status}</span>
                <small>{run.id}</small>
              </button>
            ))}
          </div>
        </aside>
      </main>

      <footer className="bottomPane">
        <div className="terminal">
          <div className="paneHeader">Terminal</div>
          <pre>
            {terminalEvents.map((event) => String((event.payload as { chunk?: string }).chunk ?? "")).join("") || "No output yet."}
          </pre>
        </div>
        <div className="inspector">
          <div className="paneHeader">Inspector</div>
          {runGraph ? (
            <RunInspector graph={runGraph} onApprove={(nodeId, decision) => window.anyHarness.resolveApproval({ runId: runGraph.run.id, nodeId, decision })} />
          ) : (
            <div className="empty">No run selected.</div>
          )}
        </div>
      </footer>
    </div>
  );
}

function SectionTitle({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <div className="sectionTitle">
      {icon}
      <span>{label}</span>
    </div>
  );
}

function WorkflowCanvas({
  graph,
  selectedNodeId,
  runGraph,
  onSelectNode,
  onGraphChange
}: {
  graph: UiWorkflowGraph | null;
  selectedNodeId: string;
  runGraph: RunGraphSnapshot | null;
  onSelectNode: (id: string) => void;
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
          nodeType: node.type,
          status: runNodes.get(node.id)?.status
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
        edges: changed.map((edge) => ({
          id: edge.id,
          from: edge.source,
          to: edge.target,
          outlet: typeof edge.sourceHandle === "string" ? edge.sourceHandle : undefined
        }))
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
        edges: changed.map((edge) => ({
          id: edge.id,
          from: edge.source,
          to: edge.target,
          outlet: typeof edge.sourceHandle === "string" ? edge.sourceHandle : undefined
        }))
      });
    },
    [edges, graph, onGraphChange]
  );
  if (!graph) return <div className="empty">No workflow loaded.</div>;
  return (
    <div className="canvas">
      <ReactFlowProvider>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={(_event, node) => onSelectNode(node.id)}
          onPaneClick={() => onSelectNode("")}
          fitView
          minZoom={0.3}
          maxZoom={1.8}
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <Background color="#2a3343" gap={28} />
          <Controls position="bottom-right" />
          <MiniMap position="bottom-left" pannable zoomable />
        </ReactFlow>
      </ReactFlowProvider>
    </div>
  );
}

const nodeTypes = {
  workflow: WorkflowNodeView
};

function WorkflowNodeView({ data, selected }: NodeProps<WorkflowFlowNode>) {
  return (
    <div className={`flowNode ${selected ? "selected" : ""} ${data.status ?? ""}`}>
      <Handle className="flowHandle" type="target" position={Position.Left} />
      <small>{data.nodeType}</small>
      <span>{data.label}</span>
      {data.status && <em>{data.status}</em>}
      <Handle className="flowHandle" type="source" position={Position.Right} />
    </div>
  );
}

function RunInspector({
  graph,
  onApprove
}: {
  graph: RunGraphSnapshot;
  onApprove: (nodeId: string, decision: "approved" | "rejected") => void;
}) {
  const waiting = graph.nodes.find((node) => node.status === "waiting");
  const report = [...graph.events].reverse().find((event) => event.type === "artifact.created");
  return (
    <div className="inspectorBody">
      <div className="fieldPair">
        <span>{graph.run.status}</span>
        <small>{graph.run.id}</small>
      </div>
      {waiting && (
        <div className="approvalBox">
          <strong>{waiting.name}</strong>
          <div className="approvalActions">
            <Button icon={<IconTickCircle />} onClick={() => onApprove(waiting.workflowNodeId, "approved")} theme="solid" type="primary">
              Approve
            </Button>
            <Button icon={<IconClose />} onClick={() => onApprove(waiting.workflowNodeId, "rejected")} theme="solid" type="danger">
              Reject
            </Button>
          </div>
        </div>
      )}
      <div className="timeline">
        {graph.events.slice(-12).map((event) => (
          <div className="timelineRow" key={event.id}>
            <span>{event.sequence}</span>
            <div>
              <strong>{event.type}</strong>
              <small>{event.nodeId ?? "run"}</small>
            </div>
          </div>
        ))}
      </div>
      {report && <pre className="reportPreview">{String((report.payload as { content?: string }).content ?? "")}</pre>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);

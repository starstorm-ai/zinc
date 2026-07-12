import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Check, GitBranch, Play, RefreshCw, Save, Shield, SquareTerminal, Upload, X } from "lucide-react";
import type {
  AgentProfile,
  RunEvent,
  RunGraphSnapshot,
  RunRecord,
  UiWorkflowGraph,
  WorkflowRecord,
  WorkflowValidationResult
} from "../shared/types";
import "./styles.css";

type AgentDetection = { profile: AgentProfile; installed: boolean; modes: string[] };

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
          <button className="iconButton" onClick={validateDraft} title="Validate workflow">
            <Check size={18} />
          </button>
          <button className="iconButton" onClick={saveDraft} title="Save draft">
            <Save size={18} />
          </button>
          <button className="iconButton" onClick={publishDraft} title="Publish immutable version">
            <Upload size={18} />
          </button>
          <button className="primaryButton" onClick={runWorkflow}>
            <Play size={17} />
            Run
          </button>
        </div>
      </header>

      <main className="workspace">
        <aside className="leftRail">
          <SectionTitle icon={<GitBranch size={16} />} label="Workflows" />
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

          <SectionTitle icon={<Shield size={16} />} label="Agents" />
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
              <input value={task} onChange={(event) => setTask(event.target.value)} />
            </label>
            <label>
              Repo
              <input value={repoPath} onChange={(event) => setRepoPath(event.target.value)} />
            </label>
          </div>
          <WorkflowCanvas
            graph={graph}
            selectedNodeId={selectedNode?.id ?? ""}
            runGraph={runGraph}
            onSelectNode={setSelectedNodeId}
          />
          <div className="statusStrip">
            <span>{selectedWorkflow?.name ?? "No workflow"}</span>
            {validation && <span className={validation.ok ? "passText" : "failText"}>{validation.ok ? "Valid" : validation.errors[0]}</span>}
            {activeRunNode && <span>Active: {activeRunNode.name}</span>}
          </div>
        </section>

        <aside className="rightRail">
          <SectionTitle icon={<SquareTerminal size={16} />} label="Node Config" />
          {selectedNode && (
            <>
              <div className="fieldPair">
                <span>{selectedNode.name}</span>
                <small>{selectedNode.type}</small>
              </div>
              <textarea
                className="jsonEditor"
                value={JSON.stringify(selectedNode.config, null, 2)}
                onChange={(event) => updateSelectedNodeConfig(event.target.value)}
              />
            </>
          )}

          <SectionTitle icon={<RefreshCw size={16} />} label="Runs" />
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
  onSelectNode
}: {
  graph: UiWorkflowGraph | null;
  selectedNodeId: string;
  runGraph: RunGraphSnapshot | null;
  onSelectNode: (id: string) => void;
}) {
  if (!graph) return <div className="empty">No workflow loaded.</div>;
  const runNodes = new Map(runGraph?.nodes.map((node) => [node.workflowNodeId, node]) ?? []);
  return (
    <div className="canvas">
      <svg className="edges">
        {graph.edges.map((edge) => {
          const from = graph.nodes.find((node) => node.id === edge.from);
          const to = graph.nodes.find((node) => node.id === edge.to);
          if (!from || !to) return null;
          return (
            <line
              key={edge.id}
              x1={from.x + 170}
              y1={from.y + 36}
              x2={to.x}
              y2={to.y + 36}
              stroke="#526078"
              strokeWidth="2"
            />
          );
        })}
      </svg>
      {graph.nodes.map((node) => {
        const status = runNodes.get(node.id)?.status;
        return (
          <button
            key={node.id}
            className={`flowNode ${node.id === selectedNodeId ? "selected" : ""} ${status ?? ""}`}
            style={{ left: node.x, top: node.y }}
            onClick={() => onSelectNode(node.id)}
          >
            <small>{node.type}</small>
            <span>{node.name}</span>
            {status && <em>{status}</em>}
          </button>
        );
      })}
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
            <button className="primaryButton" onClick={() => onApprove(waiting.workflowNodeId, "approved")}>
              <Check size={16} />
              Approve
            </button>
            <button className="dangerButton" onClick={() => onApprove(waiting.workflowNodeId, "rejected")}>
              <X size={16} />
              Reject
            </button>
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

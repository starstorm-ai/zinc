import { app } from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from "sql.js";
import { drizzle } from "drizzle-orm/sql-js";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { sqlJsAssetPath } from "../util/runtime-paths";
import type {
  AgentMessageRecord,
  AgentMcpCallRecord,
  AgentProfile,
  AgentProtocolEventRecord,
  AgentResultArtifactRecord,
  AgentResultIssueRecord,
  AgentResultMetricRecord,
  AgentResultSubmissionRecord,
  AgentRuntimeBindingRecord,
  AgentServerRequestRecord,
  AgentSessionRecord,
  AgentToolCallRecord,
  ControlScopeRecord,
  DataPacketRecord,
  FlowTokenRecord,
  JoinArrivalRecord,
  NodeExecutionRecord,
  RunEvent,
  RunNodeRecord,
  RunRecord,
  StateSnapshotRecord,
  StateUpdateRecord,
  WorkflowRecord,
  WorkflowVersionRecord
} from "../../shared/types";

export interface HarnessStoreShape {
  workflows: WorkflowRecord[];
  versions: WorkflowVersionRecord[];
  runs: RunRecord[];
  runNodes: RunNodeRecord[];
  nodeExecutions: NodeExecutionRecord[];
  flowTokens: FlowTokenRecord[];
  controlScopes: ControlScopeRecord[];
  joinArrivals: JoinArrivalRecord[];
  dataPackets: DataPacketRecord[];
  stateSnapshots: StateSnapshotRecord[];
  stateUpdates: StateUpdateRecord[];
  events: RunEvent[];
  agentProfiles: AgentProfile[];
  agentSessions: AgentSessionRecord[];
  agentMessages: AgentMessageRecord[];
  agentToolCalls: AgentToolCallRecord[];
  agentMcpCalls: AgentMcpCallRecord[];
  agentProtocolEvents: AgentProtocolEventRecord[];
  agentServerRequests: AgentServerRequestRecord[];
  agentRuntimeBindings: AgentRuntimeBindingRecord[];
  agentResultSubmissions: AgentResultSubmissionRecord[];
  agentResultMetrics: AgentResultMetricRecord[];
  agentResultIssues: AgentResultIssueRecord[];
  agentResultArtifacts: AgentResultArtifactRecord[];
}

export const workflowsTable = sqliteTable("workflows", {
  id: text("id").primaryKey(),
  json: text("json").notNull()
});

export const workflowVersionsTable = sqliteTable("workflow_versions", {
  id: text("id").primaryKey(),
  workflowId: text("workflow_id").notNull(),
  version: integer("version").notNull(),
  json: text("json").notNull()
});

export const runsTable = sqliteTable("runs", {
  id: text("id").primaryKey(),
  workflowId: text("workflow_id").notNull(),
  status: text("status").notNull(),
  json: text("json").notNull()
});

export const runNodesTable = sqliteTable("run_nodes", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  workflowNodeId: text("workflow_node_id").notNull(),
  status: text("status").notNull(),
  json: text("json").notNull()
});

export const runEventsTable = sqliteTable("run_events", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  nodeId: text("node_id"),
  type: text("type").notNull(),
  sequence: integer("sequence").notNull(),
  json: text("json").notNull()
});

export const nodeExecutionsTable = sqliteTable("node_executions", {
  id: text("id").primaryKey(), runId: text("run_id").notNull(), nodeId: text("node_id").notNull(), status: text("status").notNull(), json: text("json").notNull()
});
export const flowTokensTable = sqliteTable("flow_tokens", {
  id: text("id").primaryKey(), runId: text("run_id").notNull(), nodeId: text("node_id").notNull(), status: text("status").notNull(), json: text("json").notNull()
});
export const controlScopesTable = sqliteTable("control_scopes", {
  id: text("id").primaryKey(), runId: text("run_id").notNull(), kind: text("kind").notNull(), status: text("status").notNull(), json: text("json").notNull()
});
export const joinArrivalsTable = sqliteTable("join_arrivals", {
  id: text("id").primaryKey(), runId: text("run_id").notNull(), scopeId: text("scope_id").notNull(), joinNodeId: text("join_node_id").notNull(), branchId: text("branch_id").notNull(), json: text("json").notNull()
});
export const dataPacketsTable = sqliteTable("data_packets", {
  id: text("id").primaryKey(), runId: text("run_id").notNull(), executionId: text("execution_id").notNull(), port: text("port").notNull(), json: text("json").notNull()
});
export const stateSnapshotsTable = sqliteTable("state_snapshots", {
  id: text("id").primaryKey(), runId: text("run_id").notNull(), scopeId: text("scope_id").notNull(), version: integer("version").notNull(), json: text("json").notNull()
});
export const stateUpdatesTable = sqliteTable("state_updates", {
  id: text("id").primaryKey(), runId: text("run_id").notNull(), scopeId: text("scope_id").notNull(), executionId: text("execution_id").notNull(), channel: text("channel").notNull(), json: text("json").notNull()
});

export const agentProfilesTable = sqliteTable("agent_profiles", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  json: text("json").notNull()
});

export const agentSessionsTable = sqliteTable("agent_sessions", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  nodeId: text("node_id").notNull(),
  profileId: text("profile_id").notNull(),
  runtimeKind: text("runtime_kind").notNull(),
  status: text("status").notNull(),
  json: text("json").notNull()
});

export const agentMessagesTable = sqliteTable("agent_messages", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  runId: text("run_id").notNull(),
  nodeId: text("node_id").notNull(),
  sequence: integer("sequence").notNull(),
  role: text("role").notNull(),
  json: text("json").notNull()
});

export const agentToolCallsTable = sqliteTable("agent_tool_calls", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  runId: text("run_id").notNull(),
  nodeId: text("node_id").notNull(),
  sequence: integer("sequence").notNull(),
  name: text("name").notNull(),
  status: text("status").notNull(),
  json: text("json").notNull()
});

export const agentMcpCallsTable = sqliteTable("agent_mcp_calls", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  runId: text("run_id").notNull(),
  nodeId: text("node_id").notNull(),
  sequence: integer("sequence").notNull(),
  toolName: text("tool_name").notNull(),
  status: text("status").notNull(),
  json: text("json").notNull()
});

export const agentProtocolEventsTable = sqliteTable("agent_protocol_events", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  runId: text("run_id").notNull(),
  nodeId: text("node_id").notNull(),
  sequence: integer("sequence").notNull(),
  method: text("method").notNull(),
  json: text("json").notNull()
});

export const agentServerRequestsTable = sqliteTable("agent_server_requests", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  runId: text("run_id").notNull(),
  nodeId: text("node_id").notNull(),
  sequence: integer("sequence").notNull(),
  method: text("method").notNull(),
  status: text("status").notNull(),
  json: text("json").notNull()
});

export const agentRuntimeBindingsTable = sqliteTable("agent_runtime_bindings", {
  id: text("id").primaryKey(), sessionId: text("session_id").notNull(), executionId: text("execution_id").notNull(), status: text("status").notNull(), json: text("json").notNull()
});
export const agentResultSubmissionsTable = sqliteTable("agent_result_submissions", {
  id: text("id").primaryKey(), bindingId: text("binding_id").notNull(), executionId: text("execution_id").notNull(), status: text("status").notNull(), revision: integer("revision").notNull(), json: text("json").notNull()
});
export const agentResultMetricsTable = sqliteTable("agent_result_metrics", {
  id: text("id").primaryKey(), bindingId: text("binding_id").notNull(), executionId: text("execution_id").notNull(), json: text("json").notNull()
});
export const agentResultIssuesTable = sqliteTable("agent_result_issues", {
  id: text("id").primaryKey(), bindingId: text("binding_id").notNull(), executionId: text("execution_id").notNull(), json: text("json").notNull()
});
export const agentResultArtifactsTable = sqliteTable("agent_result_artifacts", {
  id: text("id").primaryKey(), bindingId: text("binding_id").notNull(), executionId: text("execution_id").notNull(), json: text("json").notNull()
});

const initialAgentProfiles: AgentProfile[] = [
  {
    id: "codex-default",
    type: "codex",
    runtimeKind: "codex-app-server",
    name: "OpenAI Codex",
    commandPath: "codex",
    appServerArgs: [],
    defaultEnv: {},
    supportedModes: ["oneshot", "interactive"],
    defaultModel: "gpt-5.4-mini",
    approvalPolicy: "never",
    sandboxMode: "danger-full-access",
    networkAccess: true
  }
];

const emptyStore = (): HarnessStoreShape => ({
  workflows: [],
  versions: [],
  runs: [],
  runNodes: [],
  nodeExecutions: [],
  flowTokens: [],
  controlScopes: [],
  joinArrivals: [],
  dataPackets: [],
  stateSnapshots: [],
  stateUpdates: [],
  events: [],
  agentProfiles: structuredClone(initialAgentProfiles),
  agentSessions: [],
  agentMessages: [],
  agentToolCalls: [],
  agentMcpCalls: [],
  agentProtocolEvents: [],
  agentServerRequests: [],
  agentRuntimeBindings: [],
  agentResultSubmissions: [],
  agentResultMetrics: [],
  agentResultIssues: [],
  agentResultArtifacts: []
});

export const createEmptyStoreShape = emptyStore;

// Kept as JsonStore to avoid touching every service constructor; it is SQLite-backed.
export class JsonStore {
  private SQL: SqlJsStatic | undefined;
  private db: Database | undefined;
  private data: HarnessStoreShape | undefined;
  private filePath: string | undefined;
  private mutationQueue: Promise<void> = Promise.resolve();

  async load(): Promise<HarnessStoreShape> {
    if (this.data) return this.data;
    await this.ensureDb();
    this.data = this.readAll();
    if (this.data.agentProfiles.length === 0) {
      this.data.agentProfiles = structuredClone(initialAgentProfiles);
      this.writeAll(this.data);
      await this.save();
    }
    return this.data;
  }

  async mutate<T>(fn: (data: HarnessStoreShape) => T | Promise<T>) {
    const operation = this.mutationQueue.then(async () => {
      const data = await this.load();
      const result = await fn(data);
      this.writeAll(data);
      await this.save();
      return result;
    });
    this.mutationQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async save() {
    if (!this.db) return;
    const filePath = this.getFilePath();
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}`;
    await fsp.writeFile(temporaryPath, Buffer.from(this.db.export()));
    try {
      await fsp.rename(temporaryPath, filePath);
    } catch (error) {
      await fsp.unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  private async ensureDb() {
    if (this.db) return;
    this.SQL = await initSqlJs({ locateFile: sqlJsAssetPath });
    const filePath = this.getFilePath();
    const bytes = fs.existsSync(filePath) ? fs.readFileSync(filePath) : undefined;
    this.db = new this.SQL.Database(bytes);
    drizzle(this.db, {
      schema: {
        workflowsTable,
        workflowVersionsTable,
        runsTable,
        runNodesTable,
        runEventsTable,
        nodeExecutionsTable,
        flowTokensTable,
        controlScopesTable,
        joinArrivalsTable,
        dataPacketsTable,
        stateSnapshotsTable,
        stateUpdatesTable,
        agentProfilesTable,
        agentSessionsTable,
        agentMessagesTable,
        agentToolCallsTable,
        agentMcpCallsTable,
        agentProtocolEventsTable,
        agentServerRequestsTable,
        agentRuntimeBindingsTable,
        agentResultSubmissionsTable,
        agentResultMetricsTable,
        agentResultIssuesTable,
        agentResultArtifactsTable
      }
    });
    this.migrate();
    await this.save();
  }

  private migrate() {
    const db = this.requireDb();
    db.run(`
      CREATE TABLE IF NOT EXISTS workflows (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workflow_versions (id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, version INTEGER NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_nodes (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, workflow_node_id TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_events (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, node_id TEXT, type TEXT NOT NULL, sequence INTEGER NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS node_executions (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, node_id TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS flow_tokens (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, node_id TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS control_scopes (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS join_arrivals (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, scope_id TEXT NOT NULL, join_node_id TEXT NOT NULL, branch_id TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS data_packets (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, execution_id TEXT NOT NULL, port TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state_snapshots (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, scope_id TEXT NOT NULL, version INTEGER NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state_updates (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, scope_id TEXT NOT NULL, execution_id TEXT NOT NULL, channel TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_profiles (id TEXT PRIMARY KEY, type TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_sessions (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, node_id TEXT NOT NULL, profile_id TEXT NOT NULL, runtime_kind TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, run_id TEXT NOT NULL, node_id TEXT NOT NULL, sequence INTEGER NOT NULL, role TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_tool_calls (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, run_id TEXT NOT NULL, node_id TEXT NOT NULL, sequence INTEGER NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_mcp_calls (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, run_id TEXT NOT NULL, node_id TEXT NOT NULL, sequence INTEGER NOT NULL, tool_name TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_protocol_events (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, run_id TEXT NOT NULL, node_id TEXT NOT NULL, sequence INTEGER NOT NULL, method TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_server_requests (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, run_id TEXT NOT NULL, node_id TEXT NOT NULL, sequence INTEGER NOT NULL, method TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_runtime_bindings (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, execution_id TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_result_submissions (id TEXT PRIMARY KEY, binding_id TEXT NOT NULL, execution_id TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_result_metrics (id TEXT PRIMARY KEY, binding_id TEXT NOT NULL, execution_id TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_result_issues (id TEXT PRIMARY KEY, binding_id TEXT NOT NULL, execution_id TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_result_artifacts (id TEXT PRIMARY KEY, binding_id TEXT NOT NULL, execution_id TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      DELETE FROM agent_profiles WHERE id = 'fake-default';
      CREATE INDEX IF NOT EXISTS idx_versions_workflow ON workflow_versions(workflow_id);
      CREATE INDEX IF NOT EXISTS idx_runs_workflow ON runs(workflow_id);
      CREATE INDEX IF NOT EXISTS idx_run_nodes_run ON run_nodes(run_id);
      CREATE INDEX IF NOT EXISTS idx_run_events_run_sequence ON run_events(run_id, sequence);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_node_executions_activation ON node_executions(run_id, json_extract(json, '$.activationKey'), json_extract(json, '$.attempt'));
      CREATE INDEX IF NOT EXISTS idx_flow_tokens_run_status ON flow_tokens(run_id, status);
      CREATE INDEX IF NOT EXISTS idx_control_scopes_run_status ON control_scopes(run_id, status);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_join_arrival_unique ON join_arrivals(scope_id, join_node_id, branch_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_data_packet_port ON data_packets(execution_id, port);
      CREATE INDEX IF NOT EXISTS idx_state_snapshot_run_scope ON state_snapshots(run_id, scope_id, version);
      CREATE INDEX IF NOT EXISTS idx_state_update_execution ON state_updates(execution_id);
      CREATE INDEX IF NOT EXISTS idx_agent_sessions_run_node ON agent_sessions(run_id, node_id);
      CREATE INDEX IF NOT EXISTS idx_agent_messages_session_sequence ON agent_messages(session_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_agent_tool_calls_session_sequence ON agent_tool_calls(session_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_agent_mcp_calls_session_sequence ON agent_mcp_calls(session_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_agent_protocol_events_session_sequence ON agent_protocol_events(session_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_agent_server_requests_session_sequence ON agent_server_requests(session_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_agent_runtime_bindings_execution ON agent_runtime_bindings(execution_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_result_submission_key ON agent_result_submissions(binding_id, json_extract(json, '$.idempotencyKey'));
      CREATE INDEX IF NOT EXISTS idx_agent_result_submissions_execution ON agent_result_submissions(execution_id, revision);
    `);
    this.applyBreakingSchemaVersion();
  }

  private applyBreakingSchemaVersion() {
    const db = this.requireDb();
    const current = db.exec("SELECT value FROM app_meta WHERE key = 'runtime_schema_version'")[0]?.values[0]?.[0];
    if (String(current ?? "") === "5") return;
    db.run(`
      DELETE FROM workflow_versions;
      DELETE FROM workflows;
      DELETE FROM runs;
      DELETE FROM run_nodes;
      DELETE FROM run_events;
      DELETE FROM node_executions;
      DELETE FROM flow_tokens;
      DELETE FROM control_scopes;
      DELETE FROM join_arrivals;
      DELETE FROM data_packets;
      DELETE FROM state_snapshots;
      DELETE FROM state_updates;
      DELETE FROM agent_sessions;
      DELETE FROM agent_messages;
      DELETE FROM agent_tool_calls;
      DELETE FROM agent_mcp_calls;
      DELETE FROM agent_protocol_events;
      DELETE FROM agent_server_requests;
      DELETE FROM agent_runtime_bindings;
      DELETE FROM agent_result_submissions;
      DELETE FROM agent_result_metrics;
      DELETE FROM agent_result_issues;
      DELETE FROM agent_result_artifacts;
      INSERT OR REPLACE INTO app_meta (key, value) VALUES ('runtime_schema_version', '5');
    `);
  }

  private readAll(): HarnessStoreShape {
    const data = emptyStore();
    data.workflows = this.readJsonRows<WorkflowRecord>("SELECT json FROM workflows ORDER BY json_extract(json, '$.updatedAt') DESC");
    data.versions = this.readJsonRows<WorkflowVersionRecord>("SELECT json FROM workflow_versions ORDER BY workflow_id, version");
    data.runs = this.readJsonRows<RunRecord>("SELECT json FROM runs ORDER BY json_extract(json, '$.createdAt') DESC");
    data.runNodes = this.readJsonRows<RunNodeRecord>("SELECT json FROM run_nodes");
    data.events = this.readJsonRows<RunEvent>("SELECT json FROM run_events ORDER BY run_id, sequence");
    data.nodeExecutions = this.readJsonRows<NodeExecutionRecord>("SELECT json FROM node_executions ORDER BY run_id, json_extract(json, '$.createdAt')");
    data.flowTokens = this.readJsonRows<FlowTokenRecord>("SELECT json FROM flow_tokens ORDER BY run_id, json_extract(json, '$.createdAt')");
    data.controlScopes = this.readJsonRows<ControlScopeRecord>("SELECT json FROM control_scopes ORDER BY run_id, json_extract(json, '$.createdAt')");
    data.joinArrivals = this.readJsonRows<JoinArrivalRecord>("SELECT json FROM join_arrivals ORDER BY run_id, json_extract(json, '$.arrivedAt')");
    data.dataPackets = this.readJsonRows<DataPacketRecord>("SELECT json FROM data_packets ORDER BY run_id, json_extract(json, '$.createdAt')");
    data.stateSnapshots = this.readJsonRows<StateSnapshotRecord>("SELECT json FROM state_snapshots ORDER BY run_id, scope_id, version");
    data.stateUpdates = this.readJsonRows<StateUpdateRecord>("SELECT json FROM state_updates ORDER BY run_id, json_extract(json, '$.createdAt')");
    data.agentProfiles = this.readJsonRows<AgentProfile>("SELECT json FROM agent_profiles ORDER BY id");
    data.agentSessions = this.readJsonRows<AgentSessionRecord>("SELECT json FROM agent_sessions ORDER BY json_extract(json, '$.createdAt') DESC");
    data.agentMessages = this.readJsonRows<AgentMessageRecord>("SELECT json FROM agent_messages ORDER BY session_id, sequence");
    data.agentToolCalls = this.readJsonRows<AgentToolCallRecord>("SELECT json FROM agent_tool_calls ORDER BY session_id, sequence");
    data.agentMcpCalls = this.readJsonRows<AgentMcpCallRecord>("SELECT json FROM agent_mcp_calls ORDER BY session_id, sequence");
    data.agentProtocolEvents = this.readJsonRows<AgentProtocolEventRecord>("SELECT json FROM agent_protocol_events ORDER BY session_id, sequence");
    data.agentServerRequests = this.readJsonRows<AgentServerRequestRecord>("SELECT json FROM agent_server_requests ORDER BY session_id, sequence");
    data.agentRuntimeBindings = this.readJsonRows<AgentRuntimeBindingRecord>("SELECT json FROM agent_runtime_bindings ORDER BY json_extract(json, '$.createdAt')");
    data.agentResultSubmissions = this.readJsonRows<AgentResultSubmissionRecord>("SELECT json FROM agent_result_submissions ORDER BY binding_id, revision");
    data.agentResultMetrics = this.readJsonRows<AgentResultMetricRecord>("SELECT json FROM agent_result_metrics ORDER BY json_extract(json, '$.createdAt')");
    data.agentResultIssues = this.readJsonRows<AgentResultIssueRecord>("SELECT json FROM agent_result_issues ORDER BY json_extract(json, '$.createdAt')");
    data.agentResultArtifacts = this.readJsonRows<AgentResultArtifactRecord>("SELECT json FROM agent_result_artifacts ORDER BY json_extract(json, '$.createdAt')");
    return data;
  }

  private writeAll(data: HarnessStoreShape) {
    const db = this.requireDb();
    db.run("BEGIN");
    try {
      db.run("DELETE FROM workflows");
      db.run("DELETE FROM workflow_versions");
      db.run("DELETE FROM runs");
      db.run("DELETE FROM run_nodes");
      db.run("DELETE FROM run_events");
      db.run("DELETE FROM node_executions");
      db.run("DELETE FROM flow_tokens");
      db.run("DELETE FROM control_scopes");
      db.run("DELETE FROM join_arrivals");
      db.run("DELETE FROM data_packets");
      db.run("DELETE FROM state_snapshots");
      db.run("DELETE FROM state_updates");
      db.run("DELETE FROM agent_profiles");
      db.run("DELETE FROM agent_sessions");
      db.run("DELETE FROM agent_messages");
      db.run("DELETE FROM agent_tool_calls");
      db.run("DELETE FROM agent_mcp_calls");
      db.run("DELETE FROM agent_protocol_events");
      db.run("DELETE FROM agent_server_requests");
      db.run("DELETE FROM agent_runtime_bindings");
      db.run("DELETE FROM agent_result_submissions");
      db.run("DELETE FROM agent_result_metrics");
      db.run("DELETE FROM agent_result_issues");
      db.run("DELETE FROM agent_result_artifacts");
      for (const workflow of data.workflows) this.upsert("workflows", ["id", "json"], [workflow.id, JSON.stringify(workflow)]);
      for (const version of data.versions) {
        this.upsert("workflow_versions", ["id", "workflow_id", "version", "json"], [version.id, version.workflowId, version.version, JSON.stringify(version)]);
      }
      for (const run of data.runs) this.upsert("runs", ["id", "workflow_id", "status", "json"], [run.id, run.workflowId, run.status, JSON.stringify(run)]);
      for (const node of data.runNodes) {
        this.upsert("run_nodes", ["id", "run_id", "workflow_node_id", "status", "json"], [
          node.id,
          node.runId,
          node.workflowNodeId,
          node.status,
          JSON.stringify(node)
        ]);
      }
      for (const event of data.events) {
        this.upsert("run_events", ["id", "run_id", "node_id", "type", "sequence", "json"], [
          event.id,
          event.runId,
          event.nodeId ?? null,
          event.type,
          event.sequence,
          JSON.stringify(event)
        ]);
      }
      for (const execution of data.nodeExecutions) this.upsert("node_executions", ["id", "run_id", "node_id", "status", "json"], [execution.id, execution.runId, execution.workflowNodeId, execution.status, JSON.stringify(execution)]);
      for (const token of data.flowTokens) this.upsert("flow_tokens", ["id", "run_id", "node_id", "status", "json"], [token.id, token.runId, token.targetNodeId, token.status, JSON.stringify(token)]);
      for (const scope of data.controlScopes) this.upsert("control_scopes", ["id", "run_id", "kind", "status", "json"], [scope.id, scope.runId, scope.kind, scope.status, JSON.stringify(scope)]);
      for (const arrival of data.joinArrivals) this.upsert("join_arrivals", ["id", "run_id", "scope_id", "join_node_id", "branch_id", "json"], [arrival.id, arrival.runId, arrival.scopeId, arrival.joinNodeId, arrival.branchId, JSON.stringify(arrival)]);
      for (const packet of data.dataPackets) this.upsert("data_packets", ["id", "run_id", "execution_id", "port", "json"], [packet.id, packet.runId, packet.executionId, packet.port, JSON.stringify(packet)]);
      for (const snapshot of data.stateSnapshots) this.upsert("state_snapshots", ["id", "run_id", "scope_id", "version", "json"], [snapshot.id, snapshot.runId, snapshot.scopeId, snapshot.version, JSON.stringify(snapshot)]);
      for (const update of data.stateUpdates) this.upsert("state_updates", ["id", "run_id", "scope_id", "execution_id", "channel", "json"], [update.id, update.runId, update.scopeId, update.executionId, update.channel, JSON.stringify(update)]);
      for (const profile of data.agentProfiles) this.upsert("agent_profiles", ["id", "type", "json"], [profile.id, profile.type, JSON.stringify(profile)]);
      for (const session of data.agentSessions) {
        this.upsert("agent_sessions", ["id", "run_id", "node_id", "profile_id", "runtime_kind", "status", "json"], [
          session.id,
          session.runId,
          session.nodeId,
          session.profileId,
          session.runtimeKind,
          session.status,
          JSON.stringify(session)
        ]);
      }
      for (const message of data.agentMessages) {
        this.upsert("agent_messages", ["id", "session_id", "run_id", "node_id", "sequence", "role", "json"], [
          message.id,
          message.sessionId,
          message.runId,
          message.nodeId,
          message.sequence,
          message.role,
          JSON.stringify(message)
        ]);
      }
      for (const toolCall of data.agentToolCalls) {
        this.upsert("agent_tool_calls", ["id", "session_id", "run_id", "node_id", "sequence", "name", "status", "json"], [
          toolCall.id,
          toolCall.sessionId,
          toolCall.runId,
          toolCall.nodeId,
          toolCall.sequence,
          toolCall.name,
          toolCall.status,
          JSON.stringify(toolCall)
        ]);
      }
      for (const mcpCall of data.agentMcpCalls) {
        this.upsert("agent_mcp_calls", ["id", "session_id", "run_id", "node_id", "sequence", "tool_name", "status", "json"], [
          mcpCall.id,
          mcpCall.sessionId,
          mcpCall.runId,
          mcpCall.nodeId,
          mcpCall.sequence,
          mcpCall.toolName,
          mcpCall.status,
          JSON.stringify(mcpCall)
        ]);
      }
      for (const event of data.agentProtocolEvents) {
        this.upsert("agent_protocol_events", ["id", "session_id", "run_id", "node_id", "sequence", "method", "json"], [
          event.id, event.sessionId, event.runId, event.nodeId, event.sequence, event.method, JSON.stringify(event)
        ]);
      }
      for (const request of data.agentServerRequests) {
        this.upsert("agent_server_requests", ["id", "session_id", "run_id", "node_id", "sequence", "method", "status", "json"], [
          request.id, request.sessionId, request.runId, request.nodeId, request.sequence, request.method, request.status, JSON.stringify(request)
        ]);
      }
      for (const binding of data.agentRuntimeBindings) this.upsert("agent_runtime_bindings", ["id", "session_id", "execution_id", "status", "json"], [binding.id, binding.sessionId, binding.executionId, binding.status, JSON.stringify(binding)]);
      for (const submission of data.agentResultSubmissions) this.upsert("agent_result_submissions", ["id", "binding_id", "execution_id", "status", "revision", "json"], [submission.id, submission.bindingId, submission.executionId, submission.status, submission.revision, JSON.stringify(submission)]);
      for (const metric of data.agentResultMetrics) this.upsert("agent_result_metrics", ["id", "binding_id", "execution_id", "json"], [metric.id, metric.bindingId, metric.executionId, JSON.stringify(metric)]);
      for (const issue of data.agentResultIssues) this.upsert("agent_result_issues", ["id", "binding_id", "execution_id", "json"], [issue.id, issue.bindingId, issue.executionId, JSON.stringify(issue)]);
      for (const artifact of data.agentResultArtifacts) this.upsert("agent_result_artifacts", ["id", "binding_id", "execution_id", "json"], [artifact.id, artifact.bindingId, artifact.executionId, JSON.stringify(artifact)]);
      db.run("COMMIT");
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
  }

  private upsert(table: string, columns: string[], values: SqlValue[]) {
    const placeholders = columns.map(() => "?").join(", ");
    this.requireDb().run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`, values);
  }

  private readJsonRows<T>(sql: string): T[] {
    const result = this.requireDb().exec(sql)[0];
    if (!result) return [];
    return result.values.map((row) => JSON.parse(String(row[0])) as T);
  }

  private requireDb() {
    if (!this.db) throw new Error("SQLite store is not initialized.");
    return this.db;
  }

  private getFilePath() {
    this.filePath ??= path.join(app.getPath("userData"), "any-harness.sqlite");
    return this.filePath;
  }
}

import { app } from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from "sql.js";
import { drizzle } from "drizzle-orm/sql-js";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { AgentProfile, RunEvent, RunNodeRecord, RunRecord, WorkflowRecord, WorkflowVersionRecord } from "../../shared/types";

export interface HarnessStoreShape {
  workflows: WorkflowRecord[];
  versions: WorkflowVersionRecord[];
  runs: RunRecord[];
  runNodes: RunNodeRecord[];
  events: RunEvent[];
  agentProfiles: AgentProfile[];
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

export const agentProfilesTable = sqliteTable("agent_profiles", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  json: text("json").notNull()
});

const initialAgentProfiles: AgentProfile[] = [
  {
    id: "fake-default",
    type: "fake",
    name: "Fake Local Agent",
    commandPath: "fake-agent",
    defaultArgs: [],
    defaultEnv: {},
    supportedModes: ["oneshot"]
  },
  {
    id: "codex-default",
    type: "codex",
    name: "OpenAI Codex",
    commandPath: "codex",
    defaultArgs: [],
    defaultEnv: {},
    supportedModes: ["oneshot", "interactive"]
  },
  {
    id: "claude-default",
    type: "claude",
    name: "Claude Code",
    commandPath: "claude",
    defaultArgs: ["-p"],
    defaultEnv: {},
    supportedModes: ["oneshot", "interactive"]
  },
  {
    id: "opencode-default",
    type: "opencode",
    name: "OpenCode",
    commandPath: "opencode",
    defaultArgs: [],
    defaultEnv: {},
    supportedModes: ["oneshot", "interactive"]
  }
];

const emptyStore = (): HarnessStoreShape => ({
  workflows: [],
  versions: [],
  runs: [],
  runNodes: [],
  events: [],
  agentProfiles: structuredClone(initialAgentProfiles)
});

// Kept as JsonStore to avoid touching every service constructor; it is SQLite-backed.
export class JsonStore {
  private SQL: SqlJsStatic | undefined;
  private db: Database | undefined;
  private data: HarnessStoreShape | undefined;
  private filePath: string | undefined;

  async load(): Promise<HarnessStoreShape> {
    if (this.data) return this.data;
    await this.ensureDb();
    this.data = this.readAll();
    if (this.data.agentProfiles.length === 0) {
      await this.mutate((data) => {
        data.agentProfiles = structuredClone(initialAgentProfiles);
      });
    }
    return this.data;
  }

  async mutate<T>(fn: (data: HarnessStoreShape) => T | Promise<T>) {
    const data = await this.load();
    const result = await fn(data);
    this.writeAll(data);
    await this.save();
    return result;
  }

  async save() {
    if (!this.db) return;
    const filePath = this.getFilePath();
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    await fsp.writeFile(filePath, Buffer.from(this.db.export()));
  }

  private async ensureDb() {
    if (this.db) return;
    this.SQL = await initSqlJs({ locateFile: (file) => path.join(process.cwd(), "node_modules", "sql.js", "dist", file) });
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
        agentProfilesTable
      }
    });
    this.migrate();
    await this.importLegacyJsonIfNeeded();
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
      CREATE TABLE IF NOT EXISTS agent_profiles (id TEXT PRIMARY KEY, type TEXT NOT NULL, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_versions_workflow ON workflow_versions(workflow_id);
      CREATE INDEX IF NOT EXISTS idx_runs_workflow ON runs(workflow_id);
      CREATE INDEX IF NOT EXISTS idx_run_nodes_run ON run_nodes(run_id);
      CREATE INDEX IF NOT EXISTS idx_run_events_run_sequence ON run_events(run_id, sequence);
    `);
  }

  private readAll(): HarnessStoreShape {
    const data = emptyStore();
    data.workflows = this.readJsonRows<WorkflowRecord>("SELECT json FROM workflows ORDER BY json_extract(json, '$.updatedAt') DESC");
    data.versions = this.readJsonRows<WorkflowVersionRecord>("SELECT json FROM workflow_versions ORDER BY workflow_id, version");
    data.runs = this.readJsonRows<RunRecord>("SELECT json FROM runs ORDER BY json_extract(json, '$.createdAt') DESC");
    data.runNodes = this.readJsonRows<RunNodeRecord>("SELECT json FROM run_nodes");
    data.events = this.readJsonRows<RunEvent>("SELECT json FROM run_events ORDER BY run_id, sequence");
    data.agentProfiles = this.readJsonRows<AgentProfile>("SELECT json FROM agent_profiles ORDER BY id");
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
      db.run("DELETE FROM agent_profiles");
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
      for (const profile of data.agentProfiles) this.upsert("agent_profiles", ["id", "type", "json"], [profile.id, profile.type, JSON.stringify(profile)]);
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

  private async importLegacyJsonIfNeeded() {
    const legacyPath = path.join(app.getPath("userData"), "any-harness-prototype.json");
    if (!fs.existsSync(legacyPath)) return;
    const existing = this.requireDb().exec("SELECT COUNT(*) FROM workflows")[0]?.values[0]?.[0];
    if (Number(existing) > 0) return;
    try {
      const legacy = JSON.parse(await fsp.readFile(legacyPath, "utf8")) as Partial<HarnessStoreShape>;
      this.writeAll({ ...emptyStore(), ...legacy, agentProfiles: legacy.agentProfiles?.length ? legacy.agentProfiles : structuredClone(initialAgentProfiles) });
    } catch {
      // Legacy import is best-effort.
    }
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

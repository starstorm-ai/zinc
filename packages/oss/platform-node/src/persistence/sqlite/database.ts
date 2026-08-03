import fs from "node:fs/promises";
import path from "node:path";
import initSqlJs, { type Database, type SqlValue } from "sql.js";

export type SqlParameters = Record<string, SqlValue> | SqlValue[];

export interface SqliteSession {
  run(sql: string, parameters?: SqlParameters): void;
  get<T>(sql: string, parameters?: SqlParameters): T | undefined;
  all<T>(sql: string, parameters?: SqlParameters): T[];
}

export interface SqliteDatabaseOptions {
  filePath: string;
  wasmPath: string;
}

/**
 * A small sql.js host with serialized access and atomic file persistence.
 * It intentionally owns no Electron concerns and can be embedded in any Node app.
 */
export class SqliteDatabase {
  private database?: Database;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: SqliteDatabaseOptions) {}

  async open(): Promise<void> {
    await this.exclusive(async () => {
      if (this.database) return;
      const SQL = await initSqlJs({ locateFile: () => this.options.wasmPath });
      const bytes = await fs.readFile(this.options.filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      this.database = bytes ? new SQL.Database(bytes) : new SQL.Database();
      this.initializeSchema(this.database);
      await this.persist();
    });
  }

  async close(): Promise<void> {
    await this.exclusive(async () => {
      if (!this.database) return;
      await this.persist();
      this.database.close();
      this.database = undefined;
    });
  }

  read<T>(reader: (session: SqliteSession) => T): Promise<T> {
    return this.exclusive(() => reader(this.session()));
  }

  transaction<T>(writer: (session: SqliteSession) => T | Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const database = this.requireDatabase();
      database.run("BEGIN IMMEDIATE");
      try {
        const result = await writer(this.session());
        database.run("COMMIT");
        await this.persist();
        return result;
      } catch (error) {
        database.run("ROLLBACK");
        throw error;
      }
    });
  }

  private initializeSchema(database: Database): void {
    database.run(`
      CREATE TABLE IF NOT EXISTS workspace_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workflow_documents (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        revision INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workflow_publications (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workflow_publications_workflow
        ON workflow_publications(workflow_id, version);
      CREATE TABLE IF NOT EXISTS execution_aggregates (
        run_id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        status TEXT NOT NULL,
        revision INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS execution_aggregates_workflow
        ON execution_aggregates(workflow_id);
      CREATE TABLE IF NOT EXISTS platform_agent_state (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
    `);
    database.run(
      "INSERT OR REPLACE INTO workspace_meta(key, value) VALUES (?, ?)",
      ["schema_version", "1"],
    );
  }

  private session(): SqliteSession {
    const database = this.requireDatabase();
    return {
      run(sql, parameters) {
        if (parameters) database.run(sql, parameters);
        else database.run(sql);
      },
      get<T>(sql: string, parameters?: SqlParameters): T | undefined {
        return query<T>(database, sql, parameters)[0];
      },
      all<T>(sql: string, parameters?: SqlParameters): T[] {
        return query<T>(database, sql, parameters);
      },
    };
  }

  private requireDatabase(): Database {
    if (!this.database) throw new Error("SqliteDatabase.open() must be called before use");
    return this.database;
  }

  private async persist(): Promise<void> {
    const database = this.requireDatabase();
    await fs.mkdir(path.dirname(this.options.filePath), { recursive: true });
    const temporaryPath = `${this.options.filePath}.tmp`;
    await fs.writeFile(temporaryPath, database.export());
    await fs.rename(temporaryPath, this.options.filePath);
  }

  private exclusive<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
}

function query<T>(database: Database, sql: string, parameters?: SqlParameters): T[] {
  const statement = database.prepare(sql);
  try {
    if (parameters) statement.bind(parameters);
    const rows: T[] = [];
    while (statement.step()) rows.push(statement.getAsObject() as T);
    return rows;
  } finally {
    statement.free();
  }
}

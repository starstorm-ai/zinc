import { DomainError } from "@any-harness/core";
import type { WorkflowRecord, WorkflowRepository, WorkflowVersion } from "@any-harness/workflow";
import type { SqliteDatabase } from "./database";
import { decodeJson, encodeJson } from "./json";

interface JsonRow { json: string }
interface RevisionRow { revision: number }

export class SqliteWorkflowRepository implements WorkflowRepository {
  constructor(private readonly database: SqliteDatabase) {}

  list(query: { includeArchived?: boolean } = {}): Promise<WorkflowRecord[]> {
    return this.database.read((session) => {
      const rows = query.includeArchived
        ? session.all<JsonRow>("SELECT json FROM workflow_documents ORDER BY id")
        : session.all<JsonRow>("SELECT json FROM workflow_documents WHERE status <> ? ORDER BY id", ["archived"]);
      return rows.map((row) => decodeJson<WorkflowRecord>(row.json));
    });
  }

  get(id: string): Promise<WorkflowRecord | undefined> {
    return this.database.read((session) => {
      const row = session.get<JsonRow>("SELECT json FROM workflow_documents WHERE id = ?", [id]);
      return row ? decodeJson<WorkflowRecord>(row.json) : undefined;
    });
  }

  save(record: WorkflowRecord, expectedRevision?: number): Promise<WorkflowRecord> {
    return this.database.transaction((session) => {
      const current = session.get<RevisionRow>("SELECT revision FROM workflow_documents WHERE id = ?", [record.id]);
      if (expectedRevision !== undefined && current?.revision !== expectedRevision) {
        throw new DomainError("WORKFLOW_REVISION_CONFLICT", `Workflow ${record.id} changed concurrently`, {
          workflowId: record.id,
          expectedRevision,
          actualRevision: current?.revision ?? -1,
        });
      }
      if (current && record.revision < current.revision) {
        throw new DomainError("WORKFLOW_REVISION_REGRESSION", `Workflow ${record.id} cannot move to an older revision`);
      }
      session.run(
        `INSERT INTO workflow_documents(id, status, revision, json) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, revision = excluded.revision, json = excluded.json`,
        [record.id, record.status, record.revision, encodeJson(record)],
      );
      return structuredClone(record);
    });
  }

  delete(id: string): Promise<void> {
    return this.database.transaction((session) => {
      session.run("DELETE FROM workflow_publications WHERE workflow_id = ?", [id]);
      session.run("DELETE FROM workflow_documents WHERE id = ?", [id]);
    });
  }

  listVersions(workflowId: string): Promise<WorkflowVersion[]> {
    return this.database.read((session) => session
      .all<JsonRow>("SELECT json FROM workflow_publications WHERE workflow_id = ? ORDER BY version", [workflowId])
      .map((row) => decodeJson<WorkflowVersion>(row.json)));
  }

  getVersion(versionId: string): Promise<WorkflowVersion | undefined> {
    return this.database.read((session) => {
      const row = session.get<JsonRow>("SELECT json FROM workflow_publications WHERE id = ?", [versionId]);
      return row ? decodeJson<WorkflowVersion>(row.json) : undefined;
    });
  }

  saveVersion(version: WorkflowVersion): Promise<void> {
    return this.database.transaction((session) => {
      session.run(
        `INSERT INTO workflow_publications(id, workflow_id, version, json) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
        [version.id, version.workflowId, version.version, encodeJson(version)],
      );
    });
  }
}

import { DomainError } from "@any-harness/core";
import type { WorkflowRecord, WorkflowRepository, WorkflowVersion } from "@any-harness/workflow";

export class MemoryWorkflowRepository implements WorkflowRepository {
  private readonly workflows = new Map<string, WorkflowRecord>();
  private readonly versions = new Map<string, WorkflowVersion>();

  async list(query: { includeArchived?: boolean } = {}): Promise<WorkflowRecord[]> {
    return clone([...this.workflows.values()].filter((item) => query.includeArchived || item.status !== "archived"));
  }

  async get(id: string): Promise<WorkflowRecord | undefined> {
    const value = this.workflows.get(id);
    return value ? clone(value) : undefined;
  }

  async save(record: WorkflowRecord, expectedRevision?: number): Promise<WorkflowRecord> {
    const current = this.workflows.get(record.id);
    if (expectedRevision !== undefined && current?.revision !== expectedRevision) {
      throw new DomainError("WORKFLOW_REVISION_CONFLICT", `Workflow ${record.id} changed concurrently`);
    }
    if (current && record.revision < current.revision) {
      throw new DomainError("WORKFLOW_REVISION_REGRESSION", `Workflow ${record.id} cannot move to an older revision`);
    }
    this.workflows.set(record.id, clone(record));
    return clone(record);
  }

  async delete(id: string): Promise<void> {
    this.workflows.delete(id);
    for (const [versionId, version] of this.versions) if (version.workflowId === id) this.versions.delete(versionId);
  }

  async listVersions(workflowId: string): Promise<WorkflowVersion[]> {
    return clone([...this.versions.values()].filter((item) => item.workflowId === workflowId).sort((a, b) => a.version - b.version));
  }

  async getVersion(versionId: string): Promise<WorkflowVersion | undefined> {
    const value = this.versions.get(versionId);
    return value ? clone(value) : undefined;
  }

  async saveVersion(version: WorkflowVersion): Promise<void> {
    this.versions.set(version.id, clone(version));
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

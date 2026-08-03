import type { CapabilityId, JsonSchema, JsonValue } from "@any-harness/core";
import type { WorkflowNodeSpec } from "@any-harness/node-schema";

export const WORKFLOW_SCHEMA_VERSION = 1 as const;

export type WorkflowStatus = "draft" | "published" | "archived";

export interface WorkflowEdgeSpec {
  id: string;
  from: string;
  to: string;
  outlet: string;
}

export interface StateChannelContract {
  schema: JsonSchema;
  initial?: JsonValue;
  scope: "run" | "controlScope";
  reducer:
    | { kind: "replace" }
    | { kind: "append"; input: "item" | "items" }
    | { kind: "sum" }
    | { kind: "min" | "max" }
    | { kind: "mergeObject"; collision: "reject" | "first" | "last" }
    | { kind: "setByKey"; key: string; collision: "reject" | "first" | "last" };
}

export interface WorkflowStateSpec {
  channels: Record<string, StateChannelContract>;
}

export interface WorkflowSettings {
  maxConcurrency: number;
  defaultTimeoutMs: number;
  workspaceMode: "shared" | "isolatedPerRun" | "isolatedPerBranch";
}

export interface WorkflowDefinition {
  id: string;
  revision: number;
  name: string;
  description?: string;
  nodes: WorkflowNodeSpec[];
  edges: WorkflowEdgeSpec[];
  state?: WorkflowStateSpec;
  settings: WorkflowSettings;
}

export interface WorkflowLayout {
  nodes: Record<string, { x: number; y: number }>;
}

export interface WorkflowMetadata {
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowDocument {
  schemaVersion: typeof WORKFLOW_SCHEMA_VERSION;
  definition: WorkflowDefinition;
  layout?: WorkflowLayout;
  metadata?: WorkflowMetadata;
}

export interface EditableWorkflowGraph {
  id: string;
  name: string;
  nodes: Array<WorkflowNodeSpec & { x: number; y: number }>;
  edges: WorkflowEdgeSpec[];
  state?: WorkflowStateSpec;
  settings: WorkflowSettings;
}

export interface WorkflowRecord {
  id: string;
  revision: number;
  status: WorkflowStatus;
  document: WorkflowDocument;
  projectId?: string;
  filePath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowDiagnostic {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  path?: string;
  nodeId?: string;
  edgeId?: string;
}

export interface WorkflowValidationResult {
  ok: boolean;
  diagnostics: WorkflowDiagnostic[];
  errors: string[];
  warnings: string[];
}

export interface CompiledWorkflow {
  schemaVersion: typeof WORKFLOW_SCHEMA_VERSION;
  revision: number;
  id: string;
  name: string;
  description: string;
  state?: WorkflowStateSpec;
  nodes: WorkflowNodeSpec[];
  edges: WorkflowEdgeSpec[];
  settings: WorkflowSettings;
  requiredCapabilities: CapabilityId[];
  contentHash: string;
}

export interface WorkflowVersion {
  id: string;
  workflowId: string;
  version: number;
  compiledWorkflow: CompiledWorkflow;
  validation: WorkflowValidationResult;
  createdAt: string;
}

export interface WorkflowRepository {
  list(query?: { includeArchived?: boolean }): Promise<WorkflowRecord[]>;
  get(id: string): Promise<WorkflowRecord | undefined>;
  save(record: WorkflowRecord, expectedRevision?: number): Promise<WorkflowRecord>;
  delete(id: string): Promise<void>;
  listVersions(workflowId: string): Promise<WorkflowVersion[]>;
  getVersion(versionId: string): Promise<WorkflowVersion | undefined>;
  saveVersion(version: WorkflowVersion): Promise<void>;
}

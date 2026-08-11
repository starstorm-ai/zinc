import type { JsonSchema, JsonValue } from "@any-harness/core";
import type { NodeKind, WorkflowNodeSpec } from "@any-harness/node-schema";
import type { ExecutionEvent, ExecutionRun, ExecutionSnapshot, NodeExecutionActions } from "@any-harness/execution-engine";
import type {
  EditableWorkflowGraph,
  WorkflowDocument,
  WorkflowRecord,
  WorkflowOperation,
  WorkflowValidationResult,
  WorkflowVersion,
} from "@any-harness/workflow";
export type { WorkflowOperation } from "@any-harness/workflow";

export interface NodeSchemaView {
  kind: NodeKind;
  oldestSupportedVersion: number;
  latestVersion: number;
  displayName: string;
  description?: string;
  category: string;
  configSchema: JsonSchema;
  requiredCapabilities: readonly string[];
  defaultNode: WorkflowNodeSpec;
}

export interface NodeApi {
  list(): Promise<NodeSchemaView[]>;
  getSchema(input: { kind: NodeKind; version?: number }): Promise<NodeSchemaView>;
}

export interface WorkflowApi {
  create(input?: { name?: string; description?: string; graph?: EditableWorkflowGraph; projectId?: string }): Promise<WorkflowRecord>;
  get(input: { workflowId: string }): Promise<WorkflowRecord>;
  list(input?: { includeArchived?: boolean }): Promise<WorkflowRecord[]>;
  apply(input: { workflowId: string; expectedRevision: number; operations: readonly WorkflowOperation[] }): Promise<WorkflowRecord>;
  validate(input: { workflowId: string }): Promise<WorkflowValidationResult>;
  validateGraph(input: { graph: EditableWorkflowGraph }): Promise<WorkflowValidationResult>;
  publish(input: { workflowId: string; expectedRevision: number }): Promise<WorkflowVersion>;
  export(input: { workflowId: string }): Promise<WorkflowDocument>;
  rename(input: { workflowId: string; expectedRevision: number; name?: string; description?: string }): Promise<WorkflowRecord>;
  duplicate(input: { workflowId: string }): Promise<WorkflowRecord>;
  archive(input: { workflowId: string; expectedRevision: number }): Promise<WorkflowRecord>;
  assignProjectFile(input: { workflowId: string; projectId: string; filePath: string }): Promise<WorkflowRecord>;
  importProjectDocument(input: { projectId: string; filePath: string; document: WorkflowDocument }): Promise<WorkflowRecord>;
  delete(input: { workflowId: string }): Promise<void>;
}

export interface ExecutionApi {
  start(input: { workflowId: string; startNodeId: string; payload: JsonValue; submittedInput?: JsonValue; inputSource?: "manual" | "node"; agentThreadId?: string }): Promise<ExecutionRun>;
  get(input: { runId: string }): Promise<ExecutionSnapshot>;
  list(): Promise<ExecutionRun[]>;
  getNodeActions(input: { workflowId: string; nodeId: string; runId?: string }): Promise<NodeExecutionActions>;
  pause(input: { runId: string }): Promise<ExecutionRun>;
  continueRun(input: { runId: string }): Promise<ExecutionRun>;
  step(input: { runId: string }): Promise<ExecutionRun>;
  rerun(input: { runId: string; clearedAgentThreadIds?: Record<string, string> }): Promise<ExecutionRun>;
  retryAttempt(input: { runId: string; attemptId: string }): Promise<ExecutionRun>;
  cancel(input: { runId: string; reason?: string }): Promise<void>;
  retry(input: { runId: string; nodeId: string }): Promise<void>;
  resume(input: { runId: string; nodeId: string }): Promise<void>;
  resolveWait(input: { runId: string; nodeId: string; decision: "approved" | "rejected" }): Promise<void>;
}

export type HarnessEvent =
  | { type: "execution.event"; event: ExecutionEvent }
  | { type: "execution.updated"; runId: string };

export type HarnessEventListener = (event: HarnessEvent) => void;

export interface HarnessClient {
  readonly nodes: NodeApi;
  readonly workflows: WorkflowApi;
  readonly executions: ExecutionApi;
  subscribe(listener: HarnessEventListener): () => void;
  recover(): Promise<void>;
  close(): Promise<void>;
}

import type { JsonValue } from "@any-harness/core";
import type { ExecutionEvent, ExecutionRun, ExecutionSnapshot } from "@any-harness/execution-engine";
import type { AgentDetection } from "@any-harness/sdk/api";
import type { EditableWorkflowGraph, WorkflowRecord, WorkflowValidationResult } from "@any-harness/workflow";
import type { ProjectRecord } from "./project.contract";

export interface AnyHarnessApi {
  listWorkflows(query?: { includeArchived?: boolean }): Promise<WorkflowRecord[]>;
  getWorkflow(workflowId: string): Promise<WorkflowRecord>;
  updateWorkflowDraft(workflowId: string, expectedRevision: number, graph: EditableWorkflowGraph): Promise<WorkflowRecord>;
  addWorkflowNode(workflowId: string, expectedRevision: number, input: unknown): Promise<WorkflowRecord>;
  updateWorkflowNode(workflowId: string, expectedRevision: number, nodeId: string, patch: unknown): Promise<WorkflowRecord>;
  deleteWorkflowNode(workflowId: string, expectedRevision: number, nodeId: string): Promise<WorkflowRecord>;
  addWorkflowEdge(workflowId: string, expectedRevision: number, input: unknown): Promise<WorkflowRecord>;
  updateWorkflowEdge(workflowId: string, expectedRevision: number, edgeId: string, patch: unknown): Promise<WorkflowRecord>;
  deleteWorkflowEdge(workflowId: string, expectedRevision: number, edgeId: string): Promise<WorkflowRecord>;
  renameWorkflow(workflowId: string, expectedRevision: number, input: { name?: string; description?: string }): Promise<WorkflowRecord>;
  duplicateWorkflow(workflowId: string): Promise<WorkflowRecord>;
  archiveWorkflow(workflowId: string, expectedRevision: number): Promise<WorkflowRecord>;
  deleteWorkflow(workflowId: string): Promise<void>;
  validateWorkflow(graph: EditableWorkflowGraph): Promise<WorkflowValidationResult>;
  validateWorkflowDraft(workflowId: string): Promise<WorkflowValidationResult>;
  listProjects(): Promise<ProjectRecord[]>;
  addProject(projectPath: string): Promise<ProjectRecord>;
  refreshProject(projectId: string): Promise<ProjectRecord>;
  createWorkflow(projectId: string, input?: { name?: string; description?: string }): Promise<WorkflowRecord>;
  importWorkflow(projectId: string, workflowPath: string): Promise<WorkflowRecord>;
  removeProject(projectId: string): Promise<void>;
  selectProjectDirectory(): Promise<string | undefined>;
  selectWorkflowFile(defaultPath?: string): Promise<string | undefined>;
  startRun(input: {
    workflowId: string;
    startNodeId: string;
    payload: JsonValue;
    agentThreadId?: string;
  }): Promise<ExecutionRun>;
  listRuns(): Promise<ExecutionRun[]>;
  getRunSnapshot(runId: string): Promise<ExecutionSnapshot>;
  retryNode(input: { runId: string; nodeId: string }): Promise<void>;
  resumeFromNode(input: { runId: string; nodeId: string }): Promise<void>;
  cancelRun(input: { runId: string; reason?: string }): Promise<void>;
  resolveApproval(input: { runId: string; nodeId: string; decision: "approved" | "rejected" }): Promise<void>;
  detectAgents(): Promise<AgentDetection[]>;
  resolveAgentRequest(input: { requestId: string; response: unknown }): Promise<void>;
  selectDirectory(defaultPath?: string): Promise<string | undefined>;
  onExecutionEvent(callback: (event: ExecutionEvent) => void): () => void;
  onRunUpdated(callback: (runId: string) => void): () => void;
}

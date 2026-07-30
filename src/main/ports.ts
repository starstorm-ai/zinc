import type {
  AgentProfile,
  RunEvent,
  RunGraphSnapshot,
  RunNodeRecord,
  RunRecord,
  WorkflowRecord,
  WorkflowDsl,
  WorkflowValidationResult,
  WorkflowVersionRecord
} from "../shared/types";
import type { JsonValue } from "../shared/types";
import type { HarnessStoreShape } from "./store/json-store";
import type { AgentTurnInput, AgentTurnResult } from "./agents/agent-runtime-service";
import type { ShellRunInput, ShellRunResult } from "./shell/core/types";

export interface StorePort {
  load(): Promise<HarnessStoreShape>;
  mutate<T>(fn: (data: HarnessStoreShape) => T | Promise<T>): Promise<T>;
}

export interface WorkflowServicePort {
  ensureSeed(): Promise<void>;
  createDraft(input?: { name?: string; description?: string; graph?: unknown; projectId?: string }): Promise<WorkflowRecord>;
  getWorkflow(id: string): Promise<WorkflowRecord>;
  listWorkflows(query?: { includeArchived?: boolean }): Promise<WorkflowRecord[]>;
  updateDraft(id: string, graph: unknown): Promise<WorkflowRecord>;
  addNode(workflowId: string, input: unknown): Promise<unknown>;
  updateNode(workflowId: string, nodeId: string, patch: unknown): Promise<unknown>;
  deleteNode(workflowId: string, nodeId: string): Promise<WorkflowRecord>;
  addEdge(workflowId: string, input: unknown): Promise<unknown>;
  updateEdge(workflowId: string, edgeId: string, patch: unknown): Promise<unknown>;
  deleteEdge(workflowId: string, edgeId: string): Promise<WorkflowRecord>;
  renameWorkflow(id: string, input: { name?: string; description?: string }): Promise<WorkflowRecord>;
  duplicate(id: string): Promise<WorkflowRecord>;
  archive(id: string): Promise<WorkflowRecord>;
  deleteWorkflow(id: string): Promise<{ ok: boolean }>;
  validateGraph(graph: unknown): Promise<WorkflowValidationResult>;
  validateDraft(id: string): Promise<WorkflowValidationResult>;
  publish(id: string): Promise<WorkflowVersionRecord>;
  getRunnableVersion(id: string): Promise<WorkflowVersionRecord>;
  listVersions(workflowId: string): Promise<WorkflowVersionRecord[]>;
  getVersion(versionId: string): Promise<WorkflowVersionRecord>;
  serializeWorkflow(id: string): Promise<WorkflowDsl>;
  assignProjectFile(id: string, projectId: string, filePath: string): Promise<WorkflowRecord>;
  loadProjectDsl(projectId: string, filePath: string, file: WorkflowDsl): Promise<WorkflowRecord>;
}

export interface AgentServicePort {
  listProfiles(): Promise<AgentProfile[]>;
  detectAgents(): Promise<Array<{ profile: AgentProfile; installed: boolean; modes: string[] }>>;
  runTurn(input: AgentTurnInput): Promise<AgentTurnResult>;
  sendInput(sessionId: string, content: string): Promise<void>;
  resolveRequest(requestId: string, response: unknown): Promise<void>;
  stopRun(runId: string, reason?: string): Promise<void>;
  stopExecution(executionId: string, reason?: string): Promise<void>;
}

export interface ShellRunnerPort {
  run(input: ShellRunInput): Promise<ShellRunResult>;
  stopExecution(executionId: string, reason?: string): Promise<void>;
  stopRun(runId: string, reason?: string): Promise<void>;
}

export interface RunServicePort {
  createAndStart(input: { workflowId: string; startNodeId: string; payload: JsonValue }): Promise<RunRecord>;
  listRuns(): Promise<RunRecord[]>;
  getRunGraph(runId: string): Promise<RunGraphSnapshot>;
  retryNode(runId: string, nodeId: string): Promise<void>;
  resumeFromNode(runId: string, nodeId: string): Promise<void>;
  cancelRun(runId: string, reason?: string): Promise<void>;
  resolveApproval(runId: string, nodeId: string, decision: "approved" | "rejected"): Promise<void>;
  events: {
    on(eventName: "event", listener: (event: RunEvent) => void): unknown;
    on(eventName: "updated", listener: (runId: string) => void): unknown;
  };
}

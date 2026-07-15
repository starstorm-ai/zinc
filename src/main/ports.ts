import type {
  AgentProfile,
  RepositoryInfo,
  RunEvent,
  RunGraphSnapshot,
  RunNodeRecord,
  RunRecord,
  WorkflowRecord,
  WorkflowValidationResult,
  WorkflowVersionRecord
} from "../shared/types";
import type { HarnessStoreShape } from "./store/json-store";
import type { AgentTurnInput, AgentTurnResult } from "./agents/agent-runtime-service";
import type { ShellRunInput, ShellRunResult } from "./shell/shell-runner-service";

export interface StorePort {
  load(): Promise<HarnessStoreShape>;
  mutate<T>(fn: (data: HarnessStoreShape) => T | Promise<T>): Promise<T>;
}

export interface WorkflowServicePort {
  ensureSeed(): Promise<void>;
  createDraft(input?: { name?: string; description?: string; graph?: unknown }): Promise<WorkflowRecord>;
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
  listVersions(workflowId: string): Promise<WorkflowVersionRecord[]>;
  getVersion(versionId: string): Promise<WorkflowVersionRecord>;
  exportWorkflow(id: string): Promise<{ workflow: WorkflowRecord; versions: WorkflowVersionRecord[] }>;
  importWorkflow(file: unknown): Promise<WorkflowRecord>;
}

export interface AgentServicePort {
  listProfiles(): Promise<AgentProfile[]>;
  detectAgents(): Promise<Array<{ profile: AgentProfile; installed: boolean; modes: string[] }>>;
  runTurn(input: AgentTurnInput): Promise<AgentTurnResult>;
  sendInput(sessionId: string, content: string): Promise<void>;
  resolveRequest(requestId: string, response: unknown): Promise<void>;
  stopRun(runId: string, reason?: string): Promise<void>;
}

export interface GitServicePort {
  inspectRepository(repoPath: string): Promise<RepositoryInfo>;
  getDiff(repoPath: string): Promise<{ diffText: string; files: Array<{ status: string; path: string }> }>;
  prepareRunWorkspace(input: {
    runId: string;
    repoPath: string;
    mode: "shared" | "isolatedPerRun" | "isolatedPerBranch";
    allowDirty?: boolean;
  }): Promise<{
    runId: string;
    mode: "shared" | "isolatedPerRun" | "isolatedPerBranch";
    baseRepoPath: string;
    baseHeadSha: string;
    rootPath: string;
    worktrees: Array<{ id: string; path: string; branchName: string; baseSha: string; owner: "run" | "branch" | "node" }>;
  }>;
  createCheckpoint(input: { runId: string; nodeId?: string; repoPath: string; label: string }): Promise<unknown>;
  exportPatch(input: { repoPath: string; outputPath: string }): Promise<unknown>;
  applyPatch(input: { repoPath: string; patchPath: string; check?: boolean }): Promise<unknown>;
  mergeWorktree(input: { targetRepoPath: string; worktreePath: string; strategy?: "gitMerge" | "applyPatch" }): Promise<unknown>;
}

export interface ShellRunnerPort {
  run(input: ShellRunInput): Promise<ShellRunResult>;
  stopRun(runId: string, reason?: string): Promise<void>;
}

export interface HarnessRuntimePort {
  prepareNodeSession(input: { runId: string; nodeId: string; workspaceRoot: string }): Promise<{
    token: string;
    reportDir: string;
    env: Record<string, string>;
    instructions: string;
  }>;
  readNodeEvents(input: { runId: string; nodeId: string; reportDir: string; token: string }): Promise<
    Array<
      | { type: "done"; outcome: "success" | "partial" | "blocked" | "failed"; summary: string; ts: string }
      | { type: "metric"; name: string; value: string | number | boolean; ts: string }
      | { type: "issue"; severity: "info" | "warning" | "error"; message: string; ts: string }
      | { type: "artifact"; artifactType: string; artifactPath: string; ts: string }
      | { type: "report"; summary: string; ts: string }
    >
  >;
}

export interface RunServicePort {
  createAndStart(input: { workflowId: string; inputJson: Record<string, unknown> }): Promise<RunRecord>;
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

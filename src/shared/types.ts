export type NodeStatus =
  | "pending"
  | "ready"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "skipped"
  | "canceling"
  | "canceled";

export type RunStatus =
  | "created"
  | "preparing"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "canceling"
  | "canceled";

export type WorkflowNodeType =
  | "start"
  | "agent"
  | "shell"
  | "if"
  | "parallel"
  | "join"
  | "loop"
  | "approval"
  | "report"
  | "verify";

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  name: string;
  config: Record<string, unknown>;
  timeoutSec?: number;
  retry?: {
    maxAttempts: number;
    backoffMs?: number;
    backoffMultiplier?: number;
    retryOnExitCodes?: number[];
    retryOnErrorCodes?: string[];
  };
}

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  outlet?: "default" | "true" | "false" | string;
}

export interface WorkflowDsl {
  schemaVersion: "0.1";
  id: string;
  name: string;
  inputs: Record<string, { type: string; required?: boolean; default?: unknown }>;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  settings: {
    maxConcurrency: number;
    defaultTimeoutSec: number;
    workspaceMode: "shared" | "isolatedPerRun" | "isolatedPerBranch";
  };
}

export interface UiWorkflowGraph {
  id: string;
  name: string;
  nodes: Array<WorkflowNode & { x: number; y: number }>;
  edges: WorkflowEdge[];
  inputs: WorkflowDsl["inputs"];
  settings: WorkflowDsl["settings"];
}

export type WorkflowStatus = "draft" | "published" | "archived";

export interface WorkflowRecord {
  id: string;
  name: string;
  description?: string;
  status: WorkflowStatus;
  draftGraphJson: UiWorkflowGraph;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowVersionRecord {
  id: string;
  workflowId: string;
  version: number;
  graphJson: UiWorkflowGraph;
  dslJson: WorkflowDsl;
  validationJson: WorkflowValidationResult;
  createdAt: string;
}

export interface WorkflowValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface RunRecord {
  id: string;
  workflowId: string;
  workflowVersionId: string;
  status: RunStatus;
  inputJson: Record<string, unknown>;
  workspaceRoot: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
}

export interface RunNodeRecord {
  id: string;
  runId: string;
  workflowNodeId: string;
  name: string;
  type: WorkflowNodeType;
  status: NodeStatus;
  attempt: number;
  processStatus?: "completed" | "failed" | "canceled" | "timed_out";
  agentReportedOutcome?: "success" | "partial" | "blocked" | "failed" | "unknown";
  verificationStatus?: "passed" | "failed" | "skipped" | "unknown";
  qualityStatus?: "passed" | "failed" | "needs_review" | "unknown";
  outputJson?: unknown;
  errorJson?: unknown;
  startedAt?: string;
  endedAt?: string;
}

export interface RunEvent {
  id: string;
  runId: string;
  nodeId?: string;
  type: string;
  payload: unknown;
  sequence: number;
  createdAt: string;
}

export interface RunGraphSnapshot {
  run: RunRecord;
  nodes: RunNodeRecord[];
  events: RunEvent[];
  workflow: WorkflowDsl;
}

export interface AgentProfile {
  id: string;
  type: "codex" | "claude" | "opencode" | "generic" | "fake";
  name: string;
  commandPath: string;
  defaultArgs: string[];
  defaultEnv: Record<string, string>;
  supportedModes: Array<"oneshot" | "interactive">;
}

export interface RepositoryInfo {
  repoPath: string;
  gitRoot: string;
  currentBranch: string;
  headSha: string;
  isDirty: boolean;
}

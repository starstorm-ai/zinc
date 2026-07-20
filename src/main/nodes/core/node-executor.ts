import type { JsonValue, RunGraphSnapshot, WorkflowNode, WorkflowNodeType } from "../../../shared/types";

export interface NodeExecutionContext {
  runId: string;
  executionId: string;
  attempt: number;
  scopeId: string;
  branchId?: string;
  iteration?: number;
  node: WorkflowNode;
  input: JsonValue;
  snapshot: RunGraphSnapshot;
  emit(type: string, payload: unknown): Promise<void>;
}

export interface NodeExecutionError {
  code: string;
  message: string;
  details?: unknown;
}

export interface AgentExecutionReport {
  status: "pass" | "failure" | "partial" | "blocked" | "unknown";
  summary: string;
  processStatus?: "completed" | "failed" | "canceled" | "timed_out";
  structured: boolean;
}

export type NodeExecutionOutcome<T = unknown> = (
  | { status: "succeeded"; output: T; selectedOutlets: string[] }
  | { status: "failed"; output?: T; error: NodeExecutionError; retryable: boolean; selectedOutlets: ["failure"] }
  | { status: "canceled"; output?: T; error?: NodeExecutionError; selectedOutlets: [] }
  | { status: "waiting"; output?: T; reason: string; details?: unknown; selectedOutlets: [] }
) & { agentReport?: AgentExecutionReport };

export interface NodeExecutor {
  readonly nodeTypes: readonly WorkflowNodeType[];
  execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome>;
  cancelExecution?(executionId: string, reason?: string): Promise<void>;
  cancelRun?(runId: string, reason?: string): Promise<void>;
}

export interface NodeExecutorPort {
  has(nodeType: WorkflowNodeType): boolean;
  execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome>;
  cancelExecution(executionId: string, reason?: string): Promise<void>;
  cancelRun(runId: string, reason?: string): Promise<void>;
}

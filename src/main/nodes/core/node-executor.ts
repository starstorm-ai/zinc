import type { RunGraphSnapshot, WorkflowNode, WorkflowNodeType } from "../../../shared/types";

export interface NodeExecutionContext {
  runId: string;
  executionId: string;
  attempt: number;
  scopeId: string;
  branchId?: string;
  iteration?: number;
  node: WorkflowNode;
  snapshot: RunGraphSnapshot;
  emit(type: string, payload: unknown): Promise<void>;
}

export interface NodeExecutionError {
  code: string;
  message: string;
  details?: unknown;
}

export type NodeExecutionOutcome<T = unknown> =
  | { status: "succeeded"; output: T }
  | { status: "failed"; error: NodeExecutionError; retryable: boolean; partialOutput?: unknown }
  | { status: "canceled"; reason?: string; partialOutput?: unknown }
  | { status: "waiting"; reason: string; details?: unknown };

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

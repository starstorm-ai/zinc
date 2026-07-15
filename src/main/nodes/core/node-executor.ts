import type { RunGraphSnapshot, WorkflowNode, WorkflowNodeType } from "../../../shared/types";

export interface NodeExecutionContext {
  runId: string;
  node: WorkflowNode;
  snapshot: RunGraphSnapshot;
  emit(type: string, payload: unknown): Promise<void>;
}

export type NodeExecutionOutcome =
  | { status: "completed"; output: unknown }
  | { status: "waiting"; reason: string; details?: unknown };

export interface NodeExecutor {
  readonly nodeTypes: readonly WorkflowNodeType[];
  execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome>;
  cancelRun?(runId: string, reason?: string): Promise<void>;
}

export interface NodeExecutorPort {
  has(nodeType: WorkflowNodeType): boolean;
  execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome>;
  cancelRun(runId: string, reason?: string): Promise<void>;
}

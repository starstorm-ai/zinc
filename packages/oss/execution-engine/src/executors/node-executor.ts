import type { JsonValue } from "@any-harness/core";
import type { NodeKind, WorkflowNodeSpec } from "@any-harness/node-schema";
import type { ExecutionSnapshot } from "../model";

export interface NodeExecutionContext {
  runId: string;
  attemptId: string;
  attempt: number;
  scopeId: string;
  branchId?: string;
  iteration?: number;
  node: WorkflowNodeSpec;
  input: JsonValue;
  snapshot: ExecutionSnapshot;
  emit(type: string, payload: JsonValue): Promise<void>;
}

export interface ExecutionError {
  code: string;
  message: string;
  details?: JsonValue;
}

export interface AgentExecutionReport {
  status: "pass" | "failure" | "partial" | "blocked" | "unknown";
  summary: string;
  processStatus?: "completed" | "failed" | "canceled" | "timed_out";
  structured: boolean;
}

export type NodeOutcome = (
  | { status: "succeeded"; output: JsonValue; outlets: string[] }
  | { status: "failed"; output?: JsonValue; error: ExecutionError; retryable: boolean; outlets: ["failure"] }
  | { status: "canceled"; output?: JsonValue; error?: ExecutionError; outlets: [] }
  | { status: "waiting"; output?: JsonValue; reason: string; details?: JsonValue; outlets: [] }
) & { agentReport?: AgentExecutionReport };

export interface NodeExecutor {
  readonly nodeKinds: readonly NodeKind[];
  execute(context: NodeExecutionContext): Promise<NodeOutcome>;
  cancelAttempt?(attemptId: string, reason?: string): Promise<void>;
  cancelRun?(runId: string, reason?: string): Promise<void>;
}

export interface NodeExecutorRegistryPort {
  has(nodeKind: NodeKind): boolean;
  execute(context: NodeExecutionContext): Promise<NodeOutcome>;
  cancelAttempt(attemptId: string, reason?: string): Promise<void>;
  cancelRun(runId: string, reason?: string): Promise<void>;
}

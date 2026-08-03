declare const brand: unique symbol;

export type Brand<T, TName extends string> = T & { readonly [brand]: TName };

export type WorkflowId = Brand<string, "WorkflowId">;
export type WorkflowVersionId = Brand<string, "WorkflowVersionId">;
export type ExecutionRunId = Brand<string, "ExecutionRunId">;
export type NodeId = Brand<string, "NodeId">;
export type NodeAttemptId = Brand<string, "NodeAttemptId">;
export type ActivationTokenId = Brand<string, "ActivationTokenId">;
export type ExecutionScopeId = Brand<string, "ExecutionScopeId">;
export type EventId = Brand<string, "EventId">;

export interface IdGenerator {
  next(prefix: string): string;
}

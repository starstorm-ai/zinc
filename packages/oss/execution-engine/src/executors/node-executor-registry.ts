import type { JsonValue } from "@any-harness/core";
import type { NodeKind } from "@any-harness/node-schema";
import type { NodeExecutionContext, NodeExecutor, NodeExecutorRegistryPort, NodeOutcome } from "./node-executor";

export class NodeExecutorRegistry implements NodeExecutorRegistryPort {
  private readonly executors = new Map<NodeKind, NodeExecutor>();

  constructor(executors: readonly NodeExecutor[] = []) {
    for (const executor of executors) this.register(executor);
  }

  register(executor: NodeExecutor) {
    if (executor.nodeKinds.length === 0) throw new Error("Node executor must declare at least one node kind");
    for (const nodeKind of executor.nodeKinds) {
      if (this.executors.has(nodeKind)) throw new Error(`Duplicate node executor for kind: ${nodeKind}`);
      this.executors.set(nodeKind, executor);
    }
  }

  has(nodeKind: NodeKind) { return this.executors.has(nodeKind); }

  async execute(context: NodeExecutionContext): Promise<NodeOutcome> {
    const executor = this.executors.get(context.node.kind);
    if (!executor) return failed("NODE_EXECUTOR_NOT_FOUND", `No node executor registered for kind: ${context.node.kind}`, false);
    try {
      return await executor.execute(context);
    } catch (error) {
      return failed("NODE_EXECUTOR_ERROR", error instanceof Error ? error.message : String(error), false);
    }
  }

  async cancelAttempt(attemptId: string, reason?: string) {
    await Promise.all([...new Set(this.executors.values())].map((executor) => executor.cancelAttempt?.(attemptId, reason)));
  }

  async cancelRun(runId: string, reason?: string) {
    await Promise.all([...new Set(this.executors.values())].map((executor) => executor.cancelRun?.(runId, reason)));
  }
}

function failed(code: string, message: string, retryable: boolean): NodeOutcome {
  const output = { status: "failure", summary: message, error: { code, message, retryable } } as unknown as JsonValue;
  return { status: "failed", output, error: { code, message }, retryable, outlets: ["failure"] };
}

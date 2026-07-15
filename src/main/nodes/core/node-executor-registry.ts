import type { WorkflowNodeType } from "../../../shared/types";
import type { NodeExecutionContext, NodeExecutionOutcome, NodeExecutor, NodeExecutorPort } from "./node-executor";

export class NodeExecutorRegistry implements NodeExecutorPort {
  private readonly executors = new Map<WorkflowNodeType, NodeExecutor>();

  constructor(executors: NodeExecutor[] = []) {
    for (const executor of executors) this.register(executor);
  }

  register(executor: NodeExecutor) {
    if (executor.nodeTypes.length === 0) throw new Error("Node executor must declare at least one node type");
    for (const nodeType of executor.nodeTypes) {
      if (this.executors.has(nodeType)) throw new Error(`Duplicate node executor for type: ${nodeType}`);
      this.executors.set(nodeType, executor);
    }
  }

  has(nodeType: WorkflowNodeType) {
    return this.executors.has(nodeType);
  }

  execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome> {
    const executor = this.executors.get(context.node.type);
    if (!executor) throw new Error(`No node executor registered for type: ${context.node.type}`);
    return executor.execute(context);
  }

  async cancelRun(runId: string, reason?: string) {
    const executors = [...new Set(this.executors.values())];
    await Promise.all(executors.map((executor) => executor.cancelRun?.(runId, reason)));
  }
}

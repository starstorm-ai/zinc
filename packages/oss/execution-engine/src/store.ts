import type { ExecutionRun, ExecutionSnapshot, NodeAttempt } from "./model";
import type { TransitionPlan } from "./planner";

export interface ExecutionStore {
  create(initial: ExecutionSnapshot): Promise<void>;
  load(runId: string): Promise<ExecutionSnapshot>;
  commit(plan: TransitionPlan): Promise<{ revision: number }>;
  listRuns(): Promise<ExecutionRun[]>;
  listActiveRuns(): Promise<ExecutionRun[]>;
  findAttempt(attemptId: string): Promise<NodeAttempt | undefined>;
  deleteByWorkflow(workflowId: string): Promise<void>;
}

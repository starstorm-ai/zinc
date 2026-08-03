import { DomainError } from "@any-harness/core";
import type { ExecutionRun, ExecutionSnapshot, ExecutionStore, NodeAttempt, TransitionPlan } from "@any-harness/execution-engine";

export class MemoryExecutionStore implements ExecutionStore {
  private readonly snapshots = new Map<string, ExecutionSnapshot>();
  readonly commits: TransitionPlan[] = [];

  async create(initial: ExecutionSnapshot): Promise<void> {
    if (this.snapshots.has(initial.run.id)) throw new DomainError("RUN_ALREADY_EXISTS", `Execution run already exists: ${initial.run.id}`);
    this.snapshots.set(initial.run.id, clone(initial));
  }

  async load(runId: string): Promise<ExecutionSnapshot> {
    const snapshot = this.snapshots.get(runId);
    if (!snapshot) throw new DomainError("RUN_NOT_FOUND", `Execution run not found: ${runId}`);
    return clone(snapshot);
  }

  async commit(plan: TransitionPlan): Promise<{ revision: number }> {
    const current = this.snapshots.get(plan.runId);
    if (!current) throw new DomainError("RUN_NOT_FOUND", `Execution run not found: ${plan.runId}`);
    if (current.run.revision !== plan.expectedRevision) {
      throw new DomainError("EXECUTION_REVISION_CONFLICT", `Execution run ${plan.runId} changed concurrently`);
    }
    const replacement = plan.mutations.find((mutation) => mutation.type === "snapshot.replace")?.snapshot;
    if (!replacement || replacement.run.revision !== plan.expectedRevision + 1) {
      throw new DomainError("TRANSITION_PLAN_INVALID", "Expected one next-revision snapshot replacement");
    }
    this.snapshots.set(plan.runId, clone(replacement));
    this.commits.push(clone(plan));
    return { revision: replacement.run.revision };
  }

  async listRuns(): Promise<ExecutionRun[]> {
    return clone([...this.snapshots.values()].map((snapshot) => snapshot.run));
  }

  async listActiveRuns(): Promise<ExecutionRun[]> {
    return (await this.listRuns()).filter((run) => !["succeeded", "failed", "canceled"].includes(run.status));
  }

  async findAttempt(attemptId: string): Promise<NodeAttempt | undefined> {
    for (const snapshot of this.snapshots.values()) {
      const attempt = snapshot.attempts.find((item) => item.id === attemptId);
      if (attempt) return clone(attempt);
    }
    return undefined;
  }

  async deleteByWorkflow(workflowId: string): Promise<void> {
    for (const [runId, snapshot] of this.snapshots) if (snapshot.run.workflowId === workflowId) this.snapshots.delete(runId);
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

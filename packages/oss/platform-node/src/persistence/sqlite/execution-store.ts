import { DomainError } from "@any-harness/core";
import type { ExecutionRun, ExecutionSnapshot, ExecutionStore, NodeAttempt, TransitionPlan } from "@any-harness/execution-engine";
import type { SqliteDatabase } from "./database";
import { decodeJson, encodeJson } from "./json";

interface AggregateRow { revision: number; json: string }
interface JsonRow { json: string }

export class SqliteExecutionStore implements ExecutionStore {
  constructor(private readonly database: SqliteDatabase) {}

  create(initial: ExecutionSnapshot): Promise<void> {
    return this.database.transaction((session) => {
      const existing = session.get<{ run_id: string }>("SELECT run_id FROM execution_aggregates WHERE run_id = ?", [initial.run.id]);
      if (existing) throw new DomainError("RUN_ALREADY_EXISTS", `Execution run already exists: ${initial.run.id}`);
      session.run(
        "INSERT INTO execution_aggregates(run_id, workflow_id, status, revision, json) VALUES (?, ?, ?, ?, ?)",
        [initial.run.id, initial.run.workflowId, initial.run.status, initial.run.revision, encodeJson(initial)],
      );
    });
  }

  load(runId: string): Promise<ExecutionSnapshot> {
    return this.database.read((session) => {
      const row = session.get<JsonRow>("SELECT json FROM execution_aggregates WHERE run_id = ?", [runId]);
      if (!row) throw new DomainError("RUN_NOT_FOUND", `Execution run not found: ${runId}`);
      return decodeJson<ExecutionSnapshot>(row.json);
    });
  }

  commit(plan: TransitionPlan): Promise<{ revision: number }> {
    return this.database.transaction((session) => {
      const current = session.get<AggregateRow>("SELECT revision, json FROM execution_aggregates WHERE run_id = ?", [plan.runId]);
      if (!current) throw new DomainError("RUN_NOT_FOUND", `Execution run not found: ${plan.runId}`);
      if (current.revision !== plan.expectedRevision) {
        throw new DomainError("EXECUTION_REVISION_CONFLICT", `Execution run ${plan.runId} changed concurrently`, {
          runId: plan.runId,
          expectedRevision: plan.expectedRevision,
          actualRevision: current.revision,
        });
      }
      const replacement = plan.mutations.find((mutation) => mutation.type === "snapshot.replace")?.snapshot;
      if (!replacement) throw new DomainError("TRANSITION_PLAN_INVALID", "Transition plan must contain snapshot.replace");
      if (replacement.run.id !== plan.runId || replacement.run.revision !== plan.expectedRevision + 1) {
        throw new DomainError("TRANSITION_PLAN_INVALID", "Replacement snapshot identity or revision is invalid");
      }
      session.run(
        "UPDATE execution_aggregates SET status = ?, revision = ?, json = ? WHERE run_id = ? AND revision = ?",
        [replacement.run.status, replacement.run.revision, encodeJson(replacement), plan.runId, plan.expectedRevision],
      );
      return { revision: replacement.run.revision };
    });
  }

  listRuns(): Promise<ExecutionRun[]> {
    return this.database.read((session) => session
      .all<JsonRow>("SELECT json FROM execution_aggregates ORDER BY run_id DESC")
      .map((row) => decodeJson<ExecutionSnapshot>(row.json).run));
  }

  listActiveRuns(): Promise<ExecutionRun[]> {
    const terminal = ["succeeded", "failed", "canceled"];
    return this.database.read((session) => session
      .all<JsonRow>("SELECT json FROM execution_aggregates WHERE status NOT IN (?, ?, ?) ORDER BY run_id", terminal)
      .map((row) => decodeJson<ExecutionSnapshot>(row.json).run));
  }

  findAttempt(attemptId: string): Promise<NodeAttempt | undefined> {
    return this.database.read((session) => {
      for (const row of session.all<JsonRow>("SELECT json FROM execution_aggregates")) {
        const attempt = decodeJson<ExecutionSnapshot>(row.json).attempts.find((candidate) => candidate.id === attemptId);
        if (attempt) return attempt;
      }
      return undefined;
    });
  }

  deleteByWorkflow(workflowId: string): Promise<void> {
    return this.database.transaction((session) => {
      session.run("DELETE FROM execution_aggregates WHERE workflow_id = ?", [workflowId]);
    });
  }
}

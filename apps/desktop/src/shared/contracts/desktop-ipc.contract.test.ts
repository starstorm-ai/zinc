import { describe, expect, it } from "vitest";
import {
  executionEventSchema,
  executionIpcSchemas,
  projectIpcSchemas,
  workflowIpcSchemas,
} from "./desktop-ipc.contract";

describe("desktop IPC contracts", () => {
  it("accepts a valid execution request", () => {
    const result = executionIpcSchemas.start.safeParse([{
      workflowId: "workflow-1",
      startNodeId: "node-1",
      payload: { prompt: "hello" },
    }]);
    expect(result.success).toBe(true);
    expect(executionIpcSchemas.pause.safeParse([{ runId: "run-1" }]).success).toBe(true);
    expect(executionIpcSchemas.continueRun.safeParse([{ runId: "run-1" }]).success).toBe(true);
    expect(executionIpcSchemas.step.safeParse([{ runId: "run-1" }]).success).toBe(true);
    expect(executionIpcSchemas.rerun.safeParse([{ runId: "run-1" }]).success).toBe(true);
    expect(executionIpcSchemas.rerun.safeParse([{
      runId: "run-1",
      clearedAgentThreadIds: { "agent-1": "thread-1" },
    }]).success).toBe(true);
    expect(executionIpcSchemas.retryAttempt.safeParse([{ runId: "run-1", attemptId: "attempt-1" }]).success).toBe(true);
  });

  it("rejects unexpected authority-bearing fields", () => {
    const result = executionIpcSchemas.start.safeParse([{
      workflowId: "workflow-1",
      startNodeId: "node-1",
      payload: {},
      shell: true,
    }]);
    expect(result.success).toBe(false);
  });

  it("bounds paths and workflow metadata", () => {
    expect(projectIpcSchemas.add.safeParse(["x".repeat(32_769)]).success).toBe(false);
    expect(workflowIpcSchemas.rename.safeParse([
      "workflow-1",
      1,
      { description: "x".repeat(20_001) },
    ]).success).toBe(false);
  });

  it("validates execution events before renderer delivery", () => {
    expect(executionEventSchema.safeParse({
      id: "event-1",
      runId: "run-1",
      type: "node.started",
      payload: {},
      sequence: 1,
      createdAt: "2026-08-10T00:00:00.000Z",
    }).success).toBe(true);
    expect(executionEventSchema.safeParse({ runId: "run-1" }).success).toBe(false);
  });
});

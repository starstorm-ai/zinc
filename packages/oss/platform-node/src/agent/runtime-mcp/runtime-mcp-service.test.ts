import { describe, expect, it } from "vitest";
import { createEmptyAgentState, type AgentState, type AgentStateStore } from "../types";
import { AgentResultRepository } from "./result-repository";
import { RuntimeMcpService } from "./runtime-mcp-service";

describe("RuntimeMcpService", () => {
  it("validates the 0.3 action envelope and freezes the latest accepted revision", async () => {
    const store = createMemoryStore();
    const service = new RuntimeMcpService(new AgentResultRepository(store), { listen: false });
    const binding = await service.createBinding({
      sessionId: "session", runId: "run", nodeId: "agent", executionId: "execution", attempt: 1,
      workspaceRoot: process.cwd(), timeoutSec: 5,
      contract: {
        submission: "required",
        resultSchema: { type: "object", required: ["value"], properties: { value: { type: "string" } }, additionalProperties: false },
        maxBytes: 4096, allowRevisions: true, evidence: { artifacts: false, metrics: true, issues: true }
      },
      onEvent: () => undefined
    });
    expect(binding?.invokeTool).toBeTypeOf("function");
    await expect(binding!.hasAcceptedResult!()).resolves.toBe(false);
    expect(binding!.developerInstructions).toContain("A final assistant message is not a valid execution result");
    await expect(binding!.invokeTool!("submit_result", { idempotencyKey: "invalid", status: "pass", summary: "Invalid", result: { value: 1 } })).resolves.toMatchObject({ isError: true });
    await expect(binding!.hasAcceptedResult!()).resolves.toBe(false);
    await binding!.invokeTool!("submit_result", { idempotencyKey: "revision-1", status: "partial", summary: "First", result: { value: "one" } });
    await expect(binding!.hasAcceptedResult!()).resolves.toBe(true);
    await binding!.invokeTool!("submit_result", { idempotencyKey: "revision-2", status: "pass", summary: "Final", result: { value: "two" } });
    await binding!.invokeTool!("report_metric", { idempotencyKey: "metric-1", name: "tests", value: 12, unit: "count" });

    const finalized = await service.finalizeBinding(binding!.bindingId, "completed");
    expect(finalized?.structuredResult).toMatchObject({ revision: 3, status: "pass", summary: "Final", result: { value: "two" } });
    expect(finalized?.diagnostics).toMatchObject({ acceptedCount: 2, rejectedCount: 1 });
    expect(finalized?.evidence.metricIds).toHaveLength(1);
    expect((await store.load()).agentResultSubmissions.map((item) => item.status)).toEqual(["rejected", "superseded", "finalized"]);
    await service.close();
  });
});

function createMemoryStore(): AgentStateStore {
  const state = createEmptyAgentState();
  return {
    async load() { return structuredClone(state); },
    async mutate<T>(fn: (value: AgentState) => T | Promise<T>) { return fn(state); },
  };
}

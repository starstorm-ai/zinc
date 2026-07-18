import { describe, expect, it, vi } from "vitest";
import type { RunGraphSnapshot } from "../../../shared/types";
import type { AgentServicePort } from "../../ports";
import { fakeProfile } from "../../testing/runtime-fixtures";
import { createDefaultNodeDefinitions } from "../core/node-definitions";
import { AgentNodeExecutor } from "./agent-node-executor";

describe("AgentNodeExecutor", () => {
  it("always routes a partial report to failure", async () => {
    const agents: AgentServicePort = {
      async listProfiles() { return [fakeProfile]; },
      async detectAgents() { return []; },
      async runTurn() {
        return {
          processStatus: "completed" as const,
          outputText: "Partially complete",
          structuredResult: {
            submissionId: "submission-1",
            revision: 1,
            status: "partial" as const,
            summary: "More work is required",
            result: { completed: false },
            submittedAt: new Date(0).toISOString()
          }
        };
      },
      async sendInput() {},
      async resolveRequest() {},
      async stopRun() {},
      async stopExecution() {}
    };
    const definitions = createDefaultNodeDefinitions();
    const node = definitions.normalize({
      id: "agent",
      type: "agent",
      name: "Agent",
      config: {
        agentProfileId: fakeProfile.id,
        result: { mode: "structuredRequired", statusPolicy: { partial: "success" } }
      }
    });
    const snapshot = {
      run: { workspaceRoot: "/workspace" },
      workflow: { settings: { defaultTimeoutSec: 60 } }
    } as unknown as RunGraphSnapshot;

    const outcome = await new AgentNodeExecutor(agents).execute({
      runId: "run-1",
      executionId: "execution-1",
      attempt: 1,
      scopeId: "scope-1",
      node,
      input: { prompt: "Do the work" },
      snapshot,
      emit: vi.fn(async () => undefined)
    });

    expect(outcome).toMatchObject({ status: "failed", selectedOutlets: ["failure"], retryable: true });
  });
});

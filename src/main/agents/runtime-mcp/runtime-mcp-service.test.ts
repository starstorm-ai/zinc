import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { createEmptyStoreShape, type HarnessStoreShape } from "../../store/json-store";
import { AgentResultRepository } from "./result-repository";
import { RuntimeMcpService } from "./runtime-mcp-service";

describe("RuntimeMcpService", () => {
  it("serves official MCP tools and finalizes only the latest valid revision", async () => {
    const store = createMemoryStore();
    const service = new RuntimeMcpService(new AgentResultRepository(store));
    const binding = await service.createBinding({
      sessionId: "session_1",
      runId: "run_1",
      nodeId: "agent_1",
      executionId: "nex_1",
      attempt: 1,
      workspaceRoot: process.cwd(),
      timeoutSec: 5,
      contract: {
        submission: "required",
        outputSchema: { type: "object", required: ["value"], properties: { value: { type: "string" } }, additionalProperties: false },
        maxBytes: 4096,
        allowRevisions: true,
        evidence: { artifacts: false, metrics: true, issues: true }
      },
      onEvent: () => undefined
    });
    expect(binding).toBeDefined();

    const client = new Client({ name: "runtime-mcp-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(binding!.url), { requestInit: { headers: binding!.headers } });
    try {
      await client.connect(transport);
      expect((await client.listTools()).tools.map((tool) => tool.name).sort()).toEqual(["report_issue", "report_metric", "submit_result"]);
      await expect(client.callTool({
        name: "submit_result",
        arguments: { idempotencyKey: "invalid", outcome: "success", summary: "Invalid", output: { value: 1 } }
      })).resolves.toMatchObject({ isError: true });
      await client.callTool({
        name: "submit_result",
        arguments: { idempotencyKey: "revision-1", outcome: "partial", summary: "First", output: { value: "one" } }
      });
      await client.callTool({
        name: "submit_result",
        arguments: { idempotencyKey: "revision-2", outcome: "success", summary: "Final", output: { value: "two" } }
      });
      await client.callTool({ name: "report_metric", arguments: { idempotencyKey: "metric-1", name: "tests", value: 12, unit: "count" } });
    } finally {
      await client.close();
    }

    const finalized = await service.finalizeBinding(binding!.bindingId, "completed");
    expect(finalized?.structuredResult).toMatchObject({ revision: 3, outcome: "success", summary: "Final", output: { value: "two" } });
    expect(finalized?.diagnostics).toMatchObject({ acceptedCount: 2, rejectedCount: 1 });
    expect(finalized?.evidence.metricIds).toHaveLength(1);
    const data = await store.load();
    expect(data.agentResultSubmissions.map((item) => item.status)).toEqual(["rejected", "superseded", "finalized"]);
    expect(data.agentResultSubmissions.every((item) => item.executionId === "nex_1")).toBe(true);
    await service.close();
  });
});

function createMemoryStore() {
  const data: HarnessStoreShape = createEmptyStoreShape();
  return {
    async load() { return data; },
    async mutate<T>(fn: (shape: HarnessStoreShape) => T | Promise<T>) { return fn(data); }
  };
}

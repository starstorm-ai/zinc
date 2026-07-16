import { describe, expect, it } from "vitest";
import type { AgentProfile } from "../../shared/types";
import { createEmptyStoreShape, type HarnessStoreShape } from "../store/json-store";
import { AgentRuntimeService } from "./agent-runtime-service";
import { CodexAppServerConnector } from "./connectors/codex/connector";
import { FakeAgentServerConnector } from "./connectors/fake/connector";
import { MockCodexTransport } from "./testing/mock-codex-transport";

describe("AgentRuntimeService", () => {
  it("persists canonical events emitted by the fake connector", async () => {
    const store = createMemoryStore([fakeProfile]);
    const service = new AgentRuntimeService(store, [new FakeAgentServerConnector({ emitToolCall: true, emitMcpCall: true })]);
    const events: Array<{ type: string; role?: string; content?: string }> = [];

    const result = await service.runTurn({
      runId: "run_1",
      nodeId: "impl",
      executionId: "nex_1",
      attempt: 1,
      profile: fakeProfile,
      prompt: "Implement the feature",
      cwd: process.cwd(),
      timeoutSec: 5,
      resultContract: resultContract("optional"),
      onEvent: (event) => events.push(event)
    });

    const data = await store.load();
    expect(result.processStatus).toBe("completed");
    expect(data.agentSessions[0]).toMatchObject({ runtimeKind: "fake", status: "completed" });
    expect(data.agentMessages.map((message) => message.role)).toEqual(expect.arrayContaining(["user", "agent"]));
    expect(data.agentToolCalls).toEqual([expect.objectContaining({ itemType: "fakeTool", name: "fake.inspect", status: "completed" })]);
    expect(data.agentMcpCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ serverName: "fake-mcp", toolName: "fake_tool", status: "completed" }),
      expect.objectContaining({ serverName: "any-harness-runtime", toolName: "submit_result", status: "completed" })
    ]));
    expect(result.structuredResult).toMatchObject({ outcome: "success", output: { ok: true } });
    expect(data.agentResultSubmissions).toEqual([expect.objectContaining({ executionId: "nex_1", status: "finalized" })]);
    expect(data.agentProtocolEvents).toHaveLength(1);
    expect(events.map((event) => event.type)).toEqual(expect.arrayContaining(["protocol", "message", "tool_call", "mcp_call"]));
    expect(events[0]).toMatchObject({ type: "message", role: "user", content: "Implement the feature" });
  });

  it("runs the official Codex initialize/thread/turn flow and persists authoritative items", async () => {
    const transport = new MockCodexTransport();
    const connector = new CodexAppServerConnector({ transportFactory: () => transport, detectVersion: async () => "codex-cli 0.134.0" });
    const store = createMemoryStore([codexProfile]);
    const service = new AgentRuntimeService(store, [connector]);

    const result = await service.runTurn({
      runId: "run_2",
      nodeId: "impl",
      executionId: "nex_2",
      attempt: 1,
      profile: codexProfile,
      prompt: "Run tests",
      cwd: "/workspace/project",
      timeoutSec: 5,
      resultContract: resultContract("optional"),
      onEvent: () => undefined
    });

    const data = await store.load();
    expect(result).toMatchObject({ processStatus: "completed", threadId: "thr_123", turnId: "turn_456", outputText: "All tests pass." });
    expect(transport.sent.slice(0, 4).map((message) => message.method)).toEqual(["initialize", "initialized", "thread/start", "turn/start"]);
    expect(transport.sent[2]).toMatchObject({ params: { cwd: "/workspace/project", approvalPolicy: "never", sandbox: "workspace-write" } });
    expect(transport.sent[2]).toMatchObject({ params: { config: {
      plugins: { "figma@openai-curated": { enabled: false } },
      mcp_servers: {
        figma: { enabled: false },
        "any-harness-runtime": { enabled: true }
      }
    } } });
    expect(transport.sent[3]).toMatchObject({ params: { threadId: "thr_123", input: [{ type: "text", text: "Run tests" }] } });
    expect(data.agentSessions[0]).toMatchObject({ protocolSessionId: "thr_123", threadId: "thr_123", turnId: "turn_456", status: "completed" });
    expect(data.agentMessages.find((message) => message.itemId === "msg_1")).toMatchObject({ content: "All tests pass.", phase: "final_answer" });
    expect(data.agentToolCalls).toEqual([expect.objectContaining({ itemId: "cmd_1", status: "completed", name: "npm test" })]);
    expect(data.agentMcpCalls).toEqual([expect.objectContaining({ itemId: "mcp_1", status: "completed", serverName: "docs", toolName: "search" })]);
    expect(data.agentProtocolEvents.some((event) => event.method === "turn/completed")).toBe(true);
    expect(JSON.stringify(data.agentProtocolEvents)).not.toContain("Bearer ");
  });

  it("persists and resolves Codex server requests through the active connector session", async () => {
    const transport = new MockCodexTransport(true);
    const connector = new CodexAppServerConnector({ transportFactory: () => transport, detectVersion: async () => "codex-cli 0.134.0" });
    const store = createMemoryStore([codexProfile]);
    const service = new AgentRuntimeService(store, [connector]);
    const run = service.runTurn({
      runId: "run_3",
      nodeId: "impl",
      executionId: "nex_3",
      attempt: 1,
      profile: codexProfile,
      prompt: "Inspect status",
      cwd: "/workspace/project",
      timeoutSec: 5,
      resultContract: resultContract("optional"),
      onEvent: () => undefined
    });

    const request = await waitFor(async () => (await store.load()).agentServerRequests[0]);
    expect(request).toMatchObject({ method: "item/commandExecution/requestApproval", status: "pending" });
    await service.resolveRequest(request.id, { decision: "accept" });
    await expect(run).resolves.toMatchObject({ processStatus: "completed" });
    expect((await store.load()).agentServerRequests[0]).toMatchObject({ status: "resolved", responseJson: { decision: "accept" } });
    expect(transport.sent).toContainEqual({ id: 90, result: { decision: "accept" } });
  });
});

const fakeProfile: AgentProfile = {
  id: "fake-default", type: "fake", runtimeKind: "fake", name: "Fake", commandPath: "fake", appServerArgs: [], defaultEnv: {}, supportedModes: ["oneshot"]
};

const codexProfile: AgentProfile = {
  id: "codex-default", type: "codex", runtimeKind: "codex-app-server", name: "Codex", commandPath: "codex", appServerArgs: [], defaultEnv: {},
  supportedModes: ["oneshot", "interactive"], approvalPolicy: "never", sandboxMode: "workspace-write", networkAccess: false
};

function createMemoryStore(agentProfiles: AgentProfile[]) {
  const data: HarnessStoreShape = { ...createEmptyStoreShape(), agentProfiles };
  return {
    async load() { return data; },
    async mutate<T>(fn: (shape: HarnessStoreShape) => T | Promise<T>) { return fn(data); }
  };
}

function resultContract(submission: "disabled" | "optional" | "required") {
  return { submission, maxBytes: 256000, allowRevisions: true, evidence: { artifacts: false, metrics: false, issues: false } } as const;
}

async function waitFor<T>(read: () => Promise<T | undefined>, timeoutMs = 1000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for test state.");
}

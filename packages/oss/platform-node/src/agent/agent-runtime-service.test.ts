import { describe, expect, it } from "vitest";
import type { AgentProfile } from "@any-harness/sdk/api";
import { createEmptyAgentState, type AgentState, type AgentStateStore } from "./types";
import { AgentRuntimeService } from "./agent-runtime-service";
import { CodexAppServerConnector } from "./connectors/codex/connector";
import { FakeAgentServerConnector } from "./connectors/fake/connector";
import { MockCodexTransport } from "./testing/mock-codex-transport";
import { AgentResultRepository } from "./runtime-mcp/result-repository";
import { RuntimeMcpService } from "./runtime-mcp/runtime-mcp-service";
import type { AgentServerConnector } from "./core/connector";

describe("AgentRuntimeService", () => {
  it("persists canonical events emitted by the fake connector", async () => {
    const store = createMemoryStore([fakeProfile]);
    const service = createService(store, [new FakeAgentServerConnector({ emitToolCall: true, emitMcpCall: true })]);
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
    expect(result.structuredResult).toMatchObject({ status: "pass", result: { ok: true } });
    expect(data.agentResultSubmissions).toEqual([expect.objectContaining({ executionId: "nex_1", status: "finalized" })]);
    expect(data.agentProtocolEvents).toHaveLength(1);
    expect(events.map((event) => event.type)).toEqual(expect.arrayContaining(["protocol", "message", "tool_call", "mcp_call"]));
    expect(events[0]).toMatchObject({ type: "message", role: "user", content: "Implement the feature" });
  });

  it("runs the official Codex initialize/thread/turn flow and persists authoritative items", async () => {
    const transport = new MockCodexTransport();
    const connector = new CodexAppServerConnector({ transportFactory: () => transport, detectVersion: async () => "codex-cli 0.134.0" });
    const store = createMemoryStore([codexProfile]);
    const service = createService(store, [connector]);

    const result = await service.runTurn({
      runId: "run_2",
      nodeId: "impl",
      executionId: "nex_2",
      attempt: 1,
      profile: codexProfile,
      systemPrompt: "You are the workflow implementation agent.",
      prompt: "Run tests",
      skills: [{ name: "test-runner", path: "/skills/test-runner/SKILL.md" }],
      mcpServers: { docs: { url: "https://docs.example.com/mcp", enabled: true } },
      cwd: "/workspace/project",
      timeoutSec: 5,
      resultContract: resultContract("optional"),
      onEvent: () => undefined
    });

    const data = await store.load();
    expect(result).toMatchObject({ processStatus: "completed", threadId: "thr_123", turnId: "turn_456", outputText: "All tests pass." });
    expect(transport.sent.slice(0, 4).map((message) => message.method)).toEqual(["initialize", "initialized", "thread/start", "turn/start"]);
    expect(transport.sent[2]).toMatchObject({ params: { cwd: "/workspace/project", approvalPolicy: "never", sandbox: "workspace-write", model: "gpt-5.4-mini" } });
    expect(transport.sent[2]).toMatchObject({ params: { config: {
      plugins: { "figma@openai-curated": { enabled: false } },
      mcp_servers: {
        figma: { url: "https://mcp.figma.com/mcp", enabled: false },
        docs: { url: "https://docs.example.com/mcp", enabled: true },
        "any-harness-runtime": { enabled: true }
      }
    } } });
    expect(transport.sent[2]).toMatchObject({ params: { developerInstructions: expect.stringMatching(/^You are the workflow implementation agent\.[\s\S]+Runtime MCP/) } });
    expect(transport.sent[3]).toMatchObject({ params: { threadId: "thr_123", input: [
      { type: "text", text: "Run tests" },
      { type: "skill", name: "test-runner", path: "/skills/test-runner/SKILL.md" }
    ], model: "gpt-5.4-mini" } });
    expect(data.agentSessions[0]).toMatchObject({ protocolSessionId: "thr_123", threadId: "thr_123", turnId: "turn_456", status: "completed" });
    expect(data.agentMessages.find((message) => message.itemId === "msg_1")).toMatchObject({ content: "All tests pass.", phase: "final_answer" });
    expect(data.agentToolCalls).toEqual([expect.objectContaining({ itemId: "cmd_1", status: "completed", name: "npm test" })]);
    expect(data.agentMcpCalls).toEqual([expect.objectContaining({ itemId: "mcp_1", status: "completed", serverName: "docs", toolName: "search" })]);
    expect(data.agentProtocolEvents.some((event) => event.method === "turn/completed")).toBe(true);
    expect(JSON.stringify(data.agentProtocolEvents)).not.toContain("Bearer ");
  });

  it("adds one recovery turn when a required Runtime MCP result is missing", async () => {
    const transport = new MockCodexTransport();
    const connector = new CodexAppServerConnector({ transportFactory: () => transport, detectVersion: async () => "codex-cli 0.134.0" });
    const store = createMemoryStore([codexProfile]);
    const service = createService(store, [connector]);

    const result = await service.runTurn({
      runId: "run_required",
      nodeId: "impl",
      executionId: "nex_required",
      attempt: 1,
      profile: codexProfile,
      prompt: "Return a structured result",
      cwd: "/workspace/project",
      timeoutSec: 5,
      resultContract: resultContract("required"),
      onEvent: () => undefined
    });

    const turnStarts = transport.sent.filter((message) => message.method === "turn/start");
    expect(turnStarts).toHaveLength(2);
    expect(turnStarts[1]).toMatchObject({ params: { input: [{ type: "text", text: expect.stringContaining("submit_result now") }] } });
    expect(transport.sent.find((message) => message.method === "thread/start")).toMatchObject({ params: {
      developerInstructions: expect.stringContaining("A final assistant message is not a valid execution result"),
      config: { mcp_servers: { "any-harness-runtime": { required: true, enabled_tools: ["submit_result"] } } }
    } });
    expect(result).toMatchObject({ processStatus: "completed", turnId: "turn_recovery_1", metadata: { resultRecoveryAttempted: true } });
    expect(result.structuredResult).toBeUndefined();
    expect(result.structuredResultDiagnostics).toMatchObject({ acceptedCount: 0, rejectedCount: 0 });
  });

  it("resumes an existing Codex thread before starting the next turn", async () => {
    const transport = new MockCodexTransport();
    const connector = new CodexAppServerConnector({ transportFactory: () => transport, detectVersion: async () => "codex-cli 0.134.0" });
    const store = createMemoryStore([codexProfile]);
    const service = createService(store, [connector]);

    await expect(service.runTurn({
      runId: "run_continued",
      nodeId: "impl",
      executionId: "nex_continued",
      attempt: 1,
      profile: codexProfile,
      prompt: "Continue from the previous answer",
      threadId: "thr_existing",
      cwd: "/workspace/project",
      timeoutSec: 5,
      resultContract: resultContract("optional"),
      onEvent: () => undefined
    })).resolves.toMatchObject({ processStatus: "completed", threadId: "thr_existing" });

    expect(transport.sent.slice(0, 4).map((message) => message.method)).toEqual(["initialize", "initialized", "thread/resume", "turn/start"]);
    expect(transport.sent[2]).toMatchObject({ params: { threadId: "thr_existing", cwd: "/workspace/project" } });
    expect(transport.sent[3]).toMatchObject({ params: { threadId: "thr_existing", input: [{ type: "text", text: "Continue from the previous answer" }] } });
  });

  it("persists and resolves Codex server requests through the active connector session", async () => {
    const transport = new MockCodexTransport(true);
    const connector = new CodexAppServerConnector({ transportFactory: () => transport, detectVersion: async () => "codex-cli 0.134.0" });
    const store = createMemoryStore([codexProfile]);
    const service = createService(store, [connector]);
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

  it("auto-approves only the execution-scoped Runtime MCP elicitation", async () => {
    const transport = new MockCodexTransport(false, true);
    const connector = new CodexAppServerConnector({ transportFactory: () => transport, detectVersion: async () => "codex-cli 0.134.0" });
    const store = createMemoryStore([codexProfile]);
    const service = createService(store, [connector]);

    await expect(service.runTurn({
      runId: "run_runtime_mcp_approval",
      nodeId: "impl",
      executionId: "nex_runtime_mcp_approval",
      attempt: 1,
      profile: codexProfile,
      prompt: "Submit a result",
      cwd: "/workspace/project",
      timeoutSec: 5,
      resultContract: resultContract("optional"),
      onEvent: () => undefined
    })).resolves.toMatchObject({ processStatus: "completed" });

    expect(transport.sent).toContainEqual({ id: 91, result: { action: "accept", content: null, _meta: null } });
    expect((await store.load()).agentServerRequests).toHaveLength(0);
  });

  it("cancels a run while its connector session is still starting", async () => {
    const startingProfile: AgentProfile = { ...fakeProfile, id: "starting", runtimeKind: "starting" };
    const connector: AgentServerConnector = {
      kind: "starting",
      label: "Starting connector",
      async healthCheck() { return { ok: true }; },
      async capabilities() {
        return {
          modes: ["oneshot"], supportsCancel: true, supportsSkills: false, supportsMcp: false,
          supportsServerRequests: false, supportsRuntimeMcpBinding: false, protocol: "test"
        };
      },
      async startSession(_input, signal) {
        if (signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
        });
      }
    };
    const store = createMemoryStore([startingProfile]);
    const service = createService(store, [connector]);
    const turn = service.runTurn({
      runId: "run_starting",
      nodeId: "plan",
      executionId: "nex_starting",
      attempt: 1,
      profile: startingProfile,
      prompt: "Plan work",
      cwd: "/workspace/project",
      timeoutSec: 5,
      resultContract: resultContract("disabled"),
      onEvent: () => undefined
    });
    await waitFor(async () => (await store.load()).agentSessions[0]);

    await service.stopRun("run_starting", "user stopped");

    await expect(turn).resolves.toMatchObject({ processStatus: "canceled" });
    expect((await store.load()).agentSessions[0]).toMatchObject({ status: "canceled", metadataJson: { reason: "user stopped" } });
    await service.close();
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
  const data = createEmptyAgentState(agentProfiles);
  return {
    async load() { return structuredClone(data); },
    async mutate<T>(fn: (shape: AgentState) => T | Promise<T>) { return fn(data); }
  } satisfies AgentStateStore;
}

function createService(store: ReturnType<typeof createMemoryStore>, connectors: ConstructorParameters<typeof AgentRuntimeService>[1]) {
  return new AgentRuntimeService(store, connectors, new RuntimeMcpService(new AgentResultRepository(store), { listen: false }));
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

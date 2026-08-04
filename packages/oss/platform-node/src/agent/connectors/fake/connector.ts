import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AgentProfile } from "@any-harness/sdk/api";
import { AsyncEventQueue } from "../../core/async-event-queue";
import type { AgentRuntimeEvent, AgentRuntimeResult } from "../../core/events";
import type { AgentServerConnector, AgentSessionInput } from "../../core/connector";
import { nowIso } from "../../core/connector";

export interface FakeAgentConnectorOptions {
  delayMs?: number;
  fail?: boolean;
  emitToolCall?: boolean;
  emitMcpCall?: boolean;
  submitResult?: boolean;
  structuredResult?: {
    status: "pass" | "failure" | "partial" | "blocked";
    summary: string;
    result?: unknown;
  };
}

export class FakeAgentServerConnector implements AgentServerConnector {
  readonly kind = "fake";
  readonly label = "Fake Agent Server";

  constructor(private readonly options: FakeAgentConnectorOptions = {}) {}

  async healthCheck(_profile: AgentProfile) {
    return { ok: true, version: "fake-2" };
  }

  async capabilities(profile: AgentProfile) {
    return {
      modes: profile.supportedModes,
      supportsCancel: true,
      supportsSkills: true,
      supportsMcp: true,
      supportsServerRequests: false,
      supportsRuntimeMcpBinding: true,
      protocol: "fake-agent-v2"
    };
  }

  async startSession(input: AgentSessionInput, signal: AbortSignal) {
    const sessionId = input.threadId ?? `fake-${input.localSessionId}`;
    const queue = new AsyncEventQueue<AgentRuntimeEvent>();
    let canceled = false;
    const result = this.run(input, sessionId, queue, signal, () => canceled);
    return {
      sessionId,
      events: queue,
      result,
      async sendInput(_content: string) {},
      async cancel(_reason?: string) { canceled = true; },
      async resolveRequest(requestId: string, _response: unknown) {
        throw new Error(`Fake connector has no pending request: ${requestId}`);
      },
      async close() { queue.end(); }
    };
  }

  private async run(
    input: AgentSessionInput,
    sessionId: string,
    queue: AsyncEventQueue<AgentRuntimeEvent>,
    signal: AbortSignal,
    isCanceled: () => boolean
  ): Promise<AgentRuntimeResult> {
    const threadId = sessionId;
    const turnId = `${sessionId}-turn`;
    const delayMs = this.options.delayMs ?? 5;
    try {
      queue.push({ type: "protocol", direction: "client", kind: "request", method: "session/start", payload: { prompt: input.prompt }, threadId, turnId, ts: nowIso() });
      await delay(delayMs);
      if (this.options.emitToolCall) {
        queue.push({
          type: "tool_call", itemId: `${turnId}-tool`, itemType: "fakeTool", name: "fake.inspect", status: "completed",
          input: { cwd: input.workspaceRoot }, output: { ok: true }, threadId, turnId, ts: nowIso()
        });
      }
      if (this.options.emitMcpCall) {
        queue.push({
          type: "mcp_call", itemId: `${turnId}-mcp`, serverName: "fake-mcp", toolName: "fake_tool", status: "completed",
          input: { value: 1 }, output: { value: 2 }, threadId, turnId, ts: nowIso()
        });
      }
      if (input.runtimeMcp?.tools.includes("submit_result") && this.options.submitResult !== false) {
        const structured = this.options.structuredResult ?? { status: "pass" as const, summary: "Fake agent completed the requested work.", result: { ok: true } };
        const toolInput = { idempotencyKey: "fake-final", ...structured };
        const output = await callRuntimeMcp(input.runtimeMcp, "submit_result", toolInput);
        queue.push({
          type: "mcp_call", itemId: `${turnId}-runtime-result`, serverName: input.runtimeMcp.serverName, toolName: "submit_result",
          status: output.isError ? "failed" : "completed", input: toolInput, output, threadId, turnId, ts: nowIso()
        });
      }
      queue.push({ type: "message", itemId: `${turnId}-message`, role: "agent", content: `Profile: ${input.profile.name}`, phase: "final_answer", threadId, turnId, ts: nowIso() });
      if (this.options.fail) queue.push({ type: "error", message: "Fake agent failed by configuration.", threadId, turnId, ts: nowIso() });
      await delay(delayMs);
      const canceled = signal.aborted || isCanceled();
      return {
        processStatus: canceled ? "canceled" : this.options.fail ? "failed" : "completed",
        protocolSessionId: sessionId,
        threadId,
        turnId,
        outputText: `Profile: ${input.profile.name}`,
        errorText: this.options.fail ? "Fake agent failed by configuration." : undefined
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      queue.push({ type: "error", message, threadId, turnId, ts: nowIso() });
      return { processStatus: "failed", protocolSessionId: sessionId, threadId, turnId, outputText: "", errorText: message };
    } finally {
      queue.end();
    }
  }
}

async function callRuntimeMcp(binding: NonNullable<AgentSessionInput["runtimeMcp"]>, name: string, args: Record<string, unknown>) {
  if (binding.invokeTool) return binding.invokeTool(name, args);
  const client = new Client({ name: "any-harness-fake-agent", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(binding.url), { requestInit: { headers: binding.headers } });
  try {
    await client.connect(transport);
    return await client.callTool({ name, arguments: args });
  } finally {
    await client.close();
  }
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

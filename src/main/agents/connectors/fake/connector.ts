import type { AgentProfile } from "../../../../shared/types";
import type { AgentRuntimeEvent } from "../../core/events";
import type { AgentServerConnector, AgentSessionInput } from "../../core/connector";
import { nowIso } from "../../core/connector";

export interface FakeAgentConnectorOptions {
  delayMs?: number;
  fail?: boolean;
  emitToolCall?: boolean;
  emitMcpCall?: boolean;
}

export class FakeAgentServerConnector implements AgentServerConnector {
  readonly kind = "fake";
  readonly label = "Fake Agent Server";

  constructor(private readonly options: FakeAgentConnectorOptions = {}) {}

  async healthCheck(_profile: AgentProfile) {
    return { ok: true, version: "fake-1" };
  }

  async capabilities(profile: AgentProfile) {
    return {
      modes: profile.supportedModes,
      supportsCancel: true,
      supportsMcp: true,
      supportsServerRequests: false,
      protocol: "fake-agent-v1"
    };
  }

  async startSession(input: AgentSessionInput, signal: AbortSignal) {
    const sessionId = `fake-${input.localSessionId}`;
    const events = this.createEvents(input, sessionId);
    return {
      sessionId,
      events: streamEvents(events, signal, this.options.delayMs ?? 5),
      result: collectResult(events, signal, this.options.delayMs ?? 5, this.options.fail ?? false, sessionId),
      async sendInput(_content: string) {},
      async cancel(_reason?: string) {},
      async resolveRequest(requestId: string, _response: unknown) {
        throw new Error(`Fake connector has no pending request: ${requestId}`);
      },
      async close() {}
    };
  }

  private createEvents(input: AgentSessionInput, sessionId: string): AgentRuntimeEvent[] {
    const threadId = sessionId;
    const turnId = `${sessionId}-turn`;
    const events: AgentRuntimeEvent[] = [
      { type: "protocol", direction: "client", kind: "request", method: "session/start", payload: { prompt: input.prompt }, threadId, turnId, ts: nowIso() },
      { type: "message", itemId: `${turnId}-message`, role: "agent", content: `Profile: ${input.profile.name}`, phase: "final_answer", threadId, turnId, ts: nowIso() }
    ];
    if (this.options.emitToolCall) {
      events.push({
        type: "tool_call",
        itemId: `${turnId}-tool`,
        itemType: "fakeTool",
        name: "fake.inspect",
        status: "completed",
        input: { cwd: input.workspaceRoot },
        output: { ok: true },
        threadId,
        turnId,
        ts: nowIso()
      });
    }
    if (this.options.emitMcpCall) {
      events.push({
        type: "mcp_call",
        itemId: `${turnId}-mcp`,
        serverName: "fake-mcp",
        toolName: "fake_tool",
        status: "completed",
        input: { value: 1 },
        output: { value: 2 },
        threadId,
        turnId,
        ts: nowIso()
      });
    }
    if (this.options.fail) events.push({ type: "error", message: "Fake agent failed by configuration.", threadId, turnId, ts: nowIso() });
    return events;
  }
}

async function* streamEvents(events: AgentRuntimeEvent[], signal: AbortSignal, delayMs: number) {
  for (const event of events) {
    if (signal.aborted) return;
    yield event;
    await delay(delayMs);
  }
}

async function collectResult(events: AgentRuntimeEvent[], signal: AbortSignal, delayMs: number, fail: boolean, sessionId: string) {
  await delay(delayMs * events.length);
  return {
    processStatus: signal.aborted ? "canceled" as const : fail ? "failed" as const : "completed" as const,
    protocolSessionId: sessionId,
    threadId: sessionId,
    turnId: `${sessionId}-turn`,
    outputText: events.filter((event) => event.type === "message").map((event) => event.content).join("\n"),
    errorText: fail ? "Fake agent failed by configuration." : undefined
  };
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

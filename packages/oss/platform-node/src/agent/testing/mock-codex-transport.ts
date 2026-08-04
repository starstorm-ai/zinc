import type { CodexAppServerTransport, CodexTransportStartOptions } from "../connectors/codex/transport";

export class MockCodexTransport implements CodexAppServerTransport {
  readonly sent: Array<Record<string, unknown>> = [];
  private readonly messageListeners = new Set<(message: unknown) => void>();
  private readonly diagnosticListeners = new Set<(message: string) => void>();
  private readonly exitListeners = new Set<(error?: Error) => void>();
  private turnCount = 0;
  private threadId = "thr_123";

  constructor(private readonly requestApproval = false, private readonly requestRuntimeMcpApproval = false) {}

  async start(_options: CodexTransportStartOptions) {}

  send(raw: unknown) {
    const message = raw as Record<string, unknown>;
    this.sent.push(message);
    const method = message.method;
    if (method === "initialize") this.emit({ id: message.id, result: { userAgent: "codex-cli/0.134.0" } });
    if (method === "thread/start") this.emit({ id: message.id, result: { thread: { id: this.threadId, sessionId: this.threadId }, model: "gpt-test" } });
    if (method === "thread/resume") {
      this.threadId = String((message.params as { threadId?: unknown } | undefined)?.threadId ?? "thr_existing");
      this.emit({ id: message.id, result: { thread: { id: this.threadId, sessionId: this.threadId }, model: "gpt-test" } });
    }
    if (method === "turn/start") {
      this.turnCount += 1;
      const currentTurnId = this.turnCount === 1 ? "turn_456" : `turn_recovery_${this.turnCount - 1}`;
      this.emit({ id: message.id, result: { turn: { id: currentTurnId, status: "inProgress", items: [], error: null } } });
      queueMicrotask(() => {
        if (this.requestApproval && this.turnCount === 1) this.emitApproval();
        else if (this.requestRuntimeMcpApproval && this.turnCount === 1) this.emitRuntimeMcpApproval();
        else this.emitCompletedTurn(currentTurnId);
      });
    }
    if (message.id === 90 && Object.prototype.hasOwnProperty.call(message, "result")) queueMicrotask(() => this.emitCompletedTurn("turn_456"));
    if (message.id === 91 && Object.prototype.hasOwnProperty.call(message, "result")) queueMicrotask(() => this.emitCompletedTurn("turn_456"));
    if (method === "turn/interrupt") this.emit({ id: message.id, result: {} });
  }

  async close() {}

  onMessage(listener: (message: unknown) => void) {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onDiagnostic(listener: (message: string) => void) {
    this.diagnosticListeners.add(listener);
    return () => this.diagnosticListeners.delete(listener);
  }

  onExit(listener: (error?: Error) => void) {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  private emit(message: unknown) {
    for (const listener of this.messageListeners) listener(message);
  }

  private emitApproval() {
    this.emit({
      id: 90,
      method: "item/commandExecution/requestApproval",
      params: { threadId: this.threadId, turnId: "turn_456", itemId: "cmd_approval", startedAtMs: Date.now(), command: "git status", cwd: "/workspace/project" }
    });
  }

  private emitRuntimeMcpApproval() {
    this.emit({
      id: 91,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: this.threadId,
        turnId: "turn_456",
        serverName: "any-harness-runtime",
        mode: "form",
        message: "Allow submit_result?",
        requestedSchema: { type: "object", properties: {} },
        _meta: { codex_approval_kind: "mcp_tool_call", tool_title: "Submit execution result" }
      }
    });
  }

  private emitCompletedTurn(turnId: string) {
    this.emit({ method: "item/started", params: { threadId: this.threadId, turnId, item: { type: "commandExecution", id: "cmd_1", command: "npm test", cwd: "/workspace/project", status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null } } });
    this.emit({ method: "item/completed", params: { threadId: this.threadId, turnId, item: { type: "commandExecution", id: "cmd_1", command: "npm test", cwd: "/workspace/project", status: "completed", commandActions: [], aggregatedOutput: "passed", exitCode: 0, durationMs: 20 } } });
    this.emit({ method: "item/started", params: { threadId: this.threadId, turnId, item: { type: "mcpToolCall", id: "mcp_1", server: "docs", tool: "search", status: "inProgress", arguments: { q: "app server" }, result: null, error: null, durationMs: null } } });
    this.emit({ method: "item/completed", params: { threadId: this.threadId, turnId, item: { type: "mcpToolCall", id: "mcp_1", server: "docs", tool: "search", status: "completed", arguments: { q: "app server" }, result: { content: [] }, error: null, durationMs: 10 } } });
    this.emit({ method: "item/completed", params: { threadId: this.threadId, turnId, item: { type: "agentMessage", id: "msg_1", text: "All tests pass.", phase: "final_answer" } } });
    this.emit({ method: "turn/completed", params: { threadId: this.threadId, turn: { id: turnId, status: "completed", items: [], error: null } } });
  }
}

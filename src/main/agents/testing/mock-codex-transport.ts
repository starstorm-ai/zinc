import type { CodexAppServerTransport, CodexTransportStartOptions } from "../connectors/codex/transport";

export class MockCodexTransport implements CodexAppServerTransport {
  readonly sent: Array<Record<string, unknown>> = [];
  private readonly messageListeners = new Set<(message: unknown) => void>();
  private readonly diagnosticListeners = new Set<(message: string) => void>();
  private readonly exitListeners = new Set<(error?: Error) => void>();

  constructor(private readonly requestApproval = false) {}

  async start(_options: CodexTransportStartOptions) {}

  send(raw: unknown) {
    const message = raw as Record<string, unknown>;
    this.sent.push(message);
    const method = message.method;
    if (method === "initialize") this.emit({ id: message.id, result: { userAgent: "codex-cli/0.134.0" } });
    if (method === "thread/start") this.emit({ id: message.id, result: { thread: { id: "thr_123", sessionId: "thr_123" }, model: "gpt-test" } });
    if (method === "turn/start") {
      this.emit({ id: message.id, result: { turn: { id: "turn_456", status: "inProgress", items: [], error: null } } });
      queueMicrotask(() => this.requestApproval ? this.emitApproval() : this.emitCompletedTurn());
    }
    if (message.id === 90 && Object.prototype.hasOwnProperty.call(message, "result")) queueMicrotask(() => this.emitCompletedTurn());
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
      params: { threadId: "thr_123", turnId: "turn_456", itemId: "cmd_approval", startedAtMs: Date.now(), command: "git status", cwd: "/workspace/project" }
    });
  }

  private emitCompletedTurn() {
    this.emit({ method: "item/started", params: { threadId: "thr_123", turnId: "turn_456", item: { type: "commandExecution", id: "cmd_1", command: "npm test", cwd: "/workspace/project", status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null } } });
    this.emit({ method: "item/completed", params: { threadId: "thr_123", turnId: "turn_456", item: { type: "commandExecution", id: "cmd_1", command: "npm test", cwd: "/workspace/project", status: "completed", commandActions: [], aggregatedOutput: "passed", exitCode: 0, durationMs: 20 } } });
    this.emit({ method: "item/started", params: { threadId: "thr_123", turnId: "turn_456", item: { type: "mcpToolCall", id: "mcp_1", server: "docs", tool: "search", status: "inProgress", arguments: { q: "app server" }, result: null, error: null, durationMs: null } } });
    this.emit({ method: "item/completed", params: { threadId: "thr_123", turnId: "turn_456", item: { type: "mcpToolCall", id: "mcp_1", server: "docs", tool: "search", status: "completed", arguments: { q: "app server" }, result: { content: [] }, error: null, durationMs: 10 } } });
    this.emit({ method: "item/completed", params: { threadId: "thr_123", turnId: "turn_456", item: { type: "agentMessage", id: "msg_1", text: "All tests pass.", phase: "final_answer" } } });
    this.emit({ method: "turn/completed", params: { threadId: "thr_123", turn: { id: "turn_456", status: "completed", items: [], error: null } } });
  }
}

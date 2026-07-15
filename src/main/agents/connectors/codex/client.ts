import {
  rpcNotificationSchema,
  rpcRequestSchema,
  rpcResponseSchema,
  type RpcId,
  type RpcNotification,
  type RpcRequest
} from "./schema";
import type { CodexAppServerTransport, CodexTransportStartOptions } from "./transport";

export interface CodexAppServerClientOptions {
  transport: CodexAppServerTransport;
  handleServerRequest: (request: RpcRequest) => Promise<unknown>;
  onNotification: (notification: RpcNotification) => void;
  onDiagnostic?: (message: string) => void;
  onExit?: (error?: Error) => void;
  onWireMessage?: (direction: "client" | "server", message: unknown) => void;
}

export class CodexAppServerClient {
  private nextRequestId = 1;
  private started = false;
  private closed = false;
  private readonly pending = new Map<RpcId, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly unsubscribe: Array<() => void> = [];

  constructor(private readonly options: CodexAppServerClientOptions) {}

  async start(options: CodexTransportStartOptions) {
    if (this.started) return;
    this.started = true;
    this.unsubscribe.push(this.options.transport.onMessage((message) => this.receive(message)));
    this.unsubscribe.push(this.options.transport.onDiagnostic((message) => this.options.onDiagnostic?.(message)));
    this.unsubscribe.push(this.options.transport.onExit((error) => this.handleExit(error)));
    await this.options.transport.start(options);
  }

  request(method: string, params: unknown) {
    if (!this.started || this.closed) return Promise.reject(new Error("Codex App Server client is not active."));
    const id = this.nextRequestId++;
    const message = { method, id, params };
    const promise = new Promise<unknown>((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.send(message);
    return promise;
  }

  notify(method: string, params: unknown) {
    if (!this.started || this.closed) throw new Error("Codex App Server client is not active.");
    this.send({ method, params });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending(new Error("Codex App Server client closed."));
    for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
    await this.options.transport.close();
  }

  private send(message: unknown) {
    this.options.onWireMessage?.("client", message);
    this.options.transport.send(message);
  }

  private receive(raw: unknown) {
    this.options.onWireMessage?.("server", raw);
    const request = rpcRequestSchema.safeParse(raw);
    if (request.success) {
      void this.answerServerRequest(request.data);
      return;
    }
    const response = rpcResponseSchema.safeParse(raw);
    if (response.success) {
      const pending = this.pending.get(response.data.id);
      if (!pending) return;
      this.pending.delete(response.data.id);
      if (response.data.error) {
        pending.reject(new CodexRpcError(response.data.error.code, response.data.error.message, response.data.error.data));
      } else {
        pending.resolve(response.data.result);
      }
      return;
    }
    const notification = rpcNotificationSchema.safeParse(raw);
    if (notification.success) this.options.onNotification(notification.data);
    else this.options.onDiagnostic?.("Received an invalid Codex App Server message.");
  }

  private async answerServerRequest(request: RpcRequest) {
    try {
      const result = await this.options.handleServerRequest(request);
      this.send({ id: request.id, result });
    } catch (error) {
      const rpcError = error instanceof CodexRpcError ? error : new CodexRpcError(-32603, error instanceof Error ? error.message : String(error));
      this.send({ id: request.id, error: { code: rpcError.code, message: rpcError.message, data: rpcError.data } });
    }
  }

  private handleExit(error?: Error) {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending(error ?? new Error("Codex App Server exited."));
    this.options.onExit?.(error);
  }

  private rejectPending(error: Error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

export class CodexRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message);
    this.name = "CodexRpcError";
  }
}

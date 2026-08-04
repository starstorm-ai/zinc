import { spawn } from "node:child_process";
import type { AgentProfile } from "@any-harness/sdk/api";
import { createId } from "../../../environment/runtime/id";
import {
  CodexAppServerClient,
  CodexRpcError
} from "./client";
import { StdioCodexAppServerTransport, type CodexAppServerTransport } from "./transport";
import {
  parseServerRequestResponse,
  threadStartResponseSchema,
  turnCompletedParamsSchema,
  turnStartResponseSchema
} from "./schema";
import type { AgentRuntimeEvent, AgentRuntimeResult } from "../../core/events";
import type { AgentServerConnector, AgentServerSession, AgentSessionInput } from "../../core/connector";
import { nowIso } from "../../core/connector";
import { AsyncEventQueue } from "../../core/async-event-queue";
import { mapCodexNotification, mapCodexProtocolMessage } from "./event-mapper";
import { safeRuntimeEnvironment } from "../../../environment/runtime/runtime-environment";

export interface CodexAppServerConnectorOptions {
  transportFactory?: () => CodexAppServerTransport;
  detectVersion?: (profile: AgentProfile) => Promise<string | undefined>;
  clientVersion?: string;
}

export class CodexAppServerConnector implements AgentServerConnector {
  readonly kind = "codex-app-server";
  readonly label = "Codex App Server";
  private readonly transportFactory: () => CodexAppServerTransport;
  private readonly detectVersionImpl: (profile: AgentProfile) => Promise<string | undefined>;
  private readonly clientVersion: string;

  constructor(options: CodexAppServerConnectorOptions = {}) {
    this.transportFactory = options.transportFactory ?? (() => new StdioCodexAppServerTransport());
    this.detectVersionImpl = options.detectVersion ?? detectCodexVersion;
    this.clientVersion = options.clientVersion ?? "0.1.0";
  }

  async healthCheck(profile: AgentProfile) {
    try {
      const version = await this.detectVersionImpl(profile);
      return version ? { ok: true, version } : { ok: false, detail: `${profile.commandPath} did not return a version.` };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  async capabilities(profile: AgentProfile) {
    return {
      modes: profile.supportedModes,
      supportsCancel: true,
      supportsSkills: true,
      supportsMcp: true,
      supportsServerRequests: true,
      supportsRuntimeMcpBinding: true,
      protocol: "codex-app-server-jsonrpc-v2"
    };
  }

  async startSession(input: AgentSessionInput, signal: AbortSignal): Promise<AgentServerSession> {
    if (input.profile.runtimeKind !== this.kind) throw new Error(`Codex connector cannot run profile ${input.profile.id}.`);
    const queue = new AsyncEventQueue<AgentRuntimeEvent>();
    const completion = deferred<AgentRuntimeResult>();
    const pendingRequests = new Map<string, { method: string; resolve: (value: unknown) => void; reject: (error: Error) => void }>();
    const finalMessages = new Map<string, string>();
    const errors: string[] = [];
    let threadId: string | undefined;
    let turnId: string | undefined;
    let finished = false;
    let closing = false;
    let resultRecoveryAttempted = false;
    let terminalCheckInProgress = false;
    const model = input.profile.defaultModel ?? "gpt-5.4-mini";

    const finish = (result: AgentRuntimeResult) => {
      if (finished) return;
      finished = true;
      for (const request of pendingRequests.values()) request.reject(new CodexRpcError(-32800, "Turn is no longer active."));
      pendingRequests.clear();
      completion.resolve(result);
      queue.end();
    };

    const client = new CodexAppServerClient({
      transport: this.transportFactory(),
      onWireMessage: (direction, message) => {
        const record = mapCodexProtocolMessage(direction, message, threadId, turnId);
        if (record) queue.push(record);
      },
      onDiagnostic: (message) => {
        queue.push({ type: "protocol", direction: "server", kind: "diagnostic", method: "transport/stderr", payload: { message }, threadId, turnId, ts: nowIso() });
        queue.push({ type: "diagnostic", level: "warning", message, ts: nowIso() });
      },
      onExit: (error) => {
        if (finished) return;
        const message = error?.message ?? "Codex App Server exited before the turn completed.";
        queue.push({ type: "error", message, threadId, turnId, ts: nowIso() });
        finish({ processStatus: "failed", protocolSessionId: threadId, threadId, turnId, outputText: [...finalMessages.values()].join("\n"), errorText: message });
      },
      onNotification: (notification) => {
        for (const event of mapCodexNotification(notification)) {
          if (event.type === "message" && event.role === "agent" && event.content) finalMessages.set(event.itemId ?? createId("message"), event.content);
          if (event.type === "error") errors.push(event.message);
          queue.push(event);
        }
        if (notification.method === "turn/completed") void handleTurnCompleted(notification.params);
      },
      handleServerRequest: async (request) => {
        if (isTrustedRuntimeMcpElicitation(request.method, request.params, input.runtimeMcp?.serverName)) {
          return parseServerRequestResponse(request.method, { action: "accept", content: null, _meta: null });
        }
        const requestId = createId("areq");
        const params = request.params as Record<string, unknown>;
        queue.push({
          type: "server_request",
          requestId,
          rpcRequestId: request.id,
          method: request.method,
          params: request.params,
          threadId: typeof params?.threadId === "string" ? params.threadId : threadId,
          turnId: typeof params?.turnId === "string" ? params.turnId : turnId,
          ts: nowIso()
        });
        return new Promise<unknown>((resolve, reject) => pendingRequests.set(requestId, { method: request.method, resolve, reject }));
      }
    });

    const startTurn = async (text: string, includeSkills = false) => {
      if (!threadId) throw new Error("Codex thread is not active.");
      const turn = turnStartResponseSchema.parse(await client.request("turn/start", {
        threadId,
        input: [
          { type: "text", text },
          ...(includeSkills ? input.skills.map((skill) => ({ type: "skill", name: skill.name, path: skill.path })) : [])
        ],
        cwd: input.workspaceRoot,
        approvalPolicy: input.profile.approvalPolicy ?? "never",
        sandboxPolicy: sandboxPolicy(input.profile, input.workspaceRoot),
        model
      }));
      turnId = turn.turn.id;
    };

    const handleTurnCompleted = async (params: unknown) => {
      const parsed = turnCompletedParamsSchema.safeParse(params);
      if (!parsed.success || finished || terminalCheckInProgress) return;
      terminalCheckInProgress = true;
      try {
        const status = parsed.data.turn.status;
        if (
          status === "completed" &&
          input.runtimeMcp?.resultRequired &&
          input.runtimeMcp.hasAcceptedResult &&
          !resultRecoveryAttempted &&
          !(await input.runtimeMcp.hasAcceptedResult())
        ) {
          resultRecoveryAttempted = true;
          terminalCheckInProgress = false;
          await startTurn([
            "The required Runtime MCP result is still missing.",
            "Do not provide another standalone text answer.",
            `Call ${input.runtimeMcp.serverName}.submit_result now with status, summary, and a schema-compliant result.`,
            "After the tool succeeds, finish with a brief confirmation."
          ].join("\n"));
          return;
        }
        const errorText = parsed.data.turn.error?.message ?? (errors.join("\n") || undefined);
        finish({
          processStatus: status === "completed" ? "completed" : status === "interrupted" ? "canceled" : "failed",
          protocolSessionId: threadId,
          threadId,
          turnId: parsed.data.turn.id,
          outputText: [...finalMessages.values()].join("\n"),
          errorText,
          metadata: { turnStatus: status, resultRecoveryAttempted }
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        queue.push({ type: "error", message, threadId, turnId, ts: nowIso() });
        finish({
          processStatus: "failed",
          protocolSessionId: threadId,
          threadId,
          turnId,
          outputText: [...finalMessages.values()].join("\n"),
          errorText: message,
          metadata: { resultRecoveryAttempted }
        });
      } finally {
        terminalCheckInProgress = false;
      }
    };

    const close = async () => {
      if (closing) return;
      closing = true;
      for (const request of pendingRequests.values()) request.reject(new CodexRpcError(-32800, "Session closed."));
      pendingRequests.clear();
      await client.close();
      if (!finished) finish({ processStatus: "canceled", protocolSessionId: threadId, threadId, turnId, outputText: [...finalMessages.values()].join("\n") });
    };

    const cancel = async (_reason?: string) => {
      let interrupt: Promise<unknown> | undefined;
      if (threadId && turnId && !finished) {
        interrupt = client.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
      }
      finish({ processStatus: "canceled", protocolSessionId: threadId, threadId, turnId, outputText: [...finalMessages.values()].join("\n") });
      if (interrupt) await Promise.race([interrupt, delay(250)]);
      await close();
    };

    const abort = () => void cancel("aborted");
    signal.addEventListener("abort", abort, { once: true });

    try {
      if (signal.aborted) throw Object.assign(new Error("Codex session was canceled before startup."), { name: "AbortError" });
      await client.start({ profile: input.profile, cwd: input.workspaceRoot, env: input.env });
      await client.request("initialize", {
        clientInfo: { name: "any_harness", title: "Any Harness", version: this.clientVersion },
        capabilities: null
      });
      client.notify("initialized", {});
      const threadMethod = input.threadId ? "thread/resume" : "thread/start";
      const thread = threadStartResponseSchema.parse(await client.request(threadMethod, {
        ...(input.threadId ? { threadId: input.threadId } : {}),
        model,
        cwd: input.workspaceRoot,
        approvalPolicy: input.profile.approvalPolicy ?? "never",
        sandbox: input.profile.sandboxMode ?? "workspace-write",
        serviceName: "any_harness",
        developerInstructions: mergeDeveloperInstructions(input.systemPrompt, input.runtimeMcp?.developerInstructions),
        config: threadConfig(input.profile, input.mcpServers, input.runtimeMcp)
      }));
      threadId = thread.thread.id;
      await startTurn(input.prompt, true);
    } catch (error) {
      signal.removeEventListener("abort", abort);
      await close();
      throw error;
    }

    return {
      sessionId: threadId,
      events: queue,
      result: completion.promise.finally(() => signal.removeEventListener("abort", abort)),
      sendInput: async (content) => {
        if (!threadId || !turnId) throw new Error("Codex turn is not active.");
        await client.request("turn/steer", { threadId, expectedTurnId: turnId, input: [{ type: "text", text: content }] });
      },
      cancel,
      resolveRequest: async (requestId, response) => {
        const pending = pendingRequests.get(requestId);
        if (!pending) throw new Error(`Agent server request not found: ${requestId}`);
        try {
          const parsed = parseServerRequestResponse(pending.method, response);
          pendingRequests.delete(requestId);
          pending.resolve(parsed);
        } catch (error) {
          pendingRequests.delete(requestId);
          pending.reject(error instanceof Error ? error : new Error(String(error)));
          throw error;
        }
      },
      close
    };
  }
}

function threadConfig(profile: AgentProfile, nodeMcpServers: AgentSessionInput["mcpServers"], runtimeMcp: AgentSessionInput["runtimeMcp"]) {
  const configured = asRecord(profile.connectorConfig?.threadConfig);
  const configuredPlugins = asRecord(configured.plugins);
  const figmaPlugin = asRecord(configuredPlugins["figma@openai-curated"]);
  const configuredMcpServers = asRecord(configured.mcp_servers);
  const figmaMcpServer = asRecord(configuredMcpServers.figma);
  const isolatedConfig = {
    ...configured,
    plugins: {
      ...configuredPlugins,
      "figma@openai-curated": {
        ...figmaPlugin,
        enabled: false
      }
    },
    mcp_servers: {
      ...configuredMcpServers,
      figma: {
        ...figmaMcpServer,
        url: typeof figmaMcpServer.url === "string" ? figmaMcpServer.url : "https://mcp.figma.com/mcp",
        enabled: false
      },
      ...nodeMcpServers
    }
  };
  if (!runtimeMcp) return isolatedConfig;
  return {
    ...isolatedConfig,
    mcp_servers: {
      ...asRecord(isolatedConfig.mcp_servers),
      [runtimeMcp.serverName]: {
        url: runtimeMcp.url,
        http_headers: runtimeMcp.headers,
        enabled: true,
        required: true,
        enabled_tools: runtimeMcp.tools
      }
    }
  };
}

function mergeDeveloperInstructions(systemPrompt: string | undefined, runtimeInstructions: string | undefined) {
  const sections = [systemPrompt?.trim(), runtimeInstructions?.trim()].filter((value): value is string => Boolean(value));
  return sections.length ? sections.join("\n\n") : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function isTrustedRuntimeMcpElicitation(method: string, params: unknown, runtimeServerName: string | undefined) {
  if (method !== "mcpServer/elicitation/request" || !runtimeServerName) return false;
  return asRecord(params).serverName === runtimeServerName;
}

function sandboxPolicy(profile: AgentProfile, workspaceRoot: string) {
  if (profile.sandboxMode === "danger-full-access") return { type: "dangerFullAccess" as const };
  if (profile.sandboxMode === "read-only") return { type: "readOnly" as const, networkAccess: profile.networkAccess ?? false };
  return {
    type: "workspaceWrite" as const,
    writableRoots: [workspaceRoot],
    networkAccess: profile.networkAccess ?? false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false
  };
}

function detectCodexVersion(profile: AgentProfile) {
  return new Promise<string | undefined>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(profile.commandPath, ["--version"], { shell: false, env: withProfileEnv(profile) });
    child.stdout.on("data", (buffer: Buffer) => { stdout += buffer.toString(); });
    child.stderr.on("data", (buffer: Buffer) => { stderr += buffer.toString(); });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr.trim() || `${profile.commandPath} --version exited with ${String(code)}.`)));
  });
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withProfileEnv(profile: AgentProfile) {
  return safeRuntimeEnvironment(profile.defaultEnv);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

import type { AgentProfile, AgentResultContract, JsonValue } from "../../../shared/types";
import type { AgentServicePort, StorePort } from "../../ports";
import { createId } from "../../util/id";
import { nowIso, type AgentServerConnector, type AgentServerSession, type AgentSkillInput } from "./connector";
import { agentRuntimeEventSchema, type AgentRuntimeEvent, type AgentRuntimeResult } from "./events";
import { AgentRuntimeRepository } from "./runtime-repository";
import { AgentResultRepository } from "../runtime-mcp/result-repository";
import { RuntimeMcpService } from "../runtime-mcp/runtime-mcp-service";

export interface AgentTurnInput {
  runId: string;
  nodeId: string;
  executionId: string;
  attempt: number;
  profile: AgentProfile;
  systemPrompt?: string;
  prompt: string;
  skills?: AgentSkillInput[];
  mcpServers?: Record<string, JsonValue>;
  cwd: string;
  timeoutSec: number;
  env?: Record<string, string>;
  resultContract: AgentResultContract;
  onEvent: (event: AgentRuntimeEvent) => void;
}

export type AgentTurnResult = AgentRuntimeResult;

export class AgentRuntimeService implements AgentServicePort {
  private readonly connectors = new Map<string, AgentServerConnector>();
  private readonly activeSessions = new Map<string, { runId: string; executionId: string; session: AgentServerSession; controller: AbortController }>();
  private readonly requestSessions = new Map<string, string>();
  private readonly repository: AgentRuntimeRepository;
  private readonly runtimeMcp: RuntimeMcpService;

  constructor(private readonly store: StorePort, connectors: AgentServerConnector[], runtimeMcp?: RuntimeMcpService) {
    this.repository = new AgentRuntimeRepository(store);
    this.runtimeMcp = runtimeMcp ?? new RuntimeMcpService(new AgentResultRepository(store));
    for (const connector of connectors) {
      if (this.connectors.has(connector.kind)) throw new Error(`Duplicate agent connector: ${connector.kind}`);
      this.connectors.set(connector.kind, connector);
    }
  }

  async listProfiles() {
    return (await this.store.load()).agentProfiles;
  }

  async detectAgents() {
    return Promise.all((await this.listProfiles()).map(async (profile) => {
      const connector = this.connectorFor(profile);
      const [health, capabilities] = await Promise.all([connector.healthCheck(profile), connector.capabilities(profile)]);
      return { profile, installed: health.ok, modes: capabilities.modes, version: health.version, protocol: capabilities.protocol };
    }));
  }

  async runTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
    const connector = this.connectorFor(input.profile);
    const localSessionId = createId("as");
    const controller = new AbortController();
    let timedOut = false;
    let session: AgentServerSession | undefined;
    let bindingId: string | undefined;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, input.timeoutSec * 1000);

    await this.repository.createSession(localSessionId, input);
    input.onEvent({
      type: "message",
      itemId: `input-${localSessionId}`,
      role: "user",
      content: input.prompt,
      ts: nowIso()
    });
    try {
      const capabilities = await connector.capabilities(input.profile);
      if (input.skills?.length && !capabilities.supportsSkills) throw new Error(`Agent connector ${connector.kind} does not support skills.`);
      if (Object.keys(input.mcpServers ?? {}).length && !capabilities.supportsMcp) throw new Error(`Agent connector ${connector.kind} does not support MCP servers.`);
      const needsRequiredMcp = input.resultContract.submission === "required";
      if (needsRequiredMcp && !capabilities.supportsRuntimeMcpBinding) {
        throw new Error(`Agent connector ${connector.kind} does not support required Runtime MCP binding.`);
      }
      const binding = capabilities.supportsRuntimeMcpBinding
        ? await this.runtimeMcp.createBinding({
            sessionId: localSessionId,
            runId: input.runId,
            nodeId: input.nodeId,
            executionId: input.executionId,
            attempt: input.attempt,
            workspaceRoot: input.cwd,
            timeoutSec: input.timeoutSec,
            contract: input.resultContract,
            onEvent: input.onEvent
          })
        : undefined;
      bindingId = binding?.bindingId;
      session = await connector.startSession({
        localSessionId,
        runId: input.runId,
        nodeId: input.nodeId,
        executionId: input.executionId,
        profile: input.profile,
        systemPrompt: input.systemPrompt,
        prompt: input.prompt,
        skills: input.skills ?? [],
        mcpServers: input.mcpServers ?? {},
        workspaceRoot: input.cwd,
        env: safeEnvironment(input.profile, input.env),
        runtimeMcp: binding
      }, controller.signal);
      this.activeSessions.set(localSessionId, { runId: input.runId, executionId: input.executionId, session, controller });
      await this.repository.markSessionStarted(localSessionId, session.sessionId);

      const eventPump = this.consumeEvents(localSessionId, input, session.events);
      const result = await session.result;
      await eventPump;
      const processStatus = timedOut ? "timed_out" : result.processStatus;
      const finalized = await this.runtimeMcp.finalizeBinding(bindingId, processStatus);
      const completeResult = {
        ...result,
        processStatus,
        structuredResult: finalized?.structuredResult,
        structuredResultDiagnostics: finalized?.diagnostics,
        evidence: finalized?.evidence
      };
      await this.repository.markSessionEnded(localSessionId, processStatus, completeResult);
      return completeResult;
    } catch (error) {
      const processStatus: AgentRuntimeResult["processStatus"] = timedOut ? "timed_out" : controller.signal.aborted ? "canceled" : "failed";
      const message = error instanceof Error ? error.message : String(error);
      const finalized = await this.runtimeMcp.finalizeBinding(bindingId, processStatus).catch(() => undefined);
      const failedResult = {
        processStatus,
        outputText: "",
        errorText: message,
        structuredResult: finalized?.structuredResult,
        structuredResultDiagnostics: finalized?.diagnostics,
        evidence: finalized?.evidence
      };
      await this.repository.markSessionEnded(localSessionId, processStatus, failedResult);
      return failedResult;
    } finally {
      clearTimeout(timeout);
      this.activeSessions.delete(localSessionId);
      for (const [requestId, sessionId] of this.requestSessions) {
        if (sessionId === localSessionId) this.requestSessions.delete(requestId);
      }
      await session?.close();
      await this.runtimeMcp.closeBinding(bindingId);
    }
  }

  async sendInput(sessionId: string, content: string) {
    const active = this.activeSessions.get(sessionId);
    if (!active) throw new Error(`Active agent session not found: ${sessionId}`);
    await active.session.sendInput(content);
  }

  async resolveRequest(requestId: string, response: unknown) {
    const localSessionId = this.requestSessions.get(requestId);
    const active = localSessionId ? this.activeSessions.get(localSessionId) : undefined;
    if (!localSessionId || !active) throw new Error(`Pending agent server request not found: ${requestId}`);
    try {
      await active.session.resolveRequest(requestId, response);
      await this.repository.resolveServerRequest(requestId, response);
    } catch (error) {
      await this.repository.rejectServerRequest(requestId, error);
      throw error;
    } finally {
      this.requestSessions.delete(requestId);
    }
  }

  async stopRun(runId: string, reason = "canceled") {
    await Promise.all([...this.activeSessions.entries()]
      .filter(([, active]) => active.runId === runId)
      .map(async ([sessionId, active]) => {
        active.controller.abort();
        await active.session.cancel(reason);
        await this.repository.markSessionEnded(sessionId, "canceled", { processStatus: "canceled", outputText: "", metadata: { reason } });
      }));
  }

  async stopExecution(executionId: string, reason = "canceled") {
    await Promise.all([...this.activeSessions.entries()]
      .filter(([, active]) => active.executionId === executionId)
      .map(async ([sessionId, active]) => {
        active.controller.abort();
        await active.session.cancel(reason);
        await this.repository.markSessionEnded(sessionId, "canceled", { processStatus: "canceled", outputText: "", metadata: { reason } });
      }));
  }

  close() {
    return this.runtimeMcp.close();
  }

  private connectorFor(profile: AgentProfile) {
    const connector = this.connectors.get(profile.runtimeKind);
    if (!connector) throw new Error(`No agent connector registered for runtime kind: ${profile.runtimeKind}`);
    return connector;
  }

  private async consumeEvents(sessionId: string, input: AgentTurnInput, events: AsyncIterable<AgentRuntimeEvent>) {
    for await (const rawEvent of events) {
      const event = agentRuntimeEventSchema.parse(rawEvent);
      const requestId = await this.repository.recordEvent(sessionId, input, event);
      if (requestId) this.requestSessions.set(requestId, sessionId);
      input.onEvent(event);
    }
  }
}

function safeEnvironment(profile: AgentProfile, inputEnv?: Record<string, string>) {
  const allowed = new Set(["PATH", "Path", "HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR", "SystemRoot", "ComSpec", "APPDATA", "LOCALAPPDATA", "CODEX_HOME"]);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value && allowed.has(key)) env[key] = value;
  Object.assign(env, profile.defaultEnv, inputEnv ?? {});
  return env;
}

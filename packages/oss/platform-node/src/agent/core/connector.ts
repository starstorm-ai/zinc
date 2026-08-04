import type { JsonValue } from "@any-harness/core";
import type { AgentProfile } from "@any-harness/sdk/api";
import type { AgentRuntimeEvent, AgentRuntimeResult } from "./events";
import type { RuntimeMcpBindingDescriptor } from "../runtime-mcp/runtime-mcp-service";

export interface AgentSessionInput {
  localSessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  profile: AgentProfile;
  systemPrompt?: string;
  prompt: string;
  threadId?: string;
  skills: AgentSkillInput[];
  mcpServers: Record<string, JsonValue>;
  workspaceRoot: string;
  env: Record<string, string>;
  runtimeMcp?: RuntimeMcpBindingDescriptor;
}

export interface AgentSkillInput {
  name: string;
  path: string;
}

export interface AgentServerHealth {
  ok: boolean;
  version?: string;
  detail?: string;
}

export interface AgentRuntimeCapabilities {
  modes: Array<"oneshot" | "interactive">;
  supportsCancel: boolean;
  supportsSkills: boolean;
  supportsMcp: boolean;
  supportsServerRequests: boolean;
  supportsRuntimeMcpBinding: boolean;
  protocol: string;
}

export interface AgentServerSession {
  sessionId: string;
  events: AsyncIterable<AgentRuntimeEvent>;
  result: Promise<AgentRuntimeResult>;
  sendInput(content: string): Promise<void>;
  cancel(reason?: string): Promise<void>;
  resolveRequest(requestId: string, response: unknown): Promise<void>;
  close(): Promise<void>;
}

export interface AgentServerConnector {
  readonly kind: string;
  readonly label: string;
  healthCheck(profile: AgentProfile): Promise<AgentServerHealth>;
  capabilities(profile: AgentProfile): Promise<AgentRuntimeCapabilities>;
  startSession(input: AgentSessionInput, signal: AbortSignal): Promise<AgentServerSession>;
}

export function nowIso() {
  return new Date().toISOString();
}

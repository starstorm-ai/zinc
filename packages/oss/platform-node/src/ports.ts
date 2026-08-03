import type { AgentProfile } from "@any-harness/sdk/api";
import type { AgentTurnInput, AgentTurnResult } from "./agent/core/runtime-service";
import type { ShellRunInput, ShellRunResult } from "./shell/core/types";

export interface AgentServicePort {
  listProfiles(): Promise<AgentProfile[]>;
  detectAgents(): Promise<Array<{ profile: AgentProfile; installed: boolean; modes: string[] }> >;
  runTurn(input: AgentTurnInput): Promise<AgentTurnResult>;
  sendInput(sessionId: string, content: string): Promise<void>;
  resolveRequest(requestId: string, response: unknown): Promise<void>;
  stopRun(runId: string, reason?: string): Promise<void>;
  stopExecution(executionId: string, reason?: string): Promise<void>;
}

export interface ShellRunnerPort {
  run(input: ShellRunInput): Promise<ShellRunResult>;
  stopExecution(executionId: string, reason?: string): Promise<void>;
  stopRun(runId: string, reason?: string): Promise<void>;
}

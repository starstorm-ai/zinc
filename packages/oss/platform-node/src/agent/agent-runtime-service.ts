import type { AgentStateStore } from "./types";
import type { AgentServerConnector } from "./core/connector";
import { AgentRuntimeService as CoreAgentRuntimeService } from "./core/runtime-service";
import { CodexAppServerConnector } from "./connectors/codex/connector";
import { FakeAgentServerConnector } from "./connectors/fake/connector";
import type { RuntimeMcpService } from "./runtime-mcp/runtime-mcp-service";

export class AgentRuntimeService extends CoreAgentRuntimeService {
  constructor(store: AgentStateStore, connectors: AgentServerConnector[] = [new CodexAppServerConnector(), new FakeAgentServerConnector()], runtimeMcp?: RuntimeMcpService) {
    super(store, connectors, runtimeMcp);
  }
}

export type { AgentTurnInput, AgentTurnResult } from "./core/runtime-service";

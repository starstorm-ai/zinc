import type { StorePort } from "../ports";
import type { AgentServerConnector } from "./core/connector";
import { AgentRuntimeService as CoreAgentRuntimeService } from "./core/runtime-service";
import { CodexAppServerConnector } from "./connectors/codex/connector";
import { FakeAgentServerConnector } from "./connectors/fake/connector";

export class AgentRuntimeService extends CoreAgentRuntimeService {
  constructor(store: StorePort, connectors: AgentServerConnector[] = [new CodexAppServerConnector(), new FakeAgentServerConnector()]) {
    super(store, connectors);
  }
}

export type { AgentTurnInput, AgentTurnResult } from "./core/runtime-service";

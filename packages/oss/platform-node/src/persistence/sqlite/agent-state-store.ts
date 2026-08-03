import type { AgentState, AgentStateStore } from "../../agent/types";
import { createEmptyAgentState } from "../../agent/types";
import type { SqliteDatabase } from "./database";
import { decodeJson, encodeJson } from "./json";

const STATE_ID = "default";

export class SqliteAgentStateStore implements AgentStateStore {
  constructor(private readonly database: SqliteDatabase, private readonly initialState: AgentState = createEmptyAgentState()) {}

  load(): Promise<AgentState> {
    return this.database.read((session) => {
      const row = session.get<{ json: string }>("SELECT json FROM platform_agent_state WHERE id = ?", [STATE_ID]);
      return structuredClone(row ? decodeJson<AgentState>(row.json) : this.initialState);
    });
  }

  mutate<T>(fn: (state: AgentState) => T | Promise<T>): Promise<T> {
    return this.database.transaction(async (session) => {
      const row = session.get<{ json: string }>("SELECT json FROM platform_agent_state WHERE id = ?", [STATE_ID]);
      const state = structuredClone(row ? decodeJson<AgentState>(row.json) : this.initialState);
      const result = await fn(state);
      session.run(
        `INSERT INTO platform_agent_state(id, json) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
        [STATE_ID, encodeJson(state)],
      );
      return result;
    });
  }
}

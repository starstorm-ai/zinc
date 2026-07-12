import { app } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import type { AgentProfile, RunEvent, RunNodeRecord, RunRecord, WorkflowRecord, WorkflowVersionRecord } from "../../shared/types";

export interface HarnessStoreShape {
  workflows: WorkflowRecord[];
  versions: WorkflowVersionRecord[];
  runs: RunRecord[];
  runNodes: RunNodeRecord[];
  events: RunEvent[];
  agentProfiles: AgentProfile[];
}

const initialStore: HarnessStoreShape = {
  workflows: [],
  versions: [],
  runs: [],
  runNodes: [],
  events: [],
  agentProfiles: [
    {
      id: "fake-default",
      type: "fake",
      name: "Fake Local Agent",
      commandPath: "fake-agent",
      defaultArgs: [],
      defaultEnv: {},
      supportedModes: ["oneshot"]
    },
    {
      id: "codex-default",
      type: "codex",
      name: "OpenAI Codex",
      commandPath: "codex",
      defaultArgs: [],
      defaultEnv: {},
      supportedModes: ["oneshot", "interactive"]
    },
    {
      id: "claude-default",
      type: "claude",
      name: "Claude Code",
      commandPath: "claude",
      defaultArgs: ["-p"],
      defaultEnv: {},
      supportedModes: ["oneshot", "interactive"]
    },
    {
      id: "opencode-default",
      type: "opencode",
      name: "OpenCode",
      commandPath: "opencode",
      defaultArgs: [],
      defaultEnv: {},
      supportedModes: ["oneshot", "interactive"]
    }
  ]
};

export class JsonStore {
  private data: HarnessStoreShape | undefined;
  private filePath: string | undefined;

  constructor() {}

  async load(): Promise<HarnessStoreShape> {
    if (this.data) return this.data;
    try {
      const raw = await fs.readFile(this.getFilePath(), "utf8");
      this.data = { ...initialStore, ...JSON.parse(raw) };
    } catch {
      this.data = structuredClone(initialStore);
      await this.save();
    }
    const data = this.data;
    if (!data) throw new Error("Store failed to initialize.");
    return data;
  }

  async mutate<T>(fn: (data: HarnessStoreShape) => T | Promise<T>) {
    const data = await this.load();
    const result = await fn(data);
    await this.save();
    return result;
  }

  async save() {
    if (!this.data) return;
    const filePath = this.getFilePath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(this.data, null, 2), "utf8");
  }

  private getFilePath() {
    this.filePath ??= path.join(app.getPath("userData"), "any-harness-prototype.json");
    return this.filePath;
  }
}

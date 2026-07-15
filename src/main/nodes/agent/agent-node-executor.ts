import type { AgentServicePort, HarnessRuntimePort } from "../../ports";
import type { AgentRuntimeEvent } from "../../agents/schemas";
import type { NodeExecutionContext, NodeExecutor } from "../core/node-executor";
import { renderNodeTemplate } from "../core/template-renderer";

interface AgentPromptConfig {
  template?: string;
  system?: string;
  appendHarnessInstructions?: boolean;
}

interface AgentHarnessConfig {
  enabled?: boolean;
  requireReport?: boolean | "strict";
}

export class AgentNodeExecutor implements NodeExecutor {
  readonly nodeTypes = ["agent"] as const;

  constructor(
    private readonly agents: AgentServicePort,
    private readonly harness: HarnessRuntimePort
  ) {}

  async execute(context: NodeExecutionContext) {
    const { node, snapshot } = context;
    const profileId = String(node.config.agentProfileId ?? "");
    const profile = (await this.agents.listProfiles()).find((item) => item.id === profileId);
    if (!profile) throw new Error(`Agent profile not found: ${profileId}`);

    const executionMode = String(node.config.executionMode ?? "oneshot") as "oneshot" | "interactive";
    if (!profile.supportedModes.includes(executionMode)) {
      throw new Error(`Agent profile ${profile.id} does not support ${executionMode} mode`);
    }

    const promptConfig = (node.config.prompt as AgentPromptConfig | undefined) ?? {};
    if (!promptConfig.template?.trim()) throw new Error("Agent node prompt.template is required");
    const harnessConfig = (node.config.harness as AgentHarnessConfig | undefined) ?? {};
    const harnessEnabled = harnessConfig.enabled !== false;
    const harnessSession = harnessEnabled
      ? await this.harness.prepareNodeSession({ runId: context.runId, nodeId: node.id, workspaceRoot: snapshot.run.workspaceRoot })
      : undefined;
    const prompt = buildPrompt(promptConfig, snapshot, harnessSession?.instructions);
    const env = { ...readEnv(node.config.env), ...(harnessSession?.env ?? {}) };

    let eventWrites = Promise.resolve();
    const result = await this.agents.runTurn({
      runId: context.runId,
      nodeId: node.id,
      profile,
      prompt,
      cwd: snapshot.run.workspaceRoot,
      timeoutSec: readTimeoutSec(node, snapshot.workflow.settings.defaultTimeoutSec),
      env,
      onEvent: (event) => {
        eventWrites = eventWrites.then(() => context.emit(agentRuntimeEventName(event), event));
      }
    });
    await eventWrites;

    const harnessEvents = harnessSession
      ? await this.harness.readNodeEvents({
          runId: context.runId,
          nodeId: node.id,
          reportDir: harnessSession.reportDir,
          token: harnessSession.token
        })
      : [];
    for (const event of harnessEvents) {
      if (event.type !== "done") await context.emit(harnessEventName(event.type), event);
    }

    const done = [...harnessEvents].reverse().find((event) => event.type === "done") as
      | { outcome: "success" | "partial" | "blocked" | "failed"; summary: string }
      | undefined;
    if (harnessConfig.requireReport === "strict" && !done) throw new Error("Agent node requires a harness done report");

    await context.emit("agent.reported", {
      processStatus: result.processStatus,
      agentReportedOutcome: done?.outcome ?? "unknown",
      summary: done?.summary
    });
    if (result.processStatus !== "completed") throw new Error(result.errorText || `Agent exited with ${result.processStatus}`);

    return {
      status: "completed" as const,
      output: { ...result, agentReportedOutcome: done?.outcome ?? "unknown" }
    };
  }

  cancelRun(runId: string, reason?: string) {
    return this.agents.stopRun(runId, reason);
  }
}

function buildPrompt(config: AgentPromptConfig, snapshot: NodeExecutionContext["snapshot"], harnessInstructions?: string) {
  const sections: string[] = [];
  if (config.system?.trim()) sections.push(config.system.trim());
  sections.push(renderNodeTemplate(config.template ?? "", snapshot).trim());
  if (config.appendHarnessInstructions !== false && harnessInstructions) sections.push(harnessInstructions.trim());
  return sections.filter(Boolean).join("\n\n");
}

function readTimeoutSec(node: NodeExecutionContext["node"], defaultTimeoutSec: number) {
  const budget = node.config.budget as { timeoutSec?: number } | undefined;
  return Number(node.timeoutSec ?? budget?.timeoutSec ?? defaultTimeoutSec);
}

function readEnv(value: unknown) {
  const result: Record<string, string> = {};
  const entries = Array.isArray(value) ? value as Array<{ name?: string; value?: string; inherit?: boolean }> : [];
  for (const entry of entries) {
    if (!entry.name) continue;
    if (entry.inherit && process.env[entry.name]) result[entry.name] = String(process.env[entry.name]);
    else if (entry.value !== undefined) result[entry.name] = entry.value;
  }
  return result;
}

function agentRuntimeEventName(event: AgentRuntimeEvent) {
  if (event.type === "protocol") return `agent.protocol.${event.method.replaceAll("/", ".")}`;
  return `agent.${event.type.replaceAll("_", ".")}`;
}

function harnessEventName(type: string) {
  if (type === "metric") return "agent.metric.created";
  if (type === "issue") return "agent.issue.created";
  if (type === "artifact") return "artifact.created";
  return "agent.report.created";
}

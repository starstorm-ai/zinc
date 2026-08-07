import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import { BUILTIN_NODE_KINDS, createDefaultNodeDefinitions } from "@any-harness/node-schema";
import type { AgentProfile } from "@any-harness/sdk/api";
import type { AgentServicePort } from "../../ports";
import { AgentNodeExecutor } from "./agent-node-executor";

const fakeProfile: AgentProfile = {
  id: "fake-default", type: "fake", runtimeKind: "fake", name: "Fake Agent", commandPath: "fake",
  appServerArgs: [], defaultEnv: {}, supportedModes: ["oneshot"],
};

describe("AgentNodeExecutor", () => {
  it("always routes a partial report to failure", async () => {
    const runTurn = vi.fn(async () => {
      return {
        processStatus: "completed" as const,
        outputText: "Partially complete",
        structuredResult: {
          submissionId: "submission-1",
          revision: 1,
          status: "partial" as const,
          summary: "More work is required",
          result: { completed: false },
          submittedAt: new Date(0).toISOString()
        }
      };
    });
    const agents: AgentServicePort = {
      async listProfiles() { return [fakeProfile]; },
      async detectAgents() { return []; },
      runTurn,
      async sendInput() {},
      async resolveRequest() {},
      async stopRun() {},
      async stopExecution() {}
    };
    const definitions = createDefaultNodeDefinitions();
    const node = definitions.normalize({
      id: "agent",
      kind: BUILTIN_NODE_KINDS.agent,
      kindVersion: 1,
      name: "Agent",
      config: {
        agentProfileId: fakeProfile.id,
        result: { mode: "structuredRequired" }
      }
    });
    node.io.outputSchema = {
      type: "object",
      properties: { completed: { type: "boolean" } },
      required: ["completed"],
      additionalProperties: false
    };
    const snapshot = {
      run: {
        workspaceRoot: "/workspace",
        startNodeId: "other-agent",
        agentThreadId: "thread-for-other-agent",
        agentThreadIds: { agent: "thread-existing" }
      },
      workflow: { settings: { defaultTimeoutMs: 60_000 } }
    } as unknown as ExecutionSnapshot;

    const outcome = await new AgentNodeExecutor(agents).execute({
      runId: "run-1",
      attemptId: "attempt-1",
      attempt: 1,
      scopeId: "scope-1",
      node,
      input: { prompt: "Do the work", cwd: "/workspace/project" },
      snapshot,
      emit: vi.fn(async () => undefined)
    });

    expect(outcome).toMatchObject({
      status: "failed",
      output: { completed: false },
      outlets: ["failure"],
      retryable: true,
      agentReport: { status: "partial", summary: "More work is required", structured: true }
    });
    expect(runTurn).toHaveBeenCalledWith(expect.objectContaining({
      cwd: "/workspace/project",
      threadId: "thread-existing",
      resultContract: expect.objectContaining({ resultSchema: node.io.outputSchema })
    }));
  });

  it("resolves skill folders and forwards system prompt, skills and MCP servers", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "any-harness-agent-skill-"));
    const skillDirectory = path.join(root, "review-skill");
    await mkdir(skillDirectory);
    await writeFile(path.join(skillDirectory, "SKILL.md"), "---\nname: review-guidelines\ndescription: Review changes\n---\n\nReview carefully.\n");
    const runTurn = vi.fn(async () => ({ processStatus: "completed" as const, outputText: "done" }));
    const agents = fakeAgents(runTurn);
    const node = createDefaultNodeDefinitions().normalize({
      id: "agent", kind: BUILTIN_NODE_KINDS.agent, kindVersion: 1, name: "Agent",
      config: { agentProfileId: fakeProfile.id, result: { mode: "textOnly" } }
    });

    try {
      const outcome = await new AgentNodeExecutor(agents).execute({
        runId: "run-1", attemptId: "attempt-1", attempt: 1, scopeId: "scope-1", node,
        input: {
          systemPrompt: "Act as a reviewer.", prompt: "Review this change", cwd: root,
          skills: ["review-skill"], mcp: { docs: { url: "https://docs.example.com/mcp", enabled: true } }
        },
        snapshot: { run: { workspaceRoot: root }, workflow: { settings: { defaultTimeoutMs: 60_000 } } } as unknown as ExecutionSnapshot,
        emit: vi.fn(async () => undefined)
      });

      expect(outcome).toMatchObject({ status: "succeeded", output: "done" });
      expect(runTurn).toHaveBeenCalledWith(expect.objectContaining({
        systemPrompt: "Act as a reviewer.",
        skills: [{ name: "review-guidelines", path: path.join(skillDirectory, "SKILL.md") }],
        mcpServers: { docs: { url: "https://docs.example.com/mcp", enabled: true } }
      }));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("starts an agent with a system prompt and no user prompt", async () => {
    const runTurn = vi.fn(async () => ({ processStatus: "completed" as const, outputText: "done" }));
    const node = createDefaultNodeDefinitions().normalize({
      id: "agent", kind: BUILTIN_NODE_KINDS.agent, kindVersion: 1, name: "Agent",
      config: { agentProfileId: fakeProfile.id, result: { mode: "textOnly" } }
    });

    const outcome = await new AgentNodeExecutor(fakeAgents(runTurn)).execute({
      runId: "run-1", attemptId: "attempt-1", attempt: 1, scopeId: "scope-1", node,
      input: { systemPrompt: "Perform the configured review.", cwd: "/workspace/project" },
      snapshot: { run: { workspaceRoot: "/workspace" }, workflow: { settings: { defaultTimeoutMs: 60_000 } } } as unknown as ExecutionSnapshot,
      emit: vi.fn(async () => undefined)
    });

    expect(outcome).toMatchObject({ status: "succeeded", output: "done" });
    expect(runTurn).toHaveBeenCalledWith(expect.objectContaining({
      systemPrompt: "Perform the configured review.",
      prompt: ""
    }));
  });

  it.each([
    ["project", "workspace-write", false],
    ["full", "danger-full-access", true]
  ] as const)("maps %s node access to the runtime profile", async (access, sandboxMode, networkAccess) => {
    const runTurn = vi.fn(async () => ({ processStatus: "completed" as const, outputText: "done" }));
    const node = createDefaultNodeDefinitions().normalize({
      id: "agent", kind: BUILTIN_NODE_KINDS.agent, kindVersion: 1, name: "Agent",
      config: { agentProfileId: fakeProfile.id, result: { mode: "textOnly" }, permissions: { access } }
    });

    await new AgentNodeExecutor(fakeAgents(runTurn)).execute({
      runId: "run-1", attemptId: "attempt-1", attempt: 1, scopeId: "scope-1", node,
      input: { prompt: "Do the work", cwd: "/workspace/project" },
      snapshot: { run: { workspaceRoot: "/workspace" }, workflow: { settings: { defaultTimeoutMs: 60_000 } } } as unknown as ExecutionSnapshot,
      emit: vi.fn(async () => undefined)
    });

    expect(runTurn).toHaveBeenCalledWith(expect.objectContaining({
      profile: expect.objectContaining({ sandboxMode, networkAccess })
    }));
  });

  it("rejects missing skills and the reserved Runtime MCP server name before starting an agent", async () => {
    const runTurn = vi.fn(async () => ({ processStatus: "completed" as const, outputText: "done" }));
    const agents = fakeAgents(runTurn);
    const node = createDefaultNodeDefinitions().normalize({
      id: "agent", kind: BUILTIN_NODE_KINDS.agent, kindVersion: 1, name: "Agent",
      config: { agentProfileId: fakeProfile.id, result: { mode: "textOnly" } }
    });
    const snapshot = { run: { workspaceRoot: "/workspace" }, workflow: { settings: { defaultTimeoutMs: 60_000 } } } as unknown as ExecutionSnapshot;
    const base = { runId: "run-1", attemptId: "attempt-1", attempt: 1, scopeId: "scope-1", node, snapshot, emit: vi.fn(async () => undefined) };

    await expect(new AgentNodeExecutor(agents).execute({ ...base, input: { prompt: "work", cwd: "/workspace", skills: ["missing"] } }))
      .resolves.toMatchObject({ status: "failed", error: { code: "AGENT_SKILL_NOT_FOUND" } });
    await expect(new AgentNodeExecutor(agents).execute({ ...base, input: { prompt: "work", cwd: "/workspace", mcp: { "any-harness-runtime": {} } } }))
      .resolves.toMatchObject({ status: "failed", error: { code: "AGENT_MCP_SERVER_RESERVED" } });
    await expect(new AgentNodeExecutor(agents).execute({ ...base, input: { prompt: "work", cwd: "/workspace", mcp: { invalid: "not-an-object" } } }))
      .resolves.toMatchObject({ status: "failed", error: { code: "AGENT_MCP_INVALID" } });
    expect(runTurn).not.toHaveBeenCalled();
  });
});

function fakeAgents(runTurn: AgentServicePort["runTurn"]): AgentServicePort {
  return {
    async listProfiles() { return [fakeProfile]; },
    async detectAgents() { return []; },
    runTurn,
    async sendInput() {},
    async resolveRequest() {},
    async stopRun() {},
    async stopExecution() {}
  };
}

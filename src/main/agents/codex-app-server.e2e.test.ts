import { describe, expect, it } from "vitest";
import type { AgentProfile } from "../../shared/types";
import { AgentNodeExecutor } from "../nodes/agent/agent-node-executor";
import { NodeExecutorRegistry } from "../nodes/core/node-executor-registry";
import { ShellNodeExecutor } from "../nodes/shell/shell-node-executor";
import { RunService } from "../runs/run-service";
import { ShellRunnerService } from "../shell/shell-runner-service";
import { createMemoryStore, fakeGit, startNode, waitFor, workflowGraph } from "../testing/runtime-fixtures";
import { WorkflowService } from "../workflows/workflow-service";
import { AgentRuntimeService } from "./agent-runtime-service";
import { CodexAppServerConnector } from "./connectors/codex/connector";

const runRealCodex = process.env.RUN_CODEX_E2E === "1";

describe("Codex App Server real E2E", () => {
  it.runIf(runRealCodex)("sends a turn through Codex App Server and advances the success outlet", async () => {
    const store = createMemoryStore([codexProfile]);
    const workflows = new WorkflowService(store);
    const agents = new AgentRuntimeService(store, [new CodexAppServerConnector()]);
    const runs = new RunService(store, workflows, fakeGit, new NodeExecutorRegistry([new AgentNodeExecutor(agents), new ShellNodeExecutor(new ShellRunnerService())]));
    try {
      const graph = workflowGraph({
        nodes: [
          startNode(),
          {
            id: "agent", type: "agent",
            timeoutSec: 90,
            config: { agentProfileId: codexProfile.id, executionMode: "oneshot", result: { mode: "textOnly" } },
            io: { bindings: [
              { target: "/prompt", value: { kind: "literal", value: "Reply with exactly: codex-app-server-ok" } },
              { target: "/cwd", value: { kind: "literal", value: process.cwd() } }
            ] }
          },
          {
            id: "downstream", type: "shell", config: { permissions: { destructiveCommands: "allow" } },
            io: { bindings: [
              { target: "/command", value: { kind: "literal", value: process.execPath } },
              { target: "/args", value: { kind: "literal", value: ["-e", "process.stdout.write('downstream-ok')"] } }
            ] }
          }
        ],
        edges: [
          { from: "start", to: "agent", outlet: "default" },
          { from: "agent", to: "downstream", outlet: "success" }
        ],
        maxConcurrency: 1
      });
      const workflow = await workflows.createDraft({ graph });
      await workflows.publish(workflow.id);
      const run = await runs.createAndStart({ workflowId: workflow.id, payload: {} });
      await waitFor(async () => ["succeeded", "failed", "canceled"].includes((await store.load()).runs.find((item) => item.id === run.id)?.status ?? ""), 110_000);
      const snapshot = await runs.getRunGraph(run.id);
      const diagnostics = {
        runError: snapshot.run.errorJson,
        agent: snapshot.nodes.find((node) => node.workflowNodeId === "agent"),
        events: snapshot.events.filter((event) => event.nodeId === "agent").map((event) => ({ type: event.type, payload: event.payload }))
      };
      expect(snapshot.run.status, JSON.stringify(diagnostics, null, 2)).toBe("succeeded");
      expect(snapshot.nodes.find((node) => node.workflowNodeId === "agent")?.status).toBe("succeeded");
      expect(snapshot.nodes.find((node) => node.workflowNodeId === "downstream")?.outputJson).toMatchObject({ result: { stdout: "downstream-ok" } });
      expect((await store.load()).agentMessages.some((message) => message.role === "agent" && message.content.includes("codex-app-server-ok"))).toBe(true);
      expect(snapshot.tokens.find((token) => token.targetNodeId === "downstream")?.status).toBe("consumed");
      const eventText = JSON.stringify(snapshot.events);
      expect(eventText).not.toMatch(/AuthRequired|worker quit with fatal/);
      expect(snapshot.events.some((event) => event.type === "agent.protocol" && JSON.stringify(event.payload).includes('"name":"figma"'))).toBe(false);
    } finally {
      await agents.close();
    }
  }, 120_000);
});

const codexProfile: AgentProfile = {
  id: "codex-e2e", type: "codex", runtimeKind: "codex-app-server", name: "Codex E2E", commandPath: "codex",
  appServerArgs: [], defaultEnv: {}, supportedModes: ["oneshot"], defaultModel: "gpt-5.4-mini", approvalPolicy: "never", sandboxMode: "read-only", networkAccess: false
};

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecutionEvent } from "@any-harness/execution-engine";
import type { AgentProfile } from "@any-harness/sdk/api";
import { workflowGraph } from "@any-harness/testing";
import { createNodeHarness } from "../composition/create-node-harness";

const runRealCodex = process.env.RUN_CODEX_E2E === "1";

describe("Codex App Server real E2E", () => {
  it.runIf(runRealCodex)("runs Codex and advances the success outlet through the public SDK", async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "any-harness-codex-e2e-"));
    const harness = await createNodeHarness({
      dataDir,
      workspaceRoot: process.cwd(),
      dependenciesRoot: process.cwd(),
      agentProfiles: [codexProfile],
    });
    try {
      const graph = workflowGraph({
        nodes: [
          {
            id: "agent",
            kind: "any-harness:agent",
            timeoutMs: 90_000,
            config: { agentProfileId: codexProfile.id, executionMode: "oneshot", result: { mode: "textOnly" } },
            io: { bindings: [
              { target: "/prompt", value: { kind: "literal", value: "Reply with exactly: codex-app-server-ok" } },
              { target: "/cwd", value: { kind: "literal", value: process.cwd() } },
            ] },
          },
          {
            id: "downstream",
            kind: "any-harness:shell",
            io: { bindings: [
              { target: "/command", value: { kind: "literal", value: process.execPath } },
              { target: "/args", value: { kind: "literal", value: ["-e", "process.stdout.write('downstream-ok')"] } },
            ] },
          },
        ],
        edges: [{ from: "agent", to: "downstream", outlet: "success" }],
        maxConcurrency: 1,
      });
      const workflow = await harness.workflows.create({ graph });
      await harness.workflows.publish({ workflowId: workflow.id, expectedRevision: workflow.revision });
      const terminal = waitForTerminalEvent(harness.subscribe.bind(harness), 110_000);
      const run = await harness.executions.start({ workflowId: workflow.id, startNodeId: "agent", payload: {} });
      const terminalEvent = await terminal;
      const snapshot = await harness.executions.get({ runId: run.id });
      const diagnostics = {
        terminalEvent,
        runError: snapshot.run.error,
        agent: snapshot.nodeSummaries.find((node) => node.workflowNodeId === "agent"),
        events: snapshot.events.filter((event) => event.nodeId === "agent"),
      };
      expect(snapshot.run.status, JSON.stringify(diagnostics, null, 2)).toBe("succeeded");
      expect(snapshot.nodeSummaries.find((node) => node.workflowNodeId === "agent")?.status).toBe("succeeded");
      expect(snapshot.nodeSummaries.find((node) => node.workflowNodeId === "downstream")?.latestOutput).toMatchObject({ stdout: "downstream-ok" });
      expect(JSON.stringify(snapshot.events)).toContain("codex-app-server-ok");
      expect(snapshot.tokens.find((token) => token.targetNodeId === "downstream")?.status).toBe("consumed");
      expect(JSON.stringify(snapshot.events)).not.toMatch(/AuthRequired|worker quit with fatal/);
    } finally {
      await harness.close();
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  }, 120_000);
});

function waitForTerminalEvent(
  subscribe: (listener: (event: { type: string; event?: ExecutionEvent }) => void) => () => void,
  timeoutMs: number,
): Promise<ExecutionEvent> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error("Timed out waiting for a terminal execution event"));
    }, timeoutMs);
    const unsubscribe = subscribe((event) => {
      if (event.type !== "execution.event" || !event.event || !["run.completed", "run.failed", "run.canceled"].includes(event.event.type)) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve(event.event);
    });
  });
}

const codexProfile: AgentProfile = {
  id: "codex-e2e",
  type: "codex",
  runtimeKind: "codex-app-server",
  name: "Codex E2E",
  commandPath: "codex",
  appServerArgs: [],
  defaultEnv: {},
  supportedModes: ["oneshot"],
  defaultModel: "gpt-5.4-mini",
  approvalPolicy: "never",
  sandboxMode: "read-only",
  networkAccess: false,
};

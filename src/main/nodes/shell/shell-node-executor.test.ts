import { describe, expect, it, vi } from "vitest";
import type { RunGraphSnapshot, WorkflowNode } from "../../../shared/types";
import { ShellRunnerService } from "../../shell/shell-runner-service";
import { ShellNodeExecutor } from "./shell-node-executor";

describe("ShellNodeExecutor", () => {
  it("runs an isolated command session and streams terminal events", async () => {
    const executor = new ShellNodeExecutor(new ShellRunnerService());
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const node: WorkflowNode = {
      id: "shell_1",
      type: "shell",
      name: "Print input",
      config: {
        command: {
          mode: "argv",
          command: process.execPath,
          args: ["-e", "process.stdout.write(process.argv[1])", "{{ inputs.task }}"]
        },
        cwdStrategy: "workspaceRoot",
        permissions: { destructiveCommands: "deny" },
        output: { stripAnsi: true, maxOutputBytes: 4096 }
      },
      timeoutSec: 5
    };

    const outcome = await executor.execute({
      runId: "run_1",
      executionId: "nex_1",
      attempt: 1,
      scopeId: "scope_1",
      node,
      snapshot: createSnapshot(node, { task: "shell-ok" }),
      emit: async (type, payload) => { emitted.push({ type, payload }); }
    });

    expect(outcome).toMatchObject({ status: "succeeded", output: { processStatus: "completed", stdout: "shell-ok", exitCode: 0 } });
    expect(emitted.map((event) => event.type)).toEqual([
      "command.prepared",
      "shell.session.started",
      "node.stdout",
      "shell.session.exited"
    ]);
    const sessionIds = emitted
      .filter((event) => event.type.startsWith("shell.session") || event.type === "node.stdout")
      .map((event) => (event.payload as { sessionId: string }).sessionId);
    expect(new Set(sessionIds).size).toBe(1);
  });

  it("returns waiting without starting the runner when a script needs approval", async () => {
    const shell = { run: vi.fn(), stopExecution: vi.fn(async () => undefined), stopRun: vi.fn(async () => undefined) };
    const executor = new ShellNodeExecutor(shell);
    const node: WorkflowNode = {
      id: "script_1",
      type: "shell",
      name: "Script",
      config: {
        shell: { kind: "bash" },
        command: { mode: "script", script: "echo ok" },
        cwdStrategy: "workspaceRoot",
        permissions: { destructiveCommands: "ask" }
      }
    };

    const emit = vi.fn(async () => undefined);
    await expect(executor.execute({ runId: "run_1", executionId: "nex_2", attempt: 1, scopeId: "scope_1", node, snapshot: createSnapshot(node, {}), emit })).resolves.toMatchObject({
      status: "waiting",
      reason: "command_approval"
    });
    expect(shell.run).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith("approval.requested", expect.objectContaining({ kind: "command" }));
  });
});

function createSnapshot(node: WorkflowNode, inputJson: Record<string, unknown>): RunGraphSnapshot {
  return {
    run: {
      id: "run_1",
      workflowId: "wf_1",
      workflowVersionId: "wfv_1",
      status: "running",
      inputJson,
      workspaceRoot: process.cwd(),
      createdAt: new Date().toISOString()
    },
    nodes: [],
    events: [],
    workflow: {
      schemaVersion: "0.2",
      id: "wf_1",
      name: "Test",
      inputs: {},
      nodes: [node],
      edges: [],
      settings: { maxConcurrency: 1, defaultTimeoutSec: 5, workspaceMode: "shared" }
    },
    executions: [], tokens: [], scopes: [], joinArrivals: []
  };
}

import { describe, expect, it, vi } from "vitest";
import type { ShellRunnerPort } from "../../ports";
import type { NodeExecutionContext } from "../core/node-executor";
import type { JsonValue } from "../../../shared/types";
import { ShellNodeExecutor } from "./shell-node-executor";

describe("ShellNodeExecutor", () => {
  it("runs the resolved Shell input and returns the shared action envelope", async () => {
    const run = vi.fn(async () => ({ sessionId: "shell", exitCode: 0, processStatus: "completed" as const, stdout: "ok", stderr: "warning" }));
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);
    const result = await executor.execute(context({ command: "node", args: ["--version"] }));

    expect(run).toHaveBeenCalledWith(expect.objectContaining({ command: "node", args: ["--version"] }));
    expect(result).toMatchObject({
      status: "succeeded",
      selectedOutlets: ["success"],
      output: { status: "pass", result: { stdout: "ok", stderr: "warning" } }
    });
  });

  it("routes a non-zero result through failure without losing stdout and stderr", async () => {
    const run = vi.fn(async () => ({ sessionId: "shell", exitCode: 2, processStatus: "failed" as const, stdout: "partial", stderr: "bad" }));
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);
    const result = await executor.execute(context({ command: "test" }));

    expect(result).toMatchObject({
      status: "failed",
      selectedOutlets: ["failure"],
      output: { status: "failure", result: { stdout: "partial", stderr: "bad" } }
    });
  });
});

function context(input: JsonValue): NodeExecutionContext {
  return {
    runId: "run", executionId: "execution", attempt: 1, scopeId: "scope", input,
    node: {
      id: "shell", type: "shell", name: "Shell", config: { permissions: { destructiveCommands: "allow" }, successPolicy: { exitCodes: [0] } },
      io: { inputSchema: {}, bindings: [], outputSchema: {} }, timeoutSec: 5
    },
    snapshot: { run: { workspaceRoot: process.cwd() }, workflow: { settings: { defaultTimeoutSec: 5 } }, events: [] } as never,
    emit: vi.fn(async () => undefined)
  };
}

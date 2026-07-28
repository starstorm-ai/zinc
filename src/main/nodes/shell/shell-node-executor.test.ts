import { describe, expect, it, vi } from "vitest";
import path from "node:path";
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
      output: { exitCode: 0, processStatus: "completed", stdout: "ok", stderr: "warning" }
    });
  });

  it("routes a non-zero result through failure without losing stdout and stderr", async () => {
    const run = vi.fn(async () => ({ sessionId: "shell", exitCode: 2, processStatus: "failed" as const, stdout: "partial", stderr: "bad" }));
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);
    const result = await executor.execute(context({ command: "test" }));

    expect(result).toMatchObject({
      status: "failed",
      selectedOutlets: ["failure"],
      output: { exitCode: 2, processStatus: "failed", stdout: "partial", stderr: "bad" }
    });
  });

  it("forwards the selected shell to the runner", async () => {
    const run = vi.fn(async () => ({ sessionId: "shell", exitCode: 0, processStatus: "completed" as const, stdout: "ok", stderr: "" }));
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);
    const shellContext = context({ command: "node", args: ["--version"] });
    shellContext.node.config.shell = { kind: "git-bash" };

    await executor.execute(shellContext);

    expect(run).toHaveBeenCalledWith(expect.objectContaining({ shell: "git-bash" }));
  });

  it("runs interactive command lines through the platform shell", async () => {
    const run = vi.fn(async () => ({ sessionId: "shell", exitCode: 0, processStatus: "completed" as const, stdout: "hello", stderr: "" }));
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);

    await executor.execute(context({ command: "node", args: ["--version"], commandLine: "printf hello | tr a-z A-Z" }));

    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      command: process.platform === "win32" ? expect.stringMatching(/cmd/i) : expect.stringMatching(/(bash|zsh|sh)$/),
      args: process.platform === "win32"
        ? ["/d", "/s", "/c", "printf hello | tr a-z A-Z"]
        : ["-lc", "printf hello | tr a-z A-Z"],
      shell: "direct"
    }));
  });

  it("uses its own cwd without constraining it to the Run workspace", async () => {
    const run = vi.fn(async () => ({ sessionId: "shell", exitCode: 0, processStatus: "completed" as const, stdout: "ok", stderr: "" }));
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);
    const requestedCwd = path.resolve(process.cwd(), "..");

    await executor.execute(context({ command: "node", cwd: requestedCwd }));

    expect(run).toHaveBeenCalledWith(expect.objectContaining({ cwd: requestedCwd }));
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

import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import type { JsonValue } from "@any-harness/core";
import { BUILTIN_NODE_KINDS } from "@any-harness/node-schema";
import type { NodeExecutionContext } from "@any-harness/execution-engine";
import type { ShellRunnerPort } from "../../ports";
import { ShellNodeExecutor } from "./shell-node-executor";

describe("ShellNodeExecutor", () => {
  it("runs the resolved Shell input and returns the shared action envelope", async () => {
    const run = vi.fn(async () => ({ sessionId: "shell", exitCode: 0, processStatus: "completed" as const, stdout: "ok", stderr: "warning" }));
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);
    const result = await executor.execute(context({ command: "node", args: ["--version"] }));

    expect(run).toHaveBeenCalledWith(expect.objectContaining({ command: "node", args: ["--version"] }));
    expect(result).toMatchObject({
      status: "succeeded",
      outlets: ["success"],
      output: { exitCode: 0, processStatus: "completed", stdout: "ok", stderr: "warning" }
    });
  });

  it("routes a non-zero result through failure without losing stdout and stderr", async () => {
    const run = vi.fn(async () => ({ sessionId: "shell", exitCode: 2, processStatus: "failed" as const, stdout: "partial", stderr: "bad" }));
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);
    const result = await executor.execute(context({ command: "test" }));

    expect(result).toMatchObject({
      status: "failed",
      outlets: ["failure"],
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

  it("runs the configured command before an interactive command line", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ sessionId: "configured", exitCode: 0, processStatus: "completed" as const, stdout: "configured\n", stderr: "" })
      .mockResolvedValueOnce({ sessionId: "interactive", exitCode: 0, processStatus: "completed" as const, stdout: "interactive\n", stderr: "" });
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);

    const result = await executor.execute(context({ command: "node", args: ["--version"], commandLine: "printf hello | tr a-z A-Z" }));

    expect(run).toHaveBeenNthCalledWith(1, expect.objectContaining({
      command: "node",
      args: ["--version"],
      shell: "direct"
    }));
    expect(run).toHaveBeenNthCalledWith(2, expect.objectContaining({
      command: process.platform === "win32" ? expect.stringMatching(/cmd/i) : expect.stringMatching(/(bash|zsh|sh)$/),
      args: process.platform === "win32"
        ? ["/d", "/s", "/c", "printf hello | tr a-z A-Z"]
        : ["-lc", "printf hello | tr a-z A-Z"],
      shell: "direct"
    }));
    expect(result).toMatchObject({
      status: "succeeded",
      output: { stdout: "configured\ninteractive\n", stderr: "" }
    });
  });

  it("only runs the configured command when commandLine is empty", async () => {
    const run = vi.fn(async () => ({ sessionId: "configured", exitCode: 0, processStatus: "completed" as const, stdout: "configured", stderr: "" }));
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);

    const result = await executor.execute(context({ command: "node", args: ["--version"], commandLine: "   " }));

    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ command: "node", args: ["--version"] }));
    expect(result.status).toBe("succeeded");
  });

  it("does not run the interactive command when the configured command fails", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ sessionId: "configured", exitCode: 1, processStatus: "failed" as const, stdout: "", stderr: "failed" });
    const executor = new ShellNodeExecutor({ run, stopExecution: vi.fn(), stopRun: vi.fn() } as ShellRunnerPort);

    const result = await executor.execute(context({ command: "node", args: ["missing.js"], commandLine: "echo should-not-run" }));

    expect(run).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("failed");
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
    runId: "run", attemptId: "attempt", attempt: 1, scopeId: "scope", input,
    node: {
      id: "shell", kind: BUILTIN_NODE_KINDS.shell, kindVersion: 1, name: "Shell", config: { permissions: { destructiveCommands: "allow" }, successPolicy: { exitCodes: [0] } },
      io: { inputSchema: {}, bindings: [], outputSchema: {} }, timeout: { durationMs: 5_000 }
    },
    snapshot: { run: { workspaceRoot: process.cwd() }, workflow: { settings: { defaultTimeoutMs: 5_000 } }, events: [] } as never,
    emit: vi.fn(async () => undefined)
  };
}

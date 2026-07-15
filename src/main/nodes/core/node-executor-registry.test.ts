import { describe, expect, it, vi } from "vitest";
import type { NodeExecutor } from "./node-executor";
import { NodeExecutorRegistry } from "./node-executor-registry";

describe("NodeExecutorRegistry", () => {
  it("dispatches by node type and cancels each executor once", async () => {
    const execute = vi.fn(async () => ({ status: "succeeded" as const, output: { ok: true } }));
    const cancelRun = vi.fn(async () => undefined);
    const executor: NodeExecutor = { nodeTypes: ["shell", "verify"], execute, cancelRun };
    const registry = new NodeExecutorRegistry([executor]);
    const context = {
      runId: "run_1",
      executionId: "nex_1",
      attempt: 1,
      scopeId: "scope_1",
      node: { id: "shell_1", type: "shell" as const, name: "Shell", config: {} },
      snapshot: {} as never,
      emit: vi.fn(async () => undefined)
    };

    await expect(registry.execute(context)).resolves.toEqual({ status: "succeeded", output: { ok: true } });
    await registry.cancelRun("run_1", "stop");

    expect(execute).toHaveBeenCalledWith(context);
    expect(cancelRun).toHaveBeenCalledOnce();
    expect(cancelRun).toHaveBeenCalledWith("run_1", "stop");
  });

  it("rejects duplicate node type registrations", () => {
    const first: NodeExecutor = { nodeTypes: ["agent"], execute: vi.fn() };
    const second: NodeExecutor = { nodeTypes: ["agent"], execute: vi.fn() };
    expect(() => new NodeExecutorRegistry([first, second])).toThrow("Duplicate node executor for type: agent");
  });
});

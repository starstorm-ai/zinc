import { describe, expect, it, vi } from "vitest";
import type { NodeExecutionContext, NodeExecutor } from "./node-executor";
import { NodeExecutorRegistry } from "./node-executor-registry";

describe("NodeExecutorRegistry", () => {
  it("dispatches a resolved input to the registered executor", async () => {
    const execute = vi.fn(async () => ({ status: "succeeded" as const, output: { ok: true }, selectedOutlets: ["success"] }));
    const executor: NodeExecutor = { nodeTypes: ["shell"], execute };
    const registry = new NodeExecutorRegistry([executor]);
    const context = {
      runId: "run", executionId: "execution", attempt: 1, scopeId: "scope", input: { command: "echo" },
      node: { id: "shell", type: "shell", name: "Shell", config: {}, io: { inputSchema: {}, bindings: [], outputSchema: {} } },
      snapshot: {} as never, emit: vi.fn(async () => undefined)
    } satisfies NodeExecutionContext;

    await expect(registry.execute(context)).resolves.toMatchObject({ status: "succeeded", selectedOutlets: ["success"] });
    expect(execute).toHaveBeenCalledWith(context);
  });

  it("returns a typed failure envelope when no executor exists", async () => {
    const registry = new NodeExecutorRegistry();
    const result = await registry.execute({ node: { type: "shell" } } as NodeExecutionContext);
    expect(result).toMatchObject({ status: "failed", output: { status: "failure" }, selectedOutlets: ["failure"] });
  });
});

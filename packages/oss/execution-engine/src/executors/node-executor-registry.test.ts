import { describe, expect, it, vi } from "vitest";
import { BUILTIN_NODE_KINDS } from "@any-harness/node-schema";
import type { NodeExecutionContext, NodeExecutor } from "./node-executor";
import { NodeExecutorRegistry } from "./node-executor-registry";

describe("NodeExecutorRegistry", () => {
  it("dispatches by canonical NodeKind", async () => {
    const execute = vi.fn(async () => ({ status: "succeeded" as const, output: { ok: true }, outlets: ["success"] }));
    const executor: NodeExecutor = { nodeKinds: [BUILTIN_NODE_KINDS.shell], execute };
    const registry = new NodeExecutorRegistry([executor]);
    const context = {
      runId: "run", attemptId: "attempt", attempt: 1, scopeId: "scope", input: { command: "echo" },
      node: { id: "shell", kind: BUILTIN_NODE_KINDS.shell, kindVersion: 1, name: "Shell", config: {}, io: { inputSchema: {}, bindings: [], outputSchema: {} } },
      snapshot: {} as never, emit: vi.fn(async () => undefined),
    } satisfies NodeExecutionContext;
    await expect(registry.execute(context)).resolves.toMatchObject({ status: "succeeded", outlets: ["success"] });
    expect(execute).toHaveBeenCalledWith(context);
  });

  it("returns a typed failure when no executor is registered", async () => {
    const result = await new NodeExecutorRegistry().execute({ node: { kind: BUILTIN_NODE_KINDS.shell } } as unknown as NodeExecutionContext);
    expect(result).toMatchObject({ status: "failed", output: { status: "failure" }, outlets: ["failure"] });
  });
});

import { describe, expect, it } from "vitest";
import type { JsonValue } from "@any-harness/core";
import type { ExecutionEvent } from "@any-harness/execution-engine";
import { collectShellTranscript } from "./shell-transcript";

describe("shell transcript", () => {
  it("keeps output in terminal order and preserves its stream", () => {
    const output = collectShellTranscript([
      event(1, "node.stdout", { chunk: "hello" }, "shell-1"),
      event(2, "node.stderr", { chunk: "warn\n" }, "shell-1"),
      event(3, "node.stdout", { chunk: " world\n" }, "shell-1"),
      event(4, "node.stdout", { chunk: "ignored" }, "shell-2"),
    ], "shell-1");

    expect(output).toEqual([
      { id: "event-1", stream: "stdout", chunk: "hello" },
      { id: "event-2", stream: "stderr", chunk: "warn\n" },
      { id: "event-3", stream: "stdout", chunk: " world\n" },
    ]);
  });
});

function event(sequence: number, type: string, payload: unknown, nodeId: string): ExecutionEvent {
  return {
    id: `event-${sequence}`,
    runId: "run-1",
    nodeId,
    type,
    payload: payload as JsonValue,
    sequence,
    createdAt: new Date(sequence * 1000).toISOString(),
  };
}


import { describe, expect, it } from "vitest";
import type { JsonValue } from "@any-harness/core";
import type { ExecutionEvent } from "@any-harness/execution-engine";
import { buildAgentDialogue, collectShellTranscript } from "./node-interaction-model";

describe("node interaction event model", () => {
  it("maps agent messages, tool calls, and MCP calls into dialogue content", () => {
    const chats = buildAgentDialogue([
      event(1, "agent.message", { itemId: "input-1", role: "user", content: "Inspect the project." }),
      event(2, "agent.message", { turnId: "turn-1", itemId: "message-1", role: "agent", content: "Working on it." }),
      event(3, "agent.tool.call", { turnId: "turn-1", itemId: "tool-1", name: "read_file", status: "inProgress", input: { path: "README.md" } }),
      event(4, "agent.tool.call", { turnId: "turn-1", itemId: "tool-1", name: "read_file", status: "completed", input: { path: "README.md" }, output: "contents" }),
      event(5, "agent.mcp.call", { turnId: "turn-1", itemId: "mcp-1", serverName: "docs", toolName: "search", status: "completed", input: { query: "runtime" } })
    ], "agent-1");

    expect(chats).toHaveLength(2);
    expect(chats[0]).toMatchObject({ role: "user", status: "completed" });
    expect(chats[1]).toMatchObject({ role: "assistant", status: "completed" });
    expect(chats[1].content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "message" }),
      expect.objectContaining({ type: "function_call", name: "read_file", status: "completed", runtimeOutput: "contents" }),
      expect.objectContaining({ type: "mcp_call", name: "docs / search" })
    ]));
    expect((chats[1].content as unknown[]).filter((item) => (item as { type?: string }).type === "function_call")).toHaveLength(1);
  });

  it("keeps messages from separate Agent turns even when provider item ids repeat", () => {
    const chats = buildAgentDialogue([
      event(1, "agent.message", { turnId: "turn-1", itemId: "message", role: "agent", content: "First turn" }, "agent-a"),
      event(2, "agent.message", { turnId: "turn-2", itemId: "message", role: "agent", content: "Second turn" }, "agent-b")
    ]);

    expect(chats).toHaveLength(2);
    expect(chats[0].content).toEqual(expect.arrayContaining([expect.objectContaining({ content: [{ type: "output_text", text: "First turn" }] })]));
    expect(chats[1].content).toEqual(expect.arrayContaining([expect.objectContaining({ content: [{ type: "output_text", text: "Second turn" }] })]));
  });

  it("shows only events produced by the selected Agent node", () => {
    const chats = buildAgentDialogue([
      event(1, "agent.message", { turnId: "turn-1", itemId: "upstream", role: "agent", content: "Upstream message" }, "agent-a"),
      event(2, "agent.message", { turnId: "turn-2", itemId: "selected", role: "agent", content: "Selected message" }, "agent-b")
    ], "agent-b");

    expect(chats).toHaveLength(1);
    expect(chats[0].content).toEqual(expect.arrayContaining([
      expect.objectContaining({ content: [{ type: "output_text", text: "Selected message" }] })
    ]));
  });

  it("keeps shell output in terminal order and preserves its stream", () => {
    const output = collectShellTranscript([
      event(1, "node.stdout", { chunk: "hello" }, "shell-1"),
      event(2, "node.stderr", { chunk: "warn\n" }, "shell-1"),
      event(3, "node.stdout", { chunk: " world\n" }, "shell-1"),
      event(4, "node.stdout", { chunk: "ignored" }, "shell-2")
    ], "shell-1");

    expect(output).toEqual([
      { id: "event-1", stream: "stdout", chunk: "hello" },
      { id: "event-2", stream: "stderr", chunk: "warn\n" },
      { id: "event-3", stream: "stdout", chunk: " world\n" }
    ]);
  });
});

function event(sequence: number, type: string, payload: unknown, nodeId = "agent-1"): ExecutionEvent {
  return {
    id: `event-${sequence}`,
    runId: "run-1",
    nodeId,
    type,
    payload: payload as JsonValue,
    sequence,
    createdAt: new Date(sequence * 1000).toISOString()
  };
}

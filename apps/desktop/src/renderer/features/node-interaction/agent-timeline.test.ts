import { describe, expect, it } from "vitest";
import { agentDialogueToTimeline } from "./agent-timeline";
import type { AgentDialogueMessage } from "./node-interaction-model";

describe("agent interaction timeline", () => {
  it("adapts existing provider-neutral dialogue messages without merging calls into text", () => {
    const messages: AgentDialogueMessage[] = [{
      id: "dialogue-1",
      role: "assistant",
      status: "completed",
      createdAt: 1,
      content: [
        {
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Working." }]
        },
        {
          id: "tool-1",
          type: "function_call",
          name: "read_file",
          status: "completed",
          runtimeInput: { path: "README.md" },
          runtimeOutput: "contents"
        },
        {
          id: "mcp-1",
          type: "mcp_call",
          name: "docs / search",
          serverName: "docs",
          toolName: "search",
          status: "completed"
        }
      ]
    }];

    expect(agentDialogueToTimeline(messages)).toEqual([
      expect.objectContaining({ kind: "agent_message", text: "Working." }),
      expect.objectContaining({ kind: "tool_call", name: "read_file" }),
      expect.objectContaining({ kind: "mcp_call", serverName: "docs", toolName: "search" })
    ]);
  });
});

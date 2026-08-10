import { describe, expect, it } from "vitest";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import { agentThreadId, currentAgentConversation, upsertAgentConversationSnapshot } from "./agent-conversation";

describe("agent conversation history", () => {
  it("groups all runs from the latest thread and leaves older threads behind", () => {
    const snapshots = [
      snapshot("run-1", "2026-01-01T00:00:00.000Z", "thread-old"),
      snapshot("run-2", "2026-01-02T00:00:00.000Z", "thread-current"),
      snapshot("run-3", "2026-01-03T00:00:00.000Z", "thread-current")
    ];

    const conversation = currentAgentConversation(snapshots, "agent");

    expect(conversation.threadId).toBe("thread-current");
    expect(conversation.snapshots.map((graph) => graph.run.id)).toEqual(["run-2", "run-3"]);
  });

  it("uses the requested thread while a resumed run has not emitted events yet", () => {
    const graph = snapshot("run-1", "2026-01-01T00:00:00.000Z", undefined, "thread-current");

    expect(agentThreadId(graph, "agent")).toBe("thread-current");
  });

  it("keeps the latest run visible before a new thread id is available", () => {
    const graph = snapshot("run-1", "2026-01-01T00:00:00.000Z");

    expect(currentAgentConversation([graph], "agent")).toEqual({ snapshots: [graph], threadId: undefined });
  });

  it("keeps different Agent node threads isolated", () => {
    const graph = {
      ...snapshot("run-1", "2026-01-01T00:00:00.000Z", "thread-a", undefined, 1, "agent-a", "agent-a"),
      run: {
        ...snapshot("run-1", "2026-01-01T00:00:00.000Z").run,
        startNodeId: "agent-a",
        agentThreadIds: { "agent-a": "thread-a", "agent-b": "thread-b" }
      },
      attempts: [{ workflowNodeId: "agent-a" }, { workflowNodeId: "agent-b" }],
      events: [
        { id: "event-a", nodeId: "agent-a", type: "agent.message", payload: { threadId: "thread-a" } },
        { id: "event-b", nodeId: "agent-b", type: "agent.message", payload: { threadId: "thread-b" } }
      ]
    } as unknown as ExecutionSnapshot;

    expect(agentThreadId(graph, "agent-a")).toBe("thread-a");
    expect(agentThreadId(graph, "agent-b")).toBe("thread-b");
    expect(currentAgentConversation([graph], "agent-b")).toEqual({ snapshots: [graph], threadId: "thread-b" });
  });

  it("does not show unrelated runs for an Agent node that never participated", () => {
    const graph = snapshot("run-1", "2026-01-01T00:00:00.000Z", "thread-a", undefined, 1, "agent-a", "agent-a");

    expect(currentAgentConversation([graph], "agent-b")).toEqual({ snapshots: [], threadId: undefined });
  });

  it("updates a run snapshot without duplicating it", () => {
    const initial = snapshot("run-1", "2026-01-01T00:00:00.000Z", undefined, undefined, 1);
    const updated = snapshot("run-1", "2026-01-01T00:00:00.000Z", "thread-current", undefined, 2);

    expect(upsertAgentConversationSnapshot([initial], updated)).toEqual([updated]);
  });

  it("does not replace a conversation run with an older revision", () => {
    const current = snapshot("run-1", "2026-01-01T00:00:00.000Z", "thread-current", undefined, 4);
    const stale = snapshot("run-1", "2026-01-01T00:00:00.000Z", "thread-current", undefined, 2);

    expect(upsertAgentConversationSnapshot([current], stale)).toEqual([current]);
  });
});

function snapshot(
  id: string,
  createdAt: string,
  eventThreadId?: string,
  requestedThreadId?: string,
  revision = 1,
  eventNodeId = "agent",
  startNodeId = "agent"
) {
  return {
    run: {
      id,
      revision,
      createdAt,
      startNodeId,
      workflowId: "workflow",
      agentThreadIds: requestedThreadId ? { [eventNodeId]: requestedThreadId } : undefined,
      agentThreadId: startNodeId === eventNodeId ? requestedThreadId : undefined
    },
    attempts: [{ workflowNodeId: eventNodeId }],
    events: eventThreadId ? [{ id: `event-${id}`, nodeId: eventNodeId, type: "agent.message", payload: { threadId: eventThreadId } }] : []
  } as unknown as ExecutionSnapshot;
}

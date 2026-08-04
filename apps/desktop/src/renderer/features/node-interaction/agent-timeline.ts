import type {
  AgentDialogueContentItem,
  AgentDialogueMessage
} from "./node-interaction-model";

/** UI-facing status vocabulary derived from provider-neutral execution events. */
export type AgentTimelineStatus =
  | "pending"
  | "inProgress"
  | "completed"
  | "failed"
  | "declined"
  | "canceled";

type AgentTimelineBase = {
  id: string;
  status?: AgentTimelineStatus;
};

export type AgentTimelineItem =
  | (AgentTimelineBase & {
      kind: "user_message";
      text: string;
    })
  | (AgentTimelineBase & {
      kind: "agent_message";
      text: string;
      phase?: "commentary" | "final_answer";
    })
  | (AgentTimelineBase & {
      kind: "plan";
      title: string;
      steps: Array<{ text: string; status: "pending" | "inProgress" | "completed" }>;
    })
  | (AgentTimelineBase & {
      kind: "reasoning";
      title: string;
      summary: string[];
      detail?: string;
    })
  | (AgentTimelineBase & {
      kind: "command";
      command: string;
      cwd: string;
      output?: string;
      exitCode?: number;
      durationMs?: number;
    })
  | (AgentTimelineBase & {
      kind: "file_change";
      title: string;
      changes: Array<{ path: string; kind: "add" | "update" | "delete"; summary?: string }>;
    })
  | (AgentTimelineBase & {
      kind: "mcp_call";
      serverName: string;
      toolName: string;
      input?: unknown;
      output?: unknown;
      error?: unknown;
    })
  | (AgentTimelineBase & {
      kind: "tool_call";
      name: string;
      input?: unknown;
      output?: unknown;
      error?: unknown;
    })
  | (AgentTimelineBase & {
      kind: "collaboration";
      title: string;
      agentName: string;
      detail: string;
    })
  | (AgentTimelineBase & {
      kind: "web_search";
      query: string;
      action: string;
      resultSummary?: string;
    })
  | (AgentTimelineBase & {
      kind: "image";
      title: string;
      path?: string;
      src?: string;
      description?: string;
    })
  | (AgentTimelineBase & {
      kind: "approval_request";
      title: string;
      description: string;
      command?: string;
      cwd?: string;
      availableDecisions: Array<"accept" | "acceptForSession" | "decline">;
    })
  | (AgentTimelineBase & {
      kind: "user_input_request";
      title: string;
      description?: string;
      questions: Array<{
        id: string;
        label: string;
        options: Array<{ value: string; label: string }>;
        allowFreeform?: boolean;
      }>;
    })
  | (AgentTimelineBase & {
      kind: "review";
      state: "entered" | "exited";
      title: string;
      detail: string;
    })
  | (AgentTimelineBase & {
      kind: "compaction";
      text: string;
    })
  | (AgentTimelineBase & {
      kind: "notice";
      intent: "info" | "warning" | "error";
      title: string;
      text: string;
    });

export type ApprovalDecision = "accept" | "acceptForSession" | "decline";

export function agentDialogueToTimeline(messages: AgentDialogueMessage[]): AgentTimelineItem[] {
  return messages.flatMap((message) => {
    if (typeof message.content === "string") {
      if (message.role === "user") {
        return [{ id: message.id, kind: "user_message" as const, text: message.content, status: "completed" as const }];
      }
      if (message.role === "system") {
        return [{
          id: message.id,
          kind: "notice" as const,
          intent: message.status === "failed" ? "error" as const : "info" as const,
          title: message.status === "failed" ? "Runtime error" : "Runtime",
          text: message.content,
          status: message.status
        }];
      }
      return [{ id: message.id, kind: "agent_message" as const, text: message.content, phase: "final_answer" as const, status: message.status }];
    }

    return message.content.map((content, index) =>
      contentToTimelineItem(message, content, index)
    );
  });
}

function contentToTimelineItem(
  message: AgentDialogueMessage,
  content: AgentDialogueContentItem,
  index: number
): AgentTimelineItem {
  if (content.type === "message") {
    const text = content.content.map((part) => part.text).join("\n");
    return content.role === "user"
      ? { id: `${message.id}-message-${index}`, kind: "user_message", text, status: "completed" }
      : { id: `${message.id}-message-${index}`, kind: "agent_message", text, phase: "final_answer", status: "completed" };
  }

  const id = content.id ?? content.call_id ?? `${message.id}-call-${index}`;
  const status = normalizeStatus(content.status);
  if (content.type === "mcp_call") {
    return {
      id,
      kind: "mcp_call",
      serverName: content.serverName ?? "MCP",
      toolName: content.toolName ?? content.name,
      status,
      input: content.runtimeInput ?? content.arguments,
      output: content.runtimeOutput,
      error: content.runtimeError
    };
  }
  return {
    id,
    kind: "tool_call",
    name: content.name,
    status,
    input: content.runtimeInput ?? content.arguments,
    output: content.runtimeOutput,
    error: content.runtimeError
  };
}

function normalizeStatus(status: unknown): AgentTimelineStatus {
  return ["pending", "inProgress", "completed", "failed", "declined", "canceled"].includes(String(status))
    ? status as AgentTimelineStatus
    : "completed";
}

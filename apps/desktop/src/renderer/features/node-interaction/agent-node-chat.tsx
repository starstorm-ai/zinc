import React, { useMemo } from "react";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import { ChatCard } from "../../shared-ui";
import { AgentChatTimeline } from "./agent-chat-timeline";
import { agentDialogueToTimeline } from "./agent-timeline";
import { buildAgentDialogue, buildAgentInputDialogue } from "./node-interaction-model";

export function AgentNodeChat({
  node,
  runGraph,
  active,
  stopping,
  error,
  onSend,
  onStop
}: {
  node: EditableWorkflowGraph["nodes"][number];
  runGraph: ExecutionSnapshot | null;
  active: boolean;
  stopping: boolean;
  error: string;
  onSend: (prompt: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const dialogue = useMemo(
    () => runGraph
      ? [...buildAgentInputDialogue(runGraph, node.id), ...buildAgentDialogue(runGraph.events, node.id)]
      : [],
    [runGraph, node.id]
  );
  const timelineItems = useMemo(() => agentDialogueToTimeline(dialogue), [dialogue]);

  return (
    <ChatCard
      ariaLabel={`${node.name} chat`}
      inputAriaLabel={`Message ${node.name}`}
      active={active}
      stopping={stopping}
      error={error}
      placeholder={`Message ${node.name}…`}
      activePlaceholder="Workflow is running…"
      stoppingPlaceholder="Stopping workflow…"
      onSend={onSend}
      onStop={onStop}
      messages={<AgentChatTimeline items={timelineItems} agentName={node.name} />}
    />
  );
}

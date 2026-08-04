import React, { useMemo } from "react";
import { Button, Tooltip } from "@fluentui/react-components";
import { ArrowReset20Regular } from "@fluentui/react-icons";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import { ChatCard } from "../../shared-ui";
import { AgentChatTimeline } from "./agent-chat-timeline";
import { agentDialogueToTimeline } from "./agent-timeline";
import { buildAgentDialogue, buildAgentInputDialogue } from "./node-interaction-model";

export function AgentNodeChat({
  node,
  runGraphs,
  conversationLoading,
  active,
  stopping,
  error,
  onSend,
  onResetConversation,
  onStop
}: {
  node: EditableWorkflowGraph["nodes"][number];
  runGraphs: ExecutionSnapshot[];
  conversationLoading: boolean;
  active: boolean;
  stopping: boolean;
  error: string;
  onSend: (prompt: string) => Promise<void>;
  onResetConversation: () => void;
  onStop: () => Promise<void>;
}) {
  const dialogue = useMemo(
    () => runGraphs.flatMap((graph) => [
      ...buildAgentInputDialogue(graph, node.id),
      ...buildAgentDialogue(graph.events, node.id)
    ]),
    [runGraphs, node.id]
  );
  const timelineItems = useMemo(() => agentDialogueToTimeline(dialogue), [dialogue]);

  return (
    <ChatCard
      ariaLabel={`${node.name} chat`}
      inputAriaLabel={`Message ${node.name}`}
      active={active}
      disabled={conversationLoading}
      disabledPlaceholder="Loading conversation…"
      stopping={stopping}
      error={error}
      placeholder={`Message ${node.name}…`}
      activePlaceholder="Workflow is running…"
      stoppingPlaceholder="Stopping workflow…"
      onSend={onSend}
      onStop={onStop}
      composerAction={(
        <Tooltip content="Clear this conversation. Your next message starts a new thread." relationship="description">
          <Button
            appearance="subtle"
            size="small"
            type="button"
            aria-label="Clear conversation and start a new thread"
            disabled={active || stopping || conversationLoading || timelineItems.length === 0}
            icon={<ArrowReset20Regular />}
            onClick={onResetConversation}
          />
        </Tooltip>
      )}
      messages={<AgentChatTimeline items={timelineItems} agentName={node.name} />}
    />
  );
}

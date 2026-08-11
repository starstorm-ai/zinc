import React, { useMemo } from "react";
import { Button, Tooltip } from "@fluentui/react-components";
import { ArrowReset20Regular } from "@fluentui/react-icons";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import { ChatCard } from "../../../components/ui";
import { AgentChatTimeline } from "./agent-chat-timeline";
import { agentDialogueToTimeline } from "../agent-timeline";
import { buildAgentDialogue, buildAgentInputDialogue } from "../agent-dialogue";

export function AgentNodeChat({
  node,
  runSnapshots,
  conversationLoading,
  active,
  stopping,
  error,
  onSend,
  onResetConversation,
  onDraftStateChange
}: {
  node: EditableWorkflowGraph["nodes"][number];
  runSnapshots: ExecutionSnapshot[];
  conversationLoading: boolean;
  active: boolean;
  stopping: boolean;
  error: string;
  onSend: (prompt: string) => Promise<void>;
  onResetConversation: () => void;
  onDraftStateChange: (hasDraft: boolean) => void;
}) {
  const dialogue = useMemo(
    () => runSnapshots.flatMap((snapshot) => [
      ...buildAgentInputDialogue(snapshot, node.id),
      ...buildAgentDialogue(snapshot.events, node.id)
    ]),
    [node.id, runSnapshots]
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
      onValueChange={(value) => onDraftStateChange(Boolean(value.trim()))}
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

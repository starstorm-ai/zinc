import React from "react";
import { WindowConsole20Regular } from "@fluentui/react-icons";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import { AgentNodeChat } from "./agent-node-chat";
import { ShellNodeTerminal } from "./shell-node-terminal";
import "./node-interaction-panel.css";

export interface NodeInteractionPanelProps {
  selectedNode?: EditableWorkflowGraph["nodes"][number];
  runSnapshot: ExecutionSnapshot | null;
  agentRunSnapshots: ExecutionSnapshot[];
  agentConversationLoading: boolean;
  active: boolean;
  stopping: boolean;
  error: string;
  onAgentSend: (prompt: string) => Promise<void>;
  onAgentReset: () => void;
  onShellSend: (commandLine: string) => Promise<void>;
  onDraftStateChange: (hasDraft: boolean) => void;
}

export function NodeInteractionPanel({
  selectedNode,
  runSnapshot,
  agentRunSnapshots,
  agentConversationLoading,
  active,
  stopping,
  error,
  onAgentSend,
  onAgentReset,
  onShellSend,
  onDraftStateChange
}: NodeInteractionPanelProps) {
  const runNode = selectedNode
    ? runSnapshot?.nodeSummaries.find((node) => node.workflowNodeId === selectedNode.id)
    : undefined;

  return (
    <section className="nodeInteraction" aria-label="Node interaction">
      {selectedNode?.kind === "any-harness:agent" ? (
        <AgentNodeChat
          node={selectedNode}
          runSnapshots={agentRunSnapshots}
          conversationLoading={agentConversationLoading}
          active={active}
          stopping={stopping}
          error={error}
          onSend={onAgentSend}
          onResetConversation={onAgentReset}
          onDraftStateChange={onDraftStateChange}
        />
      ) : selectedNode?.kind === "any-harness:shell" ? (
        <ShellNodeTerminal
          node={selectedNode}
          runSnapshot={runSnapshot}
          runNode={runNode}
          active={active}
          error={error}
          onSend={onShellSend}
          onDraftStateChange={onDraftStateChange}
        />
      ) : (
        <div className="interactionEmpty">
          <WindowConsole20Regular />
          <span>Select an Agent or Shell node to start the workflow.</span>
        </div>
      )}
    </section>
  );
}

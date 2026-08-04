import React from "react";
import { WindowConsole20Regular } from "@fluentui/react-icons";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import { AgentNodeChat } from "./agent-node-chat";
import { ShellNodeTerminal } from "./shell-node-terminal";
import "./node-interaction-panel.css";

export interface NodeInteractionPanelProps {
  selectedNode?: EditableWorkflowGraph["nodes"][number];
  runGraph: ExecutionSnapshot | null;
  active: boolean;
  stopping: boolean;
  error: string;
  onAgentSend: (prompt: string) => Promise<void>;
  onShellSend: (commandLine: string) => Promise<void>;
  onStop: () => Promise<void>;
}

export function NodeInteractionPanel({
  selectedNode,
  runGraph,
  active,
  stopping,
  error,
  onAgentSend,
  onShellSend,
  onStop
}: NodeInteractionPanelProps) {
  const runNode = selectedNode
    ? runGraph?.nodeSummaries.find((node) => node.workflowNodeId === selectedNode.id)
    : undefined;

  return (
    <section className="nodeInteraction" aria-label="Node interaction">
      {selectedNode?.kind === "any-harness:agent" ? (
        <AgentNodeChat
          node={selectedNode}
          runGraph={runGraph}
          active={active}
          stopping={stopping}
          error={error}
          onSend={onAgentSend}
          onStop={onStop}
        />
      ) : selectedNode?.kind === "any-harness:shell" ? (
        <ShellNodeTerminal
          node={selectedNode}
          runGraph={runGraph}
          runNode={runNode}
          active={active}
          stopping={stopping}
          error={error}
          onSend={onShellSend}
          onStop={onStop}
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

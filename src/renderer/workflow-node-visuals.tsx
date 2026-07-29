import type { AvatarProps, PresenceBadgeProps } from "@fluentui/react-components";
import {
  ArrowRepeatAll20Regular,
  ArrowRepeatAll24Regular,
  Bot20Regular,
  Bot24Regular,
  BranchFork20Regular,
  BranchFork24Regular,
  FlashFlow20Regular,
  FlashFlow24Regular,
  QuestionCircle20Regular,
  QuestionCircle24Regular,
  ShieldCheckmark20Regular,
  ShieldCheckmark24Regular,
  WindowConsole20Regular
} from "@fluentui/react-icons";
import type { UiWorkflowGraph, WorkflowNodeType } from "../shared/types";

export function workflowNodeTypeLabel(type: WorkflowNodeType) {
  const labels: Record<WorkflowNodeType, string> = {
    agent: "Agent",
    shell: "Shell",
    parallel: "Parallel",
    join: "Join",
    if: "Condition",
    loop: "Loop",
    approval: "Approval"
  };
  return labels[type];
}

export function workflowNodeIcon(type: WorkflowNodeType, size: 20 | 24 = 24) {
  if (size === 20) {
    if (type === "agent") return <Bot20Regular />;
    if (type === "shell") return <WindowConsole20Regular />;
    if (type === "if") return <QuestionCircle20Regular />;
    if (type === "loop") return <ArrowRepeatAll20Regular />;
    if (type === "parallel") return <BranchFork20Regular />;
    if (type === "approval") return <ShieldCheckmark20Regular />;
    return <FlashFlow20Regular />;
  }

  if (type === "agent") return <Bot24Regular />;
  if (type === "shell") return <WindowConsole20Regular />;
  if (type === "if") return <QuestionCircle24Regular />;
  if (type === "loop") return <ArrowRepeatAll24Regular />;
  if (type === "parallel") return <BranchFork24Regular />;
  if (type === "approval") return <ShieldCheckmark24Regular />;
  return <FlashFlow24Regular />;
}

export function workflowNodeAvatarColor(type: WorkflowNodeType): AvatarProps["color"] {
  if (type === "shell") return "teal";
  if (type === "if") return "gold";
  if (type === "loop") return "forest";
  if (type === "parallel") return "blue";
  if (type === "join") return "grape";
  if (type === "approval") return "cranberry";
  return "purple";
}

export function workflowNodeAvatarProps(type: WorkflowNodeType): AvatarProps {
  return {
    name: "",
    icon: workflowNodeIcon(type),
    color: workflowNodeAvatarColor(type),
    shape: "circular"
  };
}

export function workflowPresenceStatus(status: string): NonNullable<PresenceBadgeProps["status"]> {
  if (["ready", "succeeded", "validated"].includes(status)) return "available";
  if (status === "running") return "busy";
  if (["pending", "waiting", "awaiting", "review", "canceling"].includes(status)) return "away";
  if (status === "failed") return "do-not-disturb";
  if (["skipped", "canceled"].includes(status)) return "offline";
  return "unknown";
}

export function workflowNodeDescription(node: UiWorkflowGraph["nodes"][number]) {
  if (node.type === "agent") return "Define role, instructions, tools, and structured output";
  if (node.type === "shell") return "Execute a scoped command";
  if (node.type === "if") return "Choose an execution path from an expression";
  if (node.type === "approval") return "Wait for a human decision";
  if (node.type === "loop") return "Repeat a bounded workflow region";
  if (node.type === "parallel") return "Fan out independent work";
  if (node.type === "join") return "Wait for parallel branches";
  return "Workflow step";
}

export function workflowOutletTone(outlet: string): "success" | "failure" | "neutral" {
  if (["true", "body", "success", "approved"].includes(outlet)) return "success";
  if (["false", "done", "failure", "rejected"].includes(outlet)) return "failure";
  return "neutral";
}

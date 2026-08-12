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
import type { BuiltinNodeKind, NodeKind } from "@zinc/node-schema";
import type { EditableWorkflowGraph } from "@zinc/workflow";

/** Central display vocabulary for workflow nodes across canvas, cards, and inspectors. */
export function workflowNodeTypeLabel(type: NodeKind) {
  const labels: Record<BuiltinNodeKind, string> = {
    "zinc:agent": "Agent",
    "zinc:shell": "Shell",
    "zinc:parallel": "Parallel",
    "zinc:join": "Join",
    "zinc:if": "Condition",
    "zinc:loop": "Loop",
    "zinc:approval": "Approval"
  };
  return labels[type as BuiltinNodeKind] ?? type;
}

export function workflowNodeIcon(type: NodeKind, size: 20 | 24 = 24) {
  if (size === 20) {
    if (type === "zinc:agent") return <Bot20Regular />;
    if (type === "zinc:shell") return <WindowConsole20Regular />;
    if (type === "zinc:if") return <QuestionCircle20Regular />;
    if (type === "zinc:loop") return <ArrowRepeatAll20Regular />;
    if (type === "zinc:parallel") return <BranchFork20Regular />;
    if (type === "zinc:approval") return <ShieldCheckmark20Regular />;
    return <FlashFlow20Regular />;
  }

  if (type === "zinc:agent") return <Bot24Regular />;
  if (type === "zinc:shell") return <WindowConsole20Regular />;
  if (type === "zinc:if") return <QuestionCircle24Regular />;
  if (type === "zinc:loop") return <ArrowRepeatAll24Regular />;
  if (type === "zinc:parallel") return <BranchFork24Regular />;
  if (type === "zinc:approval") return <ShieldCheckmark24Regular />;
  return <FlashFlow24Regular />;
}

export function workflowNodeAvatarColor(type: NodeKind): AvatarProps["color"] {
  if (type === "zinc:shell") return "teal";
  if (type === "zinc:if") return "gold";
  if (type === "zinc:loop") return "forest";
  if (type === "zinc:parallel") return "blue";
  if (type === "zinc:join") return "grape";
  if (type === "zinc:approval") return "cranberry";
  return "purple";
}

export function workflowNodeAvatarProps(type: NodeKind): AvatarProps {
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

export function workflowNodeDescription(node: EditableWorkflowGraph["nodes"][number]) {
  if (node.kind === "zinc:agent") return "Define role, instructions, tools, and structured output";
  if (node.kind === "zinc:shell") return "Execute a scoped command";
  if (node.kind === "zinc:if") return "Choose an execution path from an expression";
  if (node.kind === "zinc:approval") return "Wait for a human decision";
  if (node.kind === "zinc:loop") return "Repeat a bounded workflow region";
  if (node.kind === "zinc:parallel") return "Fan out independent work";
  if (node.kind === "zinc:join") return "Wait for parallel branches";
  return "Workflow step";
}

export function workflowOutletTone(outlet: string): "success" | "failure" | "neutral" {
  if (["true", "body", "success", "approved"].includes(outlet)) return "success";
  if (["false", "done", "failure", "rejected"].includes(outlet)) return "failure";
  return "neutral";
}

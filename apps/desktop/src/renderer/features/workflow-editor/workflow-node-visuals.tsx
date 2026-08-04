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
import type { BuiltinNodeKind, NodeKind } from "@any-harness/node-schema";
import type { EditableWorkflowGraph } from "@any-harness/workflow";

/** Central display vocabulary for workflow nodes across canvas, cards, and inspectors. */
export function workflowNodeTypeLabel(type: NodeKind) {
  const labels: Record<BuiltinNodeKind, string> = {
    "any-harness:agent": "Agent",
    "any-harness:shell": "Shell",
    "any-harness:parallel": "Parallel",
    "any-harness:join": "Join",
    "any-harness:if": "Condition",
    "any-harness:loop": "Loop",
    "any-harness:approval": "Approval"
  };
  return labels[type as BuiltinNodeKind] ?? type;
}

export function workflowNodeIcon(type: NodeKind, size: 20 | 24 = 24) {
  if (size === 20) {
    if (type === "any-harness:agent") return <Bot20Regular />;
    if (type === "any-harness:shell") return <WindowConsole20Regular />;
    if (type === "any-harness:if") return <QuestionCircle20Regular />;
    if (type === "any-harness:loop") return <ArrowRepeatAll20Regular />;
    if (type === "any-harness:parallel") return <BranchFork20Regular />;
    if (type === "any-harness:approval") return <ShieldCheckmark20Regular />;
    return <FlashFlow20Regular />;
  }

  if (type === "any-harness:agent") return <Bot24Regular />;
  if (type === "any-harness:shell") return <WindowConsole20Regular />;
  if (type === "any-harness:if") return <QuestionCircle24Regular />;
  if (type === "any-harness:loop") return <ArrowRepeatAll24Regular />;
  if (type === "any-harness:parallel") return <BranchFork24Regular />;
  if (type === "any-harness:approval") return <ShieldCheckmark24Regular />;
  return <FlashFlow24Regular />;
}

export function workflowNodeAvatarColor(type: NodeKind): AvatarProps["color"] {
  if (type === "any-harness:shell") return "teal";
  if (type === "any-harness:if") return "gold";
  if (type === "any-harness:loop") return "forest";
  if (type === "any-harness:parallel") return "blue";
  if (type === "any-harness:join") return "grape";
  if (type === "any-harness:approval") return "cranberry";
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
  if (node.kind === "any-harness:agent") return "Define role, instructions, tools, and structured output";
  if (node.kind === "any-harness:shell") return "Execute a scoped command";
  if (node.kind === "any-harness:if") return "Choose an execution path from an expression";
  if (node.kind === "any-harness:approval") return "Wait for a human decision";
  if (node.kind === "any-harness:loop") return "Repeat a bounded workflow region";
  if (node.kind === "any-harness:parallel") return "Fan out independent work";
  if (node.kind === "any-harness:join") return "Wait for parallel branches";
  return "Workflow step";
}

export function workflowOutletTone(outlet: string): "success" | "failure" | "neutral" {
  if (["true", "body", "success", "approved"].includes(outlet)) return "success";
  if (["false", "done", "failure", "rejected"].includes(outlet)) return "failure";
  return "neutral";
}

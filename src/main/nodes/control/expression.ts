import type { RunGraphSnapshot } from "../../../shared/types";

export function evaluateWorkflowExpression(expression: string, graph: RunGraphSnapshot): boolean {
  const trimmed = expression.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed.includes("&&")) return trimmed.split("&&").every((part) => evaluateWorkflowExpression(part, graph));
  if (trimmed.includes("||")) return trimmed.split("||").some((part) => evaluateWorkflowExpression(part, graph));
  const match = trimmed.match(/^(.+?)\s*(==|!=|>=|<=|>|<)\s*(.+)$/);
  if (!match) return Boolean(resolveValue(trimmed, graph));
  const left = resolveValue(match[1].trim(), graph);
  const right = resolveValue(match[3].trim(), graph);
  if (match[2] === "==") return String(left) === String(right);
  if (match[2] === "!=") return String(left) !== String(right);
  const [a, b] = [Number(left), Number(right)];
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  if (match[2] === ">=") return a >= b;
  if (match[2] === "<=") return a <= b;
  if (match[2] === ">") return a > b;
  return a < b;
}

function resolveValue(raw: string, graph: RunGraphSnapshot): unknown {
  const value = raw.trim().replace(/^["']|["']$/g, "");
  if (raw.startsWith("'") || raw.startsWith("\"")) return value;
  if (value === "true" || value === "false") return value === "true";
  if (value === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith("inputs.")) return getPath(graph.run.inputJson, value.slice(7));
  if (value.startsWith("nodes.")) {
    const [, nodeId, ...parts] = value.split(".");
    const node = graph.nodes.find((item) => item.workflowNodeId === nodeId);
    if (!node) return undefined;
    if (parts[0] === "status") return node.status;
    if (parts[0] === "processStatus") return node.processStatus;
    if (parts[0] === "qualityStatus") return node.qualityStatus;
    return getPath(node.outputJson, parts[0] === "output" ? parts.slice(1).join(".") : parts.join("."));
  }
  return value;
}

function getPath(source: unknown, pathValue: string) {
  return pathValue.split(".").filter(Boolean).reduce<unknown>((current, key) => current && typeof current === "object" && key in current ? (current as Record<string, unknown>)[key] : undefined, source);
}

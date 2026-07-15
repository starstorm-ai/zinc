import type { RunGraphSnapshot } from "../../../shared/types";

export function renderNodeTemplate(template: string, snapshot: RunGraphSnapshot) {
  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression: string) => {
    const value = resolveTemplateValue(expression.trim(), snapshot);
    if (value === undefined || value === null) return "";
    return typeof value === "string" ? value : JSON.stringify(value);
  });
}

function resolveTemplateValue(expression: string, snapshot: RunGraphSnapshot): unknown {
  if (expression.startsWith("inputs.")) return getPath(snapshot.run.inputJson, expression.slice("inputs.".length));
  if (expression.startsWith("nodes.")) {
    const [, nodeId, ...parts] = expression.split(".");
    const node = snapshot.nodes.find((item) => item.workflowNodeId === nodeId);
    if (!node) return undefined;
    if (parts[0] === "status") return node.status;
    if (parts[0] === "output") return getPath(node.outputJson, parts.slice(1).join("."));
    return getPath(node.outputJson, parts.join("."));
  }
  if (expression.startsWith("system.")) {
    const key = expression.slice("system.".length);
    if (key === "runId") return snapshot.run.id;
    if (key === "workspaceRoot") return snapshot.run.workspaceRoot;
  }
  return undefined;
}

function getPath(source: unknown, path: string) {
  if (!path) return source;
  return path.split(".").filter(Boolean).reduce<unknown>((current, key) => {
    if (current && typeof current === "object" && key in current) return (current as Record<string, unknown>)[key];
    return undefined;
  }, source);
}

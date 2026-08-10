import type { JsonValue } from "@any-harness/core";
import type { EditableWorkflowGraph } from "@any-harness/workflow";

export function buildInitialRunPayload(node: EditableWorkflowGraph["nodes"][number]) {
  const result: Record<string, JsonValue> = {};
  for (const [name, definition] of Object.entries(asRecord(node.io.inputSchema.properties))) {
    const field = asRecord(definition);
    if (isJsonValue(field.default)) result[name] = structuredClone(field.default);
    else if (field.type === "boolean") result[name] = false;
  }
  for (const binding of node.io.bindings) {
    const match = binding.target.match(/^\/([^/]+)$/);
    if (!match || binding.value.kind !== "literal") continue;
    result[match[1].replace(/~1/g, "/").replace(/~0/g, "~")] = structuredClone(binding.value.value);
  }
  return result;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return true;
  if (Array.isArray(value)) return value.every(isJsonValue);
  return Boolean(value && typeof value === "object" && Object.values(value).every(isJsonValue));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}


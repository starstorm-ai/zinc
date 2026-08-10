import type { ExecutionEvent } from "@any-harness/execution-engine";

export function collectShellTranscript(events: ExecutionEvent[], nodeId: string) {
  return events
    .filter((event) => event.nodeId === nodeId && (event.type === "node.stdout" || event.type === "node.stderr"))
    .map((event) => ({
      id: event.id,
      stream: event.type === "node.stderr" ? "stderr" as const : "stdout" as const,
      chunk: String(asRecord(event.payload).chunk ?? ""),
    }))
    .filter((item) => item.chunk.length > 0);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}


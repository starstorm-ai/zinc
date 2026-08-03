import type { JsonValue } from "@any-harness/core";
import type { NodeOutcome } from "./executors/node-executor";

interface CommandBase {
  commandId: string;
  issuedAt: string;
}

export type ExecutionCommand =
  | (CommandBase & { type: "run.start"; runId: string })
  | (CommandBase & { type: "work.claim"; runId: string })
  | (CommandBase & { type: "attempt.complete"; runId: string; attemptId: string; outcome: NodeOutcome })
  | (CommandBase & { type: "approval.resolve"; runId: string; nodeId: string; decision: "approved" | "rejected" })
  | (CommandBase & { type: "node.retry"; runId: string; nodeId: string })
  | (CommandBase & { type: "run.resume"; runId: string; nodeId: string })
  | (CommandBase & { type: "run.cancel"; runId: string; reason: string })
  | (CommandBase & { type: "run.recover"; runId: string; reason?: string })
  | (CommandBase & { type: "run.wake"; runId: string; payload?: JsonValue });

export interface ShellRunInput {
  runId: string;
  nodeId: string;
  executionId: string;
  command: string;
  args: string[];
  shell?: ShellKind;
  cwd: string;
  env?: Record<string, string>;
  timeoutSec: number;
  maxOutputBytes?: number;
  stdin?: string;
  successExitCodes?: number[];
  onEvent: (event: ShellRunEvent) => void;
}

export type ShellKind = "direct" | "bash" | "git-bash" | "cmd" | "powershell";

export type ShellRunEvent =
  | { type: "started"; sessionId: string; pid?: number; command: string; args: string[]; cwd: string }
  | { type: "stdout" | "stderr"; sessionId: string; chunk: string }
  | { type: "exited"; sessionId: string; exitCode: number | null; processStatus: ShellRunResult["processStatus"] };

export interface ShellRunResult {
  sessionId: string;
  exitCode: number | null;
  processStatus: "completed" | "failed" | "canceled" | "timed_out";
  stdout: string;
  stderr: string;
}

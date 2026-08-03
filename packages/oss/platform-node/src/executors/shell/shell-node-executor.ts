import path from "node:path";
import type { JsonValue } from "@any-harness/core";
import { BUILTIN_NODE_KINDS } from "@any-harness/node-schema";
import type { NodeExecutionContext, NodeExecutor, NodeOutcome } from "@any-harness/execution-engine";
import type { ShellRunnerPort } from "../../ports";
import type { ShellRunEvent } from "../../shell/core/types";
import type { ShellKind } from "../../shell/core/types";

interface ShellNodeInput {
  command: string;
  commandLine?: string;
  args?: string[];
  cwd?: string;
  stdin?: string;
  env?: Record<string, string>;
}

interface ShellOutput {
  [key: string]: JsonValue;
  exitCode: number | null;
  processStatus: "completed" | "failed" | "canceled" | "timed_out";
  stdout: string;
  stderr: string;
}

export class ShellNodeExecutor implements NodeExecutor {
  readonly nodeKinds = [BUILTIN_NODE_KINDS.shell] as const;

  constructor(private readonly shell: ShellRunnerPort) {}

  async execute(context: NodeExecutionContext): Promise<NodeOutcome> {
    const input = context.input as unknown as ShellNodeInput;
    const command = input.command?.trim();
    const commandLine = input.commandLine?.trim();
    if (!command && !commandLine) return failure("SHELL_COMMAND_REQUIRED", "Resolved Shell input.command or input.commandLine is required", false, emptyOutput());

    const cwd = resolveCwd(input.cwd, context.snapshot.run.workspaceRoot);
    const steps = [
      ...(command ? [{
        displayCommand: [command, ...(input.args ?? [])].join(" "),
        args: input.args ?? [],
        stdin: input.stdin,
        invocation: { command, args: input.args ?? [], shell: shellKind(context.node.config.shell) }
      }] : []),
      ...(commandLine ? [{
        displayCommand: commandLine,
        args: [] as string[],
        stdin: command ? undefined : input.stdin,
        invocation: interactiveInvocation(commandLine)
      }] : [])
    ];
    const preparedSteps = steps.map((step) => ({ ...step, permission: evaluatePermission(context, step.displayCommand) }));

    for (const step of preparedSteps) {
      await context.emit("command.prepared", {
        command: step.displayCommand,
        args: step.args,
        cwd,
        destructive: step.permission.destructive,
        policy: step.permission.policy
      });
    }

    const deniedStep = preparedSteps.find((step) => step.permission.decision === "deny");
    if (deniedStep) return failure("COMMAND_DENIED", `Command blocked by policy: ${deniedStep.displayCommand}`, false, emptyOutput());

    const approvalStep = preparedSteps.find((step) => step.permission.decision === "ask");
    if (approvalStep) {
      const displaySequence = preparedSteps.map((step) => step.displayCommand).join(" → ");
      const details = {
        kind: "command",
        message: `Approve command sequence: ${displaySequence}`,
        options: ["approved", "rejected"],
        destructive: preparedSteps.some((step) => step.permission.destructive)
      };
      await context.emit("approval.requested", details);
      return { status: "waiting", reason: "command_approval", details, outlets: [] };
    }

    const outputConfig = (context.node.config.output as { maxOutputBytes?: number; stripAnsi?: boolean } | undefined) ?? {};
    const successPolicy = (context.node.config.successPolicy as { exitCodes?: number[]; failOnStderr?: boolean } | undefined) ?? {};
    const maxOutputBytes = outputConfig.maxOutputBytes ?? 256_000;
    const successExitCodes = successPolicy.exitCodes ?? [0];
    const timeoutSec = Math.max(1, Math.ceil((context.node.timeout?.durationMs ?? context.snapshot.workflow.settings.defaultTimeoutMs) / 1000));
    const deadline = Date.now() + timeoutSec * 1000;
    let stdout = "";
    let stderr = "";
    let exitCode: number | null = null;
    let processStatus: ShellOutput["processStatus"] = "failed";
    let eventWrites = Promise.resolve();

    for (const step of preparedSteps) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        processStatus = "timed_out";
        stderr = appendOutput(stderr, "Command sequence timed out before the next command started.\n", maxOutputBytes);
        break;
      }

      const runtime = await this.shell.run({
        runId: context.runId,
        nodeId: context.node.id,
        executionId: context.attemptId,
        command: step.invocation.command,
        args: step.invocation.args,
        shell: step.invocation.shell,
        cwd,
        env: input.env,
        stdin: step.stdin,
        timeoutSec: Math.max(1, Math.ceil(remainingMs / 1000)),
        maxOutputBytes,
        successExitCodes,
        onEvent: (event) => { eventWrites = eventWrites.then(() => forwardShellEvent(context, event, outputConfig.stripAnsi !== false)); }
      });
      stdout = appendOutput(stdout, runtime.stdout, maxOutputBytes);
      stderr = appendOutput(stderr, runtime.stderr, maxOutputBytes);
      exitCode = runtime.exitCode;
      processStatus = runtime.processStatus;

      const stepFailed = runtime.processStatus !== "completed"
        || (successPolicy.failOnStderr === true && runtime.stderr.length > 0);
      if (stepFailed) break;
    }
    await eventWrites;

    const output: ShellOutput = {
      exitCode,
      processStatus,
      stdout: outputConfig.stripAnsi === false ? stdout : stripAnsi(stdout),
      stderr: outputConfig.stripAnsi === false ? stderr : stripAnsi(stderr)
    };
    if (processStatus === "canceled") return { status: "canceled", output, outlets: [] };
    const failed = processStatus !== "completed" || (successPolicy.failOnStderr === true && output.stderr.length > 0);
    if (failed) {
      const code = processStatus === "timed_out" ? "COMMAND_TIMEOUT" : successPolicy.failOnStderr && output.stderr ? "COMMAND_STDERR" : "COMMAND_EXIT_NON_ZERO";
      return failure(code, output.stderr || `Command exited with ${processStatus} (${exitCode ?? "no exit code"})`, true, output);
    }
    return { status: "succeeded", output, outlets: ["success"] };
  }

  cancelAttempt(attemptId: string, reason?: string) { return this.shell.stopExecution(attemptId, reason); }
  cancelRun(runId: string, reason?: string) { return this.shell.stopRun(runId, reason); }
}

function interactiveInvocation(commandLine: string): { command: string; args: string[]; shell: ShellKind } {
  if (process.platform === "win32") {
    return { command: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", commandLine], shell: "direct" };
  }
  return { command: process.env.SHELL || "/bin/bash", args: ["-lc", commandLine], shell: "direct" };
}

function shellKind(value: unknown): ShellKind {
  const kind = value && typeof value === "object" ? (value as { kind?: unknown }).kind : undefined;
  return kind === "bash" || kind === "git-bash" || kind === "cmd" || kind === "powershell" ? kind : "direct";
}

function resolveCwd(requested: string | undefined, workspaceRoot: string) {
  return path.resolve(workspaceRoot, requested?.trim() || ".");
}

function evaluatePermission(context: NodeExecutionContext, commandLine: string) {
  const config = (context.node.config.permissions as { destructiveCommands?: "deny" | "ask" | "allow"; requiresApproval?: boolean } | undefined) ?? {};
  const policy = config.destructiveCommands ?? "ask";
  const destructive = isDestructiveCommand(commandLine);
  const approved = context.snapshot.events.some((event) => event.nodeId === context.node.id && event.type === "approval.resolved" && (event.payload as { decision?: string }).decision === "approved");
  if (approved || (!config.requiresApproval && !destructive)) return { destructive, policy, decision: "allow" as const };
  if (policy === "allow" && !config.requiresApproval) return { destructive, policy, decision: "allow" as const };
  return { destructive, policy, decision: policy === "deny" ? "deny" as const : "ask" as const };
}

async function forwardShellEvent(context: NodeExecutionContext, event: ShellRunEvent, strip: boolean) {
  if (event.type === "stdout" || event.type === "stderr") return context.emit(`node.${event.type}`, { chunk: strip ? stripAnsi(event.chunk) : event.chunk });
  return context.emit(`shell.${event.type}`, event);
}

function failure(code: string, message: string, retryable: boolean, output: ShellOutput): NodeOutcome {
  return {
    status: "failed",
    output,
    error: { code, message, details: { exitCode: output.exitCode } },
    retryable,
    outlets: ["failure"]
  };
}

function emptyOutput(): ShellOutput { return { exitCode: null, processStatus: "failed", stdout: "", stderr: "" }; }
function stripAnsi(value: string) { return value.replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, ""); }
function appendOutput(current: string, next: string, maxBytes: number) {
  const combined = current + next;
  const buffer = Buffer.from(combined, "utf8");
  if (buffer.length <= maxBytes) return combined;
  const marker = Buffer.from("\n[output truncated]\n", "utf8");
  const available = Math.max(0, maxBytes - marker.length);
  const tail = buffer.subarray(buffer.length - available).toString("utf8").replace(/^\uFFFD+/, "");
  return `${tail}${marker.toString("utf8")}`;
}
function isDestructiveCommand(command: string) { return [/\brm\s+(-[a-zA-Z]*r|-[a-zA-Z]*f)/i, /\bgit\s+reset\s+--hard\b/i, /\bgit\s+clean\b.*-[a-zA-Z]*f/i, /\bgit\s+push\b/i, /\bnpm\s+publish\b/i].some((pattern) => pattern.test(command)); }

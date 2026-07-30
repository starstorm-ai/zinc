import path from "node:path";
import type { ShellRunnerPort } from "../../ports";
import type { ShellRunEvent } from "../../shell/core/types";
import type { ShellKind } from "../../shell/core/types";
import type { NodeExecutionContext, NodeExecutionOutcome, NodeExecutor } from "../core/node-executor";

interface ShellNodeInput {
  command: string;
  commandLine?: string;
  args?: string[];
  cwd?: string;
  stdin?: string;
  env?: Record<string, string>;
}

interface ShellOutput {
  exitCode: number | null;
  processStatus: "completed" | "failed" | "canceled" | "timed_out";
  stdout: string;
  stderr: string;
}

export class ShellNodeExecutor implements NodeExecutor {
  readonly nodeTypes = ["shell"] as const;

  constructor(private readonly shell: ShellRunnerPort) {}

  async execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome<ShellOutput>> {
    const input = context.input as unknown as ShellNodeInput;
    const commandLine = input.commandLine?.trim();
    if (!commandLine && !input.command?.trim()) return failure("SHELL_COMMAND_REQUIRED", "Resolved Shell input.command or input.commandLine is required", false, emptyOutput());
    const cwd = resolveCwd(input.cwd, context.snapshot.run.workspaceRoot);
    const displayCommand = commandLine || [input.command, ...(input.args ?? [])].join(" ");
    const permission = evaluatePermission(context, displayCommand);
    await context.emit("command.prepared", { command: displayCommand, args: commandLine ? [] : input.args ?? [], cwd, destructive: permission.destructive, policy: permission.policy });
    if (permission.decision === "deny") return failure("COMMAND_DENIED", `Command blocked by policy: ${displayCommand}`, false, emptyOutput());
    if (permission.decision === "ask") {
      const details = { kind: "command", message: `Approve command: ${displayCommand}`, options: ["approved", "rejected"], destructive: permission.destructive };
      await context.emit("approval.requested", details);
      return { status: "waiting", reason: "command_approval", details, selectedOutlets: [] };
    }

    const outputConfig = (context.node.config.output as { maxOutputBytes?: number; stripAnsi?: boolean } | undefined) ?? {};
    const successPolicy = (context.node.config.successPolicy as { exitCodes?: number[]; failOnStderr?: boolean } | undefined) ?? {};
    const invocation = commandLine ? interactiveInvocation(commandLine) : {
      command: input.command,
      args: input.args ?? [],
      shell: shellKind(context.node.config.shell)
    };
    let eventWrites = Promise.resolve();
    const runtime = await this.shell.run({
      runId: context.runId,
      nodeId: context.node.id,
      executionId: context.executionId,
      command: invocation.command,
      args: invocation.args,
      shell: invocation.shell,
      cwd,
      env: input.env,
      stdin: input.stdin,
      timeoutSec: context.node.timeoutSec ?? context.snapshot.workflow.settings.defaultTimeoutSec,
      maxOutputBytes: outputConfig.maxOutputBytes ?? 256_000,
      successExitCodes: successPolicy.exitCodes ?? [0],
      onEvent: (event) => { eventWrites = eventWrites.then(() => forwardShellEvent(context, event, outputConfig.stripAnsi !== false)); }
    });
    await eventWrites;

    const stdout = outputConfig.stripAnsi === false ? runtime.stdout : stripAnsi(runtime.stdout);
    const stderr = outputConfig.stripAnsi === false ? runtime.stderr : stripAnsi(runtime.stderr);
    const output: ShellOutput = {
      exitCode: runtime.exitCode,
      processStatus: runtime.processStatus,
      stdout,
      stderr
    };
    if (runtime.processStatus === "canceled") return { status: "canceled", output, selectedOutlets: [] };
    const failed = runtime.processStatus !== "completed" || (successPolicy.failOnStderr === true && stderr.length > 0);
    if (failed) {
      const code = runtime.processStatus === "timed_out" ? "COMMAND_TIMEOUT" : successPolicy.failOnStderr && stderr ? "COMMAND_STDERR" : "COMMAND_EXIT_NON_ZERO";
      return failure(code, stderr || `Command exited with ${runtime.processStatus} (${runtime.exitCode ?? "no exit code"})`, true, output);
    }
    return { status: "succeeded", output, selectedOutlets: ["success"] };
  }

  cancelExecution(executionId: string, reason?: string) { return this.shell.stopExecution(executionId, reason); }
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

function failure(code: string, message: string, retryable: boolean, output: ShellOutput): NodeExecutionOutcome<ShellOutput> {
  return {
    status: "failed",
    output,
    error: { code, message, details: { exitCode: output.exitCode } },
    retryable,
    selectedOutlets: ["failure"]
  };
}

function emptyOutput(): ShellOutput { return { exitCode: null, processStatus: "failed", stdout: "", stderr: "" }; }
function stripAnsi(value: string) { return value.replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, ""); }
function isDestructiveCommand(command: string) { return [/\brm\s+(-[a-zA-Z]*r|-[a-zA-Z]*f)/i, /\bgit\s+reset\s+--hard\b/i, /\bgit\s+clean\b.*-[a-zA-Z]*f/i, /\bgit\s+push\b/i, /\bnpm\s+publish\b/i].some((pattern) => pattern.test(command)); }

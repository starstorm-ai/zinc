import path from "node:path";
import type { JsonValue } from "../../../shared/types";
import type { ShellRunnerPort } from "../../ports";
import type { ShellRunEvent } from "../../shell/core/types";
import type { NodeExecutionContext, NodeExecutionOutcome, NodeExecutor } from "../core/node-executor";

interface ShellNodeInput {
  command: string;
  args?: string[];
  cwd?: string;
  stdin?: string;
  env?: Record<string, string>;
  data?: JsonValue;
}

interface ShellResult {
  status: "pass" | "failure" | "blocked";
  summary: string;
  result: {
    exitCode?: number;
    processStatus: "completed" | "failed" | "canceled" | "timed_out";
    stdout: string;
    stderr: string;
    json?: JsonValue;
  };
  error?: { code: string; message: string; retryable: boolean };
}

export class ShellNodeExecutor implements NodeExecutor {
  readonly nodeTypes = ["shell", "verify"] as const;

  constructor(private readonly shell: ShellRunnerPort) {}

  async execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome<ShellResult>> {
    const input = context.input as unknown as ShellNodeInput;
    if (!input.command?.trim()) return failure("SHELL_COMMAND_REQUIRED", "Resolved Shell input.command is required", false, emptyResult());
    const cwd = resolveCwd(context, input.cwd);
    const permission = evaluatePermission(context, [input.command, ...(input.args ?? [])].join(" "));
    await context.emit("command.prepared", { command: input.command, args: input.args ?? [], cwd, destructive: permission.destructive, policy: permission.policy });
    if (permission.decision === "deny") return failure("COMMAND_DENIED", `Command blocked by policy: ${input.command}`, false, emptyResult());
    if (permission.decision === "ask") {
      const details = { kind: "command", message: `Approve command: ${input.command}`, options: ["approved", "rejected"], destructive: permission.destructive };
      await context.emit("approval.requested", details);
      return { status: "waiting", output: { status: "blocked", summary: "Command requires approval", result: emptyResult() }, reason: "command_approval", details, selectedOutlets: [] };
    }

    const outputConfig = (context.node.config.output as { maxOutputBytes?: number; stripAnsi?: boolean; parse?: "text" | "json" } | undefined) ?? {};
    const successPolicy = (context.node.config.successPolicy as { exitCodes?: number[]; failOnStderr?: boolean } | undefined) ?? {};
    let eventWrites = Promise.resolve();
    const runtime = await this.shell.run({
      runId: context.runId,
      nodeId: context.node.id,
      executionId: context.executionId,
      command: input.command,
      args: input.args ?? [],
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
    const result: ShellResult["result"] = {
      exitCode: runtime.exitCode ?? undefined,
      processStatus: runtime.processStatus,
      stdout,
      stderr,
      json: outputConfig.parse === "json" ? parseJson(stdout) : undefined
    };
    if (runtime.processStatus === "canceled") return { status: "canceled", output: { status: "failure", summary: "Command canceled", result }, selectedOutlets: [] };
    const failed = runtime.processStatus !== "completed" || (successPolicy.failOnStderr === true && stderr.length > 0);
    if (failed) {
      const code = runtime.processStatus === "timed_out" ? "COMMAND_TIMEOUT" : successPolicy.failOnStderr && stderr ? "COMMAND_STDERR" : "COMMAND_EXIT_NON_ZERO";
      return failure(code, stderr || `Command exited with ${runtime.processStatus} (${runtime.exitCode ?? "no exit code"})`, true, result);
    }
    if (context.node.type === "verify") await context.emit("verification.completed", { verificationStatus: "passed", exitCode: runtime.exitCode });
    return { status: "succeeded", output: { status: "pass", summary: `Command completed with exit code ${runtime.exitCode ?? 0}.`, result }, selectedOutlets: ["success"] };
  }

  cancelExecution(executionId: string, reason?: string) { return this.shell.stopExecution(executionId, reason); }
  cancelRun(runId: string, reason?: string) { return this.shell.stopRun(runId, reason); }
}

function resolveCwd(context: NodeExecutionContext, requested?: string) {
  const root = path.resolve(context.snapshot.run.workspaceRoot);
  if (!requested) return root;
  const resolved = path.resolve(root, requested);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Shell cwd must stay inside the run workspace");
  return resolved;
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

function failure(code: string, message: string, retryable: boolean, result: ShellResult["result"]): NodeExecutionOutcome<ShellResult> {
  return {
    status: "failed",
    output: { status: "failure", summary: message, result, error: { code, message, retryable } },
    error: { code, message, details: { exitCode: result.exitCode } },
    retryable,
    selectedOutlets: ["failure"]
  };
}

function emptyResult(): ShellResult["result"] { return { processStatus: "failed", stdout: "", stderr: "" }; }
function parseJson(value: string): JsonValue | undefined { try { return JSON.parse(value) as JsonValue; } catch { return undefined; } }
function stripAnsi(value: string) { return value.replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, ""); }
function isDestructiveCommand(command: string) { return [/\brm\s+(-[a-zA-Z]*r|-[a-zA-Z]*f)/i, /\bgit\s+reset\s+--hard\b/i, /\bgit\s+clean\b.*-[a-zA-Z]*f/i, /\bgit\s+push\b/i, /\bnpm\s+publish\b/i].some((pattern) => pattern.test(command)); }

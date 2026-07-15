import path from "node:path";
import type { ShellRunnerPort } from "../../ports";
import type { ShellRunEvent } from "../../shell/core/types";
import type { NodeExecutionContext, NodeExecutionOutcome, NodeExecutor } from "../core/node-executor";
import { renderNodeTemplate } from "../core/template-renderer";

interface ShellCommandConfig {
  mode?: "argv" | "script";
  command?: string;
  args?: string[];
  script?: string;
}

interface ShellRuntimeConfig {
  kind?: "powershell" | "pwsh" | "cmd" | "git-bash" | "bash" | "zsh" | "sh" | "wsl" | "custom";
  executable?: string;
  args?: string[];
  login?: boolean;
}

export class ShellNodeExecutor implements NodeExecutor {
  readonly nodeTypes = ["shell", "verify"] as const;

  constructor(private readonly shell: ShellRunnerPort) {}

  async execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome> {
    const commandConfig = (context.node.config.command as ShellCommandConfig | undefined) ?? {};
    const commandLine = prepareCommand(commandConfig, context);
    const permission = evaluatePermission(context, commandConfig, commandLine.display);
    await context.emit("command.prepared", {
      mode: commandConfig.mode ?? "argv",
      command: commandLine.command,
      args: commandLine.args.map(redactValue),
      cwd: resolveCwd(context),
      envKeys: readEnvEntries(context.node.config.env).map((item) => item.name),
      destructive: permission.destructive,
      policy: permission.policy
    });

    if (permission.decision === "deny") {
      return { status: "failed", error: { code: "COMMAND_DENIED", message: `Command blocked by destructive command policy: ${commandLine.display}` }, retryable: false };
    }
    if (permission.decision === "ask") {
      const details = {
        kind: "command",
        message: `Approve command: ${commandLine.display}`,
        options: ["approved", "rejected"],
        destructive: permission.destructive
      };
      await context.emit("approval.requested", details);
      return { status: "waiting" as const, reason: "command_approval", details };
    }

    const outputConfig = (context.node.config.output as { maxOutputBytes?: number; stripAnsi?: boolean; parseJson?: boolean } | undefined) ?? {};
    const successConfig = (context.node.config.success as { successExitCodes?: number[] } | undefined) ?? {};
    let eventWrites = Promise.resolve();
    const result = await this.shell.run({
      runId: context.runId,
      nodeId: context.node.id,
      executionId: context.executionId,
      command: commandLine.command,
      args: commandLine.args,
      cwd: resolveCwd(context),
      env: readEnv(context.node.config.env),
      stdin: readStdin(context),
      timeoutSec: readTimeoutSec(context),
      maxOutputBytes: Number(outputConfig.maxOutputBytes ?? 256_000),
      successExitCodes: successConfig.successExitCodes ?? [0],
      onEvent: (event) => {
        eventWrites = eventWrites.then(() => forwardShellEvent(context, event, outputConfig.stripAnsi !== false));
      }
    });
    await eventWrites;

    const verificationStatus = result.processStatus === "completed" ? "passed" : "failed";
    if (context.node.type === "verify") {
      await context.emit("verification.completed", { verificationStatus, exitCode: result.exitCode });
    }
    const stdout = outputConfig.stripAnsi === false ? result.stdout : stripAnsi(result.stdout);
    const stderr = outputConfig.stripAnsi === false ? result.stderr : stripAnsi(result.stderr);
    const partialOutput = { ...result, stdout, stderr };
    if (result.processStatus === "canceled") return { status: "canceled", reason: stderr || "Command canceled", partialOutput };
    if (result.processStatus !== "completed") {
      return {
        status: "failed",
        error: {
          code: result.processStatus === "timed_out" ? "COMMAND_TIMEOUT" : "COMMAND_EXIT_NON_ZERO",
          message: stderr || `Command exited with ${result.processStatus} (${result.exitCode ?? "no exit code"})`,
          details: { exitCode: result.exitCode }
        },
        retryable: true,
        partialOutput
      };
    }
    return {
      status: "succeeded" as const,
      output: {
        ...result,
        stdout,
        stderr,
        parsedOutput: outputConfig.parseJson ? parseJsonOutput(stdout) : undefined,
        verificationStatus: context.node.type === "verify" ? verificationStatus : undefined
      }
    };
  }

  cancelExecution(executionId: string, reason?: string) {
    return this.shell.stopExecution(executionId, reason);
  }

  cancelRun(runId: string, reason?: string) {
    return this.shell.stopRun(runId, reason);
  }
}

function prepareCommand(config: ShellCommandConfig, context: NodeExecutionContext) {
  if ((config.mode ?? "argv") === "argv") {
    if (!config.command?.trim()) throw new Error("Shell node command.command is required in argv mode");
    const command = renderNodeTemplate(config.command, context.snapshot);
    const args = (config.args ?? []).map((arg) => renderNodeTemplate(String(arg), context.snapshot));
    return { command, args, display: [command, ...args].join(" ") };
  }

  if (!config.script?.trim()) throw new Error("Shell node command.script is required in script mode");
  const script = renderNodeTemplate(config.script, context.snapshot);
  const shell = ((context.node.config.shell as ShellRuntimeConfig | undefined) ?? {});
  const invocation = shellInvocation(shell, script);
  return { ...invocation, display: `${invocation.command} [script]` };
}

function shellInvocation(shell: ShellRuntimeConfig, script: string) {
  const kind = shell.kind ?? (process.platform === "win32" ? "pwsh" : "bash");
  const executable = shell.executable ?? executableFor(kind);
  const prefix = shell.args ?? argsFor(kind, shell.login === true);
  return { command: executable, args: [...prefix, script] };
}

function executableFor(kind: NonNullable<ShellRuntimeConfig["kind"]>) {
  if (kind === "custom") throw new Error("Custom shell requires shell.executable");
  if (kind === "git-bash") return "bash";
  return kind;
}

function argsFor(kind: NonNullable<ShellRuntimeConfig["kind"]>, login: boolean) {
  if (kind === "powershell" || kind === "pwsh") return ["-NoProfile", "-NonInteractive", "-Command"];
  if (kind === "cmd") return ["/d", "/s", "/c"];
  if (kind === "wsl") return ["--", "bash", login ? "-lc" : "-c"];
  return [login ? "-lc" : "-c"];
}

function resolveCwd(context: NodeExecutionContext) {
  const config = context.node.config.cwd as { strategy?: string; path?: string } | undefined;
  const strategy = config?.strategy ?? String(context.node.config.cwdStrategy ?? "workspaceRoot");
  if (strategy !== "custom") return context.snapshot.run.workspaceRoot;
  const requested = config?.path ?? String(context.node.config.cwdPath ?? "");
  if (!requested) throw new Error("Custom cwd requires cwd.path");
  const root = path.resolve(context.snapshot.run.workspaceRoot);
  const resolved = path.resolve(root, requested);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Custom cwd must stay inside the run workspace");
  return resolved;
}

function evaluatePermission(context: NodeExecutionContext, config: ShellCommandConfig, commandLine: string) {
  const permissions = (context.node.config.permissions as { destructiveCommands?: "deny" | "ask" | "allow"; requiresApproval?: boolean } | undefined) ?? {};
  const policy = permissions.destructiveCommands ?? "ask";
  const destructive = config.mode === "script" || isDestructiveCommand(commandLine);
  const approved = context.snapshot.events.some((event) =>
    event.nodeId === context.node.id && event.type === "approval.resolved" && (event.payload as { decision?: string }).decision === "approved"
  );
  if (approved) return { destructive, policy, decision: "allow" as const };
  const requiresApproval = permissions.requiresApproval ?? config.mode === "script";
  if (!requiresApproval && !destructive) return { destructive, policy, decision: "allow" as const };
  if (policy === "allow" && !requiresApproval) return { destructive, policy, decision: "allow" as const };
  return { destructive, policy, decision: policy === "deny" ? "deny" as const : "ask" as const };
}

function readTimeoutSec(context: NodeExecutionContext) {
  return Number(context.node.timeoutSec ?? context.snapshot.workflow.settings.defaultTimeoutSec);
}

function readEnvEntries(value: unknown) {
  return (Array.isArray(value) ? value : []) as Array<{ name: string; value?: string; inherit?: boolean; secretRef?: string }>;
}

function readEnv(value: unknown) {
  const result: Record<string, string> = {};
  for (const entry of readEnvEntries(value)) {
    if (!entry.name || entry.secretRef) continue;
    if (entry.inherit && process.env[entry.name]) result[entry.name] = String(process.env[entry.name]);
    else if (entry.value !== undefined) result[entry.name] = entry.value;
  }
  return result;
}

function readStdin(context: NodeExecutionContext) {
  const input = context.node.config.input as { stdin?: string; stdinFromNodeOutput?: string } | undefined;
  if (input?.stdin !== undefined) return renderNodeTemplate(input.stdin, context.snapshot);
  if (!input?.stdinFromNodeOutput) return undefined;
  return renderNodeTemplate(`{{ nodes.${input.stdinFromNodeOutput}.output }}`, context.snapshot);
}

function forwardShellEvent(context: NodeExecutionContext, event: ShellRunEvent, shouldStripAnsi: boolean) {
  if (event.type === "stdout" || event.type === "stderr") {
    return context.emit(`node.${event.type}`, { sessionId: event.sessionId, chunk: shouldStripAnsi ? stripAnsi(event.chunk) : event.chunk });
  }
  if (event.type === "started") return context.emit("shell.session.started", event);
  return context.emit("shell.session.exited", event);
}

function parseJsonOutput(stdout: string) {
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error(`Shell stdout is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function stripAnsi(value: string) {
  return value.replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, "");
}

function isDestructiveCommand(commandLine: string) {
  return [
    /\brm\s+(-[a-zA-Z]*r|-[a-zA-Z]*f|-[a-zA-Z]*rf|-[a-zA-Z]*fr)/i,
    /\bRemove-Item\b.*\b-Recurse\b/i,
    /\bdel\b.*\/s/i,
    /\bgit\s+reset\s+--hard\b/i,
    /\bgit\s+clean\b.*-[a-zA-Z]*f/i,
    /\bgit\s+push\b/i,
    /\bnpm\s+publish\b/i
  ].some((pattern) => pattern.test(commandLine));
}

function redactValue(value: string) {
  return /token|secret|password|key/i.test(value) ? "[REDACTED]" : value;
}

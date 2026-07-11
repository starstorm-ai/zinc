# Agent Adapter Service 技术实现与代码设计

日期：2026-07-12

## 1. 职责边界

Agent Adapter Service 负责把不同 agent CLI 统一封装成可执行能力。

它的核心职责：

- 发现 agent CLI 是否安装。
- 管理 agent profile：命令路径、默认参数、环境变量、能力声明。
- 根据 Run Service 输入构建可执行命令。
- 启动、停止、超时终止 agent 进程。
- 捕获 stdout/stderr/PTY 输出并转成标准事件。
- 封装不同 agent 的差异，如 Codex、Claude Code、OpenCode。
- 注入 Harness CLI 运行上下文，让 agent 可以用统一协议上报任务结果。

明确不做：

- 不决定 workflow 调度。
- 不写 run/node 状态。
- 不保存 workflow。
- 不做 Git worktree 创建或 merge。
- 不判断节点是否应该 retry。
- 不把 agent 自报结果直接当成最终节点状态。

Run Service 是 Agent Adapter Service 的唯一编排调用方。

Agent Adapter Service 只判断进程级事实：进程是否正常退出、是否超时、是否被取消、exit code 是多少。任务是否真的完成，需要结合 Harness CLI 自报、Shell/Test/Reviewer 节点和人工审批，由 Run Service 综合判断。

## 2. 执行模式

支持两类执行：

1. `oneshot`：非交互命令，输入 prompt，等待退出码和输出。
2. `interactive`：通过 PTY 启动交互式 CLI，流式读取输出，可发送输入，可中断。

优先使用 `oneshot`。只有 CLI 无稳定非交互能力时才使用 `interactive`。

## 3. 核心接口

```ts
interface AgentAdapterService {
  listInstalledAgents(): Promise<AgentInstallStatus[]>;
  getCapabilities(agentType: AgentType): Promise<AgentCapabilities>;
  validateProfile(profile: AgentProfile): Promise<ProfileValidationResult>;

  startAgentRun(input: AgentRunInput): Promise<AgentSession>;
  sendInput(sessionId: string, input: string): Promise<void>;
  stopAgentRun(sessionId: string, reason?: string): Promise<void>;
}

type AgentType = "codex" | "claude" | "opencode" | "generic";
```

## 4. Adapter 接口

```ts
interface AgentAdapter {
  type: AgentType;
  label: string;

  detect(): Promise<AgentInstallStatus>;
  capabilities(): Promise<AgentCapabilities>;
  buildCommand(input: AgentRunInput): Promise<AgentCommand>;
  parseOutput?(chunk: AgentOutputChunk): AgentAdapterEvent[];
  normalizeExit(result: AgentProcessResult): AgentRunResult;
}

interface AgentCommand {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin?: string;
  mode: "oneshot" | "interactive";
}
```

## 5. 输入输出模型

```ts
interface AgentRunInput {
  runId: string;
  nodeId: string;
  profile: AgentProfile;
  prompt: string;
  cwd: string;
  env: Record<string, string>;
  harnessContext: HarnessRuntimeContext;
  timeoutSec: number;
  permissions: AgentPermissionSet;
  executionMode: "oneshot" | "interactive";
  metadata?: Record<string, unknown>;
}

interface AgentSession {
  id: string;
  runId: string;
  nodeId: string;
  pid?: number;
  startedAt: string;
  events: AsyncIterable<AgentSessionEvent>;
  result: Promise<AgentRunResult>;
}

type AgentSessionEvent =
  | { type: "stdout"; chunk: string; ts: string }
  | { type: "stderr"; chunk: string; ts: string }
  | { type: "message"; role: "agent" | "tool" | "system"; content: string; ts: string }
  | { type: "tool_call"; name: string; input?: unknown; ts: string }
  | { type: "permission_request"; payload: unknown; ts: string }
  | { type: "error"; error: string; ts: string };

interface AgentRunResult {
  exitCode: number | null;
  signal?: string;
  processStatus: "completed" | "failed" | "canceled" | "timed_out";
  outputText: string;
  errorText?: string;
  metadata?: Record<string, unknown>;
}

interface HarnessRuntimeContext {
  runId: string;
  nodeId: string;
  sessionToken: string;
  cliPath: string;
  reportDir: string;
  eventSinkUrl?: string;
}
```

`processStatus: "completed"` 只表示 agent CLI 进程以成功退出码结束，不表示任务质量已经通过验证。比如 agent 写完代码并 exit code 为 0，节点仍可以因为后续测试失败而被 Run Service 标记为 failed 或 needs_review。

## 6. Agent Profile

```ts
interface AgentProfile {
  id: string;
  type: AgentType;
  name: string;
  commandPath: string;
  defaultArgs: string[];
  defaultEnv: Record<string, string>;
  defaultModel?: string;
  maxConcurrentRuns: number;
  supportedModes: Array<"oneshot" | "interactive">;
  permissionPreset: AgentPermissionSet;
}

interface AgentPermissionSet {
  readFiles: boolean;
  writeFiles: boolean;
  runShell: boolean;
  network: boolean;
  destructiveCommands: "deny" | "ask" | "allow";
}
```

## 7. Harness CLI 注入

Agent Adapter Service 启动 agent 前，需要把 Harness CLI 上下文注入到环境变量和 prompt 中。

环境变量：

```txt
HARNESS_RUN_ID={runId}
HARNESS_NODE_ID={nodeId}
HARNESS_SESSION_TOKEN={ephemeralToken}
HARNESS_CLI={absolutePathToHarnessCli}
HARNESS_REPORT_DIR={workspaceReportDir}
```

Prompt 注入：

```txt
You are running inside Any Harness.
When you finish, call:
  harness done --outcome success|partial|blocked|failed --summary "..."

You may also call:
  harness report
  harness metric
  harness artifact
  harness issue
```

注入原则：

- token 必须是短期、单节点、单 run 有效。
- CLI 路径必须是绝对路径。
- 不要求 agent 一定调用成功；未调用时 Run Service 记录 `agentReportedOutcome = unknown`。
- agent 自报不覆盖进程事实，也不覆盖外部验证。

## 8. 进程执行实现

### 8.1 Oneshot Runner

使用 `execa`：

- 明确传 `command` 和 `args`，避免字符串 shell 注入。
- 设置 `cwd`。
- 设置 `env`。
- 设置 timeout。
- 捕获 stdout/stderr。
- 支持 AbortController cancel。

### 8.2 Interactive Runner

使用 `node-pty`：

- 启动伪终端。
- 捕获 data stream。
- 支持发送输入。
- 支持 resize。
- stop 时先发送 Ctrl+C，再 kill process tree。

Windows 下需要特别处理进程树终止，不能只 kill 父进程。

## 9. 进程结果归一化

不同 agent CLI 通常只提供 stdout、stderr、exit code 和 signal。Adapter 的 `normalizeExit` 只能归一化进程状态，不能判断业务任务是否真正成功。

归一化规则：

| 原始进程信号 | `processStatus` |
|---|---|
| Run Service 主动取消 | `canceled` |
| 超过 timeout | `timed_out` |
| exit code 为 0 | `completed` |
| exit code 非 0 或异常 signal | `failed` |

```ts
function normalizeProcessResult(raw: RawProcessResult): AgentRunResult {
  if (raw.canceledByUser) {
    return { processStatus: "canceled", exitCode: raw.exitCode, outputText: raw.stdout };
  }

  if (raw.timedOut) {
    return {
      processStatus: "timed_out",
      exitCode: raw.exitCode,
      outputText: raw.stdout,
      errorText: raw.stderr
    };
  }

  if (raw.exitCode === 0) {
    return {
      processStatus: "completed",
      exitCode: 0,
      outputText: raw.stdout,
      errorText: raw.stderr
    };
  }

  return {
    processStatus: "failed",
    exitCode: raw.exitCode,
    signal: raw.signal,
    outputText: raw.stdout,
    errorText: raw.stderr
  };
}
```

Adapter 可以做保守增强，例如识别认证失败、权限拒绝等明确错误文本，把 `completed` 降级为 `failed`。但禁止根据“看起来写好了”之类文本把失败进程升级为 completed。

## 10. Adapter 示例

### 10.1 Codex Adapter

```ts
class CodexAdapter implements AgentAdapter {
  type = "codex" as const;
  label = "OpenAI Codex";

  async detect() {
    return detectCommand(["codex", "--version"]);
  }

  async capabilities() {
    return {
      modes: ["oneshot", "interactive"],
      supportsStructuredEvents: false,
      supportsPermissionPrompts: true
    };
  }

  async buildCommand(input: AgentRunInput): Promise<AgentCommand> {
    if (input.executionMode === "oneshot") {
      return {
        command: input.profile.commandPath,
        args: ["exec", withHarnessInstructions(input.prompt, input.harnessContext), ...input.profile.defaultArgs],
        cwd: input.cwd,
        env: withHarnessEnv(input.env, input.harnessContext),
        mode: "oneshot"
      };
    }

    return {
      command: input.profile.commandPath,
      args: input.profile.defaultArgs,
      cwd: input.cwd,
      env: withHarnessEnv(input.env, input.harnessContext),
      stdin: withHarnessInstructions(input.prompt, input.harnessContext),
      mode: "interactive"
    };
  }
}
```

### 10.2 Claude Adapter

设计重点：

- 优先使用非交互 print 模式。
- 如果进入交互模式，使用 PTY。
- 输出解析先保留原始流，再逐步增强结构化 message parser。

### 10.3 OpenCode Adapter

设计重点：

- 检测 CLI 支持的 headless/server/json 输出模式。
- 如果只有 TUI，先以 PTY 方式接入。
- 保留 adapter capability，避免 Run Service 写死 OpenCode 行为。

## 11. 安全策略

Agent Adapter Service 必须做：

- 命令参数数组化，不拼接 shell 字符串。
- 默认不继承完整系统 env，只传 allowlist env。
- Secret 不写入日志。
- commandPath 必须来自用户配置或自动探测结果。
- destructive command 不能在 adapter 内自动批准。
- timeout 到期必须终止进程树。
- Harness CLI token 只授予当前 run/node 的上报权限，不能读写任意 run。

权限审批由 Run Service/UI 决定，Adapter 只报告 permission request 或进程输出。

## 12. 目录结构建议

```txt
src/main/agents/
  agent-adapter-service.ts
  agent-profile-repository.ts
  process/
    oneshot-runner.ts
    pty-runner.ts
    process-tree.ts
  harness/
    harness-env.ts
    harness-prompt.ts
  adapters/
    codex-adapter.ts
    claude-adapter.ts
    opencode-adapter.ts
    generic-shell-agent-adapter.ts
  parsers/
    ansi-stripper.ts
    codex-output-parser.ts
    claude-output-parser.ts
    opencode-output-parser.ts
```

## 13. 与其他模块的契约

对 Run Service：

- `startAgentRun` 返回 `AgentSession`。
- 所有输出通过 session events 流式返回。
- 最终进程结果通过 `result` promise 返回。
- cancel 后必须尽力保证进程不再写文件。
- 不返回最终任务质量结论；任务质量由 Run Service 结合 Harness CLI 自报和验证节点判断。

对 Git Service：

- 无直接依赖。
- Run Service 负责把 Git Service 准备好的 cwd 传给 Agent Adapter Service。

对 State Machine：

- 无直接依赖。
- Agent Adapter Service 不做状态迁移。

对 Harness CLI：

- 负责注入 CLI 路径、token 和上下文。
- 不直接解析 Harness CLI report 文件；Run Service 或 Harness Runtime 负责消费上报事件。

## 14. 测试策略

单元测试：

- adapter command builder。
- env allowlist。
- output parser。
- timeout result normalize。
- harness env/prompt 注入。

集成测试：

- fake CLI 输出 stdout/stderr。
- fake CLI exit code。
- fake CLI 长时间运行后 cancel。
- PTY data stream。
- Windows process tree kill。
- agent 未调用 Harness CLI 时仍能返回 `processStatus`。

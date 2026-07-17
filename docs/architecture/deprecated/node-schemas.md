# Node Schemas 技术实现与代码设计

> **Deprecated for target design:** 本文的具体字段只描述当前 DSL `0.2`，不得继续扩展为 `0.3`。新节点统一 Schema、Start/Agent Input/Output 和扩展规则见 `../workflow-dataflow.md`。

日期：2026-07-12

控制节点说明：本文重点是 Agent/Shell schema。If/Parallel/Join/Loop 的 breaking DSL `0.2` schema、outlet 和结构化 region 约束已进入 validator，完整语义见 `control-flow-orchestration.md`。

Agent 结果说明：`result` 配置是当前 breaking DSL `0.2` 契约，旧 `harness` 配置已删除且被 validator 拒绝。完整运行时契约见 `../runtime-mcp-result.md`。

下一版本设计：DSL `0.3` 将为所有节点增加 `io.inputSchema`、结构化 `bindings`、`io.outputSchema` 和声明式 `stateWrites`。Start Node 是唯一外部输入边界；Agent 使用通用 `prompt/data/workspace` Input envelope 和可扩展 typed result。完整目标设计见 `../workflow-dataflow.md`，当前代码尚未实现。

## 1. 定位

Node Schemas 是 Workflow DSL 的节点配置契约。它们只描述“节点可以配置什么、配置是否合法、执行服务应该如何理解这些字段”，不负责执行节点。

运行时实现由 `NodeExecutorRegistry` 分发到 `AgentNodeExecutor` 或 `ShellNodeExecutor`，详见 `node-execution.md`。Workflow Service 只负责规范化、静态校验和发布 immutable DSL。

本文重点展开两个核心 schema：

- `agent-node.schema.ts`
- `shell-node.schema.ts`

## 2. 通用节点结构

所有节点共享基础字段：

```ts
interface BaseNodeConfig {
  id: string;
  type: string;
  name: string;
  description?: string;
  disabled?: boolean;
  timeoutSec?: number;
  retry?: RetryPolicy;
  onError?: NodeErrorPolicy;
  metadata?: Record<string, unknown>;
}

interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  backoffMultiplier?: number;
  retryOnExitCodes?: number[];
  retryOnErrorCodes?: string[];
}

type NodeErrorPolicy =
  | { strategy: "failRun" }
  | { strategy: "continue"; outputKey?: string }
  | { strategy: "fallback"; targetNodeId: string };
```

通用校验：

- `id` 在 workflow 内唯一。
- `type` 必须与 schema 文件匹配。
- `timeoutSec` 必须大于 0。
- `retry.maxAttempts` 必须有上限。
- `fallback.targetNodeId` 必须存在，且不能制造非受控环。

## 3. Agent Node Schema

Agent Node 用于声明一次 agent session。它不直接描述如何拼 CLI 命令，而是引用由 Setup Service 维护、由 Agent Runtime Service 消费的 agent profile。它关注 profile、prompt、上下文、MCP、skills、权限、Runtime MCP structured result 和结果提取。

### 3.1 TypeScript 结构

```ts
interface AgentNodeConfig {
  agentProfileId: string;
  executionMode: "oneshot" | "interactive";

  prompt: PromptConfig;
  context?: AgentContextConfig;
  mcp?: McpConfig;
  skills?: SkillConfig;
  result?: AgentResultConfig;
  permissions?: AgentNodePermissions;
  budget?: AgentBudget;
  output?: AgentOutputConfig;

  workspace?: AgentWorkspaceConfig;
  modelOverride?: AgentModelOverride;
  env?: EnvVarConfig[];
}
```

### 3.2 agentProfileId

```ts
agentProfileId: string;
```

语义：

- 引用 Setup Service 中配置好的 agent profile。
- profile 决定 agent 类型、runtimeKind、connector 启动配置、默认 env、支持模式和权限策略。

校验：

- 必填。
- publish 时可以只做引用格式校验。
- run 时由 Run Service/Agent Runtime Service 校验 profile 是否存在、runtime/server 是否可用。

Workflow Service 不直接调用 Agent Runtime Service 或 Setup Service，因此不在 publish 阶段做安装探测。

### 3.3 executionMode

```ts
executionMode: "oneshot" | "interactive";
```

建议：

- 默认 `oneshot`。
- `interactive` 用于 agent server 支持持续会话、需要中途输入或权限交互的场景。

校验：

- 必填。
- 如果节点启用 `requiresHumanInputDuringRun`，必须使用 `interactive`。

### 3.4 PromptConfig

```ts
interface PromptConfig {
  template: string;
  system?: string;
  variables?: Record<string, string>;
  attachments?: PromptAttachment[];
  renderMode?: "plain" | "markdown" | "xml";
}

interface PromptAttachment {
  type: "file" | "diff" | "nodeOutput" | "artifact";
  source: string;
  label?: string;
  maxBytes?: number;
}
```

字段说明：

- `template`：主 prompt，支持变量引用，如 `{{ inputs.task }}`、`{{ nodes.plan.output.summary }}`。
- `system`：可选系统/角色提示，不保证所有 CLI 都原生支持；不支持时合并进 prompt。
- `variables`：节点内局部变量映射。
- `attachments`：把文件、diff、上游输出或 artifact 注入 prompt。
- `renderMode`：控制 prompt 渲染格式，复杂上下文建议用 `xml` 或 `markdown`。

校验：

- `template` 必填且不能为空。
- 变量引用必须能静态解析到 workflow inputs、system vars 或上游节点。
- attachment 的 `maxBytes` 必须有默认上限。
- file attachment 不能引用 workflow workspace 之外的绝对路径，除非用户显式允许。

示例：

```json
{
  "template": "Implement {{ inputs.task }}. Follow the plan below:\n{{ nodes.plan.outputText }}",
  "system": "You are a careful coding agent. Prefer small patches.",
  "attachments": [
    { "type": "diff", "source": "git:working-tree", "label": "Current diff", "maxBytes": 60000 }
  ],
  "renderMode": "markdown"
}
```

### 3.5 AgentContextConfig

```ts
interface AgentContextConfig {
  includeRepoSummary?: boolean;
  includeGitDiff?: boolean;
  includeChangedFiles?: boolean;
  includePreviousNodeOutputs?: string[];
  includeArtifacts?: string[];
  maxContextBytes?: number;
}
```

语义：

- 定义 Run Service 在执行前为 prompt 准备哪些上下文。
- 这里只声明需要什么，不负责读取文件。

校验：

- `maxContextBytes` 必须有上限。
- `includePreviousNodeOutputs` 只能引用上游节点。
- `includeArtifacts` 只能引用可达上游 artifact。

### 3.6 McpConfig

MCP 是给 agent 暴露工具能力的重要入口。不同 agent runtime 对 MCP 的支持程度不同，所以 schema 只描述“希望启用的 MCP 能力”，具体注入方式由 Agent Runtime Service 的 connector 决定。

`any-harness-runtime` 是系统 MCP，由 Agent Runtime 根据 `result` 配置自动注入，不出现在用户可编辑的 `mcp.servers` 中，也不能被 workflow/profile 的同名 server 覆盖。

```ts
interface McpConfig {
  enabled: boolean;
  servers: McpServerRef[];
  toolPolicy?: McpToolPolicy;
}

interface McpServerRef {
  id: string;
  source: "profile" | "workflow" | "inline";
  enabled?: boolean;
  allowedTools?: string[];
  deniedTools?: string[];
  env?: EnvVarConfig[];
}

interface McpToolPolicy {
  default: "allow" | "deny";
  requireApprovalFor?: string[];
  deny?: string[];
}
```

设计原则：

- `profile`：引用 agent profile 里预配置的 MCP server。
- `workflow`：引用 workflow settings 中定义的 MCP server。
- `inline`：节点内声明，适合临时 server，但安全风险更高。

校验：

- `enabled = true` 时 `servers` 不能为空。
- `inline` server 必须通过安全校验，禁止任意未审批命令。
- `allowedTools` 和 `deniedTools` 不能同时包含同一工具。
- 高风险工具必须走 approval policy。

Agent Runtime 契约：

- 如果 agent runtime 原生支持 MCP，Agent Runtime connector 负责生成它需要的 config/env/request payload。
- 如果 agent runtime 不支持 MCP，Run Service 可以拒绝运行，或通过外部 bridge 暴露工具。
- Workflow Service 只做 schema 和静态安全校验。

### 3.7 SkillConfig

Skills 是给 agent 注入的任务能力包，例如代码审查规范、迁移指南、测试修复流程。

```ts
interface SkillConfig {
  enabled: boolean;
  skills: SkillRef[];
  injectionMode: "prompt" | "filesystem" | "agentNative";
}

interface SkillRef {
  id: string;
  version?: string;
  source: "builtin" | "workspace" | "user" | "remote";
  required?: boolean;
  inputs?: Record<string, unknown>;
}
```

注入方式：

- `prompt`：把 skill instructions 渲染进 prompt。
- `filesystem`：把 skill 文件复制或挂载到 agent workspace 的只读目录。
- `agentNative`：如果某 agent 原生支持 skills/plugins，则交给 Adapter 注入。

校验：

- `required = true` 的 skill 必须可解析。
- remote skill 默认不允许在执行时下载，除非用户提前安装。
- skill 输入必须符合该 skill 的 schema。

### 3.8 AgentResultConfig

```ts
interface AgentResultConfig {
  submission: "disabled" | "optional" | "required";
  outputSchema?: JsonSchema;
  maxBytes?: number;
  allowRevisions?: boolean;
  evidence?: {
    artifacts?: boolean;
    metrics?: boolean;
    issues?: boolean;
  };
}
```

建议默认：

```json
{
  "submission": "optional",
  "maxBytes": 65536,
  "allowRevisions": true,
  "evidence": {
    "artifacts": true,
    "metrics": true,
    "issues": true
  }
}
```

语义：

- `submission = "disabled"`：不暴露 `submit_result`，只使用 Agent runtime output。
- `submission = "optional"`：允许 structured result；缺失时 execution 可成功，`agentReportedOutcome = "unknown"`。
- `submission = "required"`：必须提交合法 structured result，否则 executor typed outcome 为 failed。
- `outputSchema`：校验 `submit_result.output` 的 JSON Schema；outcome/summary 使用系统固定 schema。
- `maxBytes`：structured output canonical JSON 的 UTF-8 大小上限。
- `allowRevisions`：是否允许同一 turn 提交多个 candidate revision。
- `evidence`：是否暴露 Runtime MCP artifact/metric/issue tools；这些证据不直接驱动状态迁移。

校验：

- `submission = "disabled"` 时不能配置 `outputSchema`。
- `submission = "required"` 时 profile/connector 必须声明 `supportsRuntimeMcpBinding`；publish 可做 capability warning，run preflight 必须 fail fast。
- `maxBytes` 必须在系统上限内。
- `outputSchema` 必须是受支持的 JSON Schema 子集，禁止远程 `$ref`。
- submission disabled 且 evidence 全关闭时不创建 Runtime MCP binding。

Runtime MCP tool、binding、安全和 typed outcome 规则见 `../runtime-mcp-result.md`。

### 3.9 AgentNodePermissions

```ts
interface AgentNodePermissions {
  readFiles: boolean;
  writeFiles: boolean;
  runShell: boolean;
  network: boolean;
  mcpTools: boolean;
  destructiveCommands: "deny" | "ask" | "allow";
  allowedPaths?: string[];
  deniedPaths?: string[];
}
```

校验：

- 节点权限不能超过 workflow settings 和 agent profile 的上限。
- `destructiveCommands = "allow"` 必须显示 warning。
- `allowedPaths` 不能逃逸当前 workspace，除非用户显式授权。

### 3.10 AgentBudget

```ts
interface AgentBudget {
  timeoutSec?: number;
  maxTurns?: number;
  maxToolCalls?: number;
  maxCostUsd?: number;
  maxOutputBytes?: number;
}
```

注意：

- 不是每个 agent runtime 都能提供 token/cost。
- Run Service 至少能强制 timeout 和 output bytes。
- cost/turn/tool call 如果 agent 不支持，只能作为 best effort。

### 3.11 AgentOutputConfig

```ts
interface AgentOutputConfig {
  captureStdout: boolean;
  captureStderr: boolean;
  stripAnsi?: boolean;
  parseJson?: boolean;
  expectedArtifacts?: ExpectedArtifact[];
}

interface ExpectedArtifact {
  type: "patch" | "markdown" | "json" | "text" | "other";
  required?: boolean;
  pathPattern?: string;
}
```

建议：

- 默认 `captureStdout = true`。
- TUI/PTY 输出默认 `stripAnsi = true`。
- `parseJson` 只适用于明确 JSON 输出的 agent。

### 3.12 AgentWorkspaceConfig

```ts
interface AgentWorkspaceConfig {
  mode: "inherit" | "isolatedPerRun" | "isolatedPerBranch" | "custom";
  branchId?: string;
  cwd?: string;
  cleanBeforeRun?: boolean;
}
```

校验：

- 并行 Agent Node 默认必须使用 `isolatedPerBranch`，否则给 warning。
- `custom.cwd` 必须位于允许 workspace 内。

### 3.13 Agent Node 完整示例

```json
{
  "id": "impl_codex",
  "type": "agent",
  "name": "Implement with Codex",
  "timeoutSec": 1800,
  "config": {
    "agentProfileId": "codex-default",
    "executionMode": "oneshot",
    "prompt": {
      "template": "Implement {{ inputs.task }}. Use the plan:\n{{ nodes.plan.outputText }}",
      "system": "Prefer small, tested changes.",
      "attachments": [
        { "type": "diff", "source": "git:working-tree", "maxBytes": 60000 }
      ]
    },
    "mcp": {
      "enabled": true,
      "servers": [
        { "id": "filesystem", "source": "profile", "allowedTools": ["read_file", "list_dir"] }
      ],
      "toolPolicy": {
        "default": "deny",
        "requireApprovalFor": ["write_file", "run_command"]
      }
    },
    "skills": {
      "enabled": true,
      "injectionMode": "prompt",
      "skills": [
        { "id": "code-review-guidelines", "source": "builtin", "required": true }
      ]
    },
    "result": {
      "submission": "required",
      "maxBytes": 65536,
      "allowRevisions": true,
      "outputSchema": {
        "type": "object",
        "required": ["changedFiles", "testsPassed"],
        "properties": {
          "changedFiles": { "type": "array", "items": { "type": "string" } },
          "testsPassed": { "type": "boolean" }
        },
        "additionalProperties": false
      }
    },
    "permissions": {
      "readFiles": true,
      "writeFiles": true,
      "runShell": true,
      "network": false,
      "mcpTools": true,
      "destructiveCommands": "ask"
    },
    "workspace": {
      "mode": "isolatedPerBranch",
      "branchId": "codex"
    }
  }
}
```

## 4. Shell Node Schema

Shell Node 用于执行确定性命令，例如 test、lint、build、git diff、脚本、代码生成器。它必须同时支持 Windows PowerShell/cmd、Git Bash、bash/WSL，以及可选自定义 shell。

### 4.1 TypeScript 结构

```ts
interface ShellNodeConfig {
  shell: ShellRuntimeConfig;
  command: ShellCommandConfig;
  cwd?: CwdConfig;
  env?: EnvVarConfig[];
  input?: ShellInputConfig;
  output?: ShellOutputConfig;
  success?: ShellSuccessPolicy;
  permissions?: ShellPermissions;
  artifacts?: ShellArtifactConfig[];
}
```

### 4.2 ShellRuntimeConfig

```ts
type ShellKind =
  | "powershell"
  | "pwsh"
  | "cmd"
  | "git-bash"
  | "bash"
  | "wsl"
  | "custom";

interface ShellRuntimeConfig {
  kind: ShellKind;
  executable?: string;
  args?: string[];
  login?: boolean;
  interactive?: boolean;
  platform?: "windows" | "linux" | "macos" | "any";
}
```

推荐默认：

- Windows：`pwsh`，fallback 到 `powershell`。
- 如果命令明显是 Unix 风格，可让用户选择 `git-bash` 或 `wsl`。
- 跨平台模板尽量使用 `shell.kind = "custom"` 配合 per-platform overrides，或拆成多个 Shell Node。

各 shell 执行建议：

| Shell | Windows 可用性 | 典型用途 | 注意点 |
|---|---|---|---|
| `pwsh` | 需安装 PowerShell 7 | 跨平台 PowerShell 脚本 | 语法不同于 bash |
| `powershell` | Windows 内置 | Windows 默认脚本 | 版本老，编码问题多 |
| `cmd` | Windows 内置 | 简单 batch 命令 | 转义规则弱，不适合复杂脚本 |
| `git-bash` | 需安装 Git for Windows | Unix 风格命令 | 路径转换要小心 |
| `bash` | Linux/macOS/部分 Windows | Unix shell | Windows 上通常依赖 Git Bash/MSYS |
| `wsl` | Windows 可选 | Linux 环境构建/test | 路径映射和环境隔离要处理 |
| `custom` | 用户指定 | 特殊 shell/runtime | 必须校验 executable |

### 4.3 ShellCommandConfig

```ts
interface ShellCommandConfig {
  mode: "argv" | "script";
  command?: string;
  args?: string[];
  script?: string;
  scriptFileName?: string;
  encoding?: "utf8" | "utf16le";
}
```

两种模式：

- `argv`：推荐。命令和参数分离，降低注入风险。
- `script`：适合多行脚本，但安全风险更高，需要审批和审计。

示例：

```json
{
  "shell": { "kind": "pwsh" },
  "command": {
    "mode": "argv",
    "command": "npm",
    "args": ["test"]
  }
}
```

多行脚本：

```json
{
  "shell": { "kind": "git-bash" },
  "command": {
    "mode": "script",
    "script": "set -e\nnpm install\nnpm test"
  }
}
```

校验：

- `argv` 模式必须有 `command`。
- `script` 模式必须有 `script`，并默认 `requiresApproval = true`。
- 变量插值只能发生在参数值或脚本模板中，并必须经过 escaping 策略。
- 禁止把用户输入直接拼接到 shell script，除非显式标记 trusted。

### 4.4 CwdConfig

```ts
interface CwdConfig {
  strategy: "workspaceRoot" | "nodeWorkspace" | "repoRoot" | "custom";
  path?: string;
}
```

语义：

- `workspaceRoot`：当前 run workspace。
- `nodeWorkspace`：当前 node 分配的 worktree/cwd。
- `repoRoot`：原始 repo root。
- `custom`：自定义路径，必须在允许范围内。

校验：

- 默认 `nodeWorkspace`。
- `custom.path` 不能逃逸 workspace，除非用户审批。

### 4.5 EnvVarConfig

```ts
interface EnvVarConfig {
  name: string;
  value?: string;
  secretRef?: string;
  inherit?: boolean;
}
```

规则：

- 默认不继承完整系统 env。
- `PATH` 可以按 allowlist 合并。
- secret 通过 `secretRef` 注入，日志中只显示 key，不显示 value。

### 4.6 ShellInputConfig

```ts
interface ShellInputConfig {
  stdin?: string;
  stdinFromNodeOutput?: string;
  stdinEncoding?: "utf8";
}
```

用于把上游节点结果传给命令，例如 reviewer report、JSON 输入等。

### 4.7 ShellOutputConfig

```ts
interface ShellOutputConfig {
  captureStdout: boolean;
  captureStderr: boolean;
  stripAnsi?: boolean;
  maxOutputBytes?: number;
  parse?: ShellOutputParser;
}

type ShellOutputParser =
  | { kind: "text" }
  | { kind: "json"; path?: string }
  | { kind: "junit"; path: string }
  | { kind: "regex"; pattern: string; flags?: string };
```

建议：

- 默认 capture stdout/stderr。
- 默认限制 output bytes，避免日志爆炸。
- test 命令建议支持 JUnit report artifact。

### 4.8 ShellSuccessPolicy

```ts
interface ShellSuccessPolicy {
  successExitCodes: number[];
  passWhen?: string;
  failWhen?: string;
  markVerificationStatus?: boolean;
}
```

语义：

- `successExitCodes`：默认 `[0]`。
- `passWhen`：受限表达式，如 `exitCode == 0 && parsed.tests.failed == 0`。
- `failWhen`：受限表达式，优先级高于 `passWhen`。
- `markVerificationStatus`：如果该 shell node 是 verify/test，是否把结果写入 `verificationStatus`。

### 4.9 ShellPermissions

```ts
interface ShellPermissions {
  runShell: true;
  network?: boolean;
  writeFiles?: boolean;
  gitWrite?: boolean;
  destructiveCommands: "deny" | "ask" | "allow";
  requiresApproval?: boolean;
}
```

安全策略：

- `rm -rf`、`Remove-Item -Recurse`、`del /s`、`git reset --hard` 等默认要求审批。
- `git push`、`git clean -fdx`、`npm publish` 等高风险命令默认要求审批。
- `script` 模式默认比 `argv` 模式更严格。

### 4.10 ShellArtifactConfig

```ts
interface ShellArtifactConfig {
  type: "junit" | "coverage" | "json" | "text" | "patch" | "other";
  path: string;
  required?: boolean;
}
```

示例：

```json
{
  "type": "junit",
  "path": "reports/junit.xml",
  "required": false
}
```

### 4.11 Shell Node 完整示例

PowerShell：

```json
{
  "id": "test_windows",
  "type": "shell",
  "name": "Run tests on Windows",
  "timeoutSec": 600,
  "config": {
    "shell": { "kind": "pwsh" },
    "command": {
      "mode": "argv",
      "command": "npm",
      "args": ["test"]
    },
    "cwd": { "strategy": "nodeWorkspace" },
    "output": {
      "captureStdout": true,
      "captureStderr": true,
      "stripAnsi": true,
      "maxOutputBytes": 200000
    },
    "success": {
      "successExitCodes": [0],
      "markVerificationStatus": true
    },
    "permissions": {
      "runShell": true,
      "network": false,
      "writeFiles": false,
      "destructiveCommands": "deny"
    }
  }
}
```

Git Bash：

```json
{
  "id": "lint_bash",
  "type": "shell",
  "name": "Lint with Git Bash",
  "config": {
    "shell": { "kind": "git-bash" },
    "command": {
      "mode": "script",
      "script": "set -e\nnpm run lint\nnpm run typecheck"
    },
    "cwd": { "strategy": "nodeWorkspace" },
    "success": {
      "successExitCodes": [0],
      "markVerificationStatus": true
    },
    "permissions": {
      "runShell": true,
      "network": false,
      "writeFiles": false,
      "destructiveCommands": "ask",
      "requiresApproval": true
    }
  }
}
```

WSL：

```json
{
  "id": "linux_tests",
  "type": "shell",
  "name": "Run tests in WSL",
  "config": {
    "shell": {
      "kind": "wsl",
      "args": ["-d", "Ubuntu"]
    },
    "command": {
      "mode": "argv",
      "command": "npm",
      "args": ["test"]
    },
    "cwd": { "strategy": "nodeWorkspace" }
  }
}
```

## 5. Zod Schema 组织建议

```ts
export const agentNodeConfigSchema = z.object({
  agentProfileId: z.string().min(1),
  executionMode: z.enum(["oneshot", "interactive"]).default("oneshot"),
  prompt: promptConfigSchema,
  context: agentContextConfigSchema.optional(),
  mcp: mcpConfigSchema.optional(),
  skills: skillConfigSchema.optional(),
  result: agentResultConfigSchema.optional(),
  permissions: agentNodePermissionsSchema.optional(),
  budget: agentBudgetSchema.optional(),
  output: agentOutputConfigSchema.optional(),
  workspace: agentWorkspaceConfigSchema.optional(),
  modelOverride: agentModelOverrideSchema.optional(),
  env: z.array(envVarConfigSchema).optional()
});

export const shellNodeConfigSchema = z.object({
  shell: shellRuntimeConfigSchema,
  command: shellCommandConfigSchema,
  cwd: cwdConfigSchema.optional(),
  env: z.array(envVarConfigSchema).optional(),
  input: shellInputConfigSchema.optional(),
  output: shellOutputConfigSchema.optional(),
  success: shellSuccessPolicySchema.optional(),
  permissions: shellPermissionsSchema.optional(),
  artifacts: z.array(shellArtifactConfigSchema).optional()
});
```

## 6. 静态校验清单

Agent Node：

- `agentProfileId` 存在且格式合法。
- prompt 变量可解析。
- MCP inline server 安全策略通过。
- required skills 可解析。
- Agent result schema 合法且不包含远程 `$ref`。
- required Runtime MCP capability 在 run preflight 可用。
- 并行写工作区时必须 isolated 或 warning。

Shell Node：

- shell kind 与目标平台兼容。
- `argv` 模式 command 不为空。
- `script` 模式默认 requires approval。
- cwd 不逃逸 workspace。
- destructive commands 默认 ask/deny。
- output size 有上限。
- success/fail expression 使用受限表达式，不允许任意 JS。

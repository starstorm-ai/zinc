# Setup Service 技术设计

日期：2026-07-15

## 1. 一句话定位

Setup Service 负责本机 agent runtime 的安装、探测、升级和健康检查。它把“如何准备 Codex/OpenCode 本地运行环境”从 Run Service 和 Agent Runtime Service 中拆出去。

## 2. 职责边界

Setup Service 负责：

- 检测本地是否安装 Codex、OpenCode 等 agent runtime。
- 安装或引导安装本地 agent CLI/server。
- 启动或检查本地 agent server。
- 管理 agent profile 的默认配置。
- 检查版本、能力、登录状态和 server health。
- 给 UI 提供 setup 状态、错误和修复建议。

明确不做：

- 不执行 workflow。
- 不启动具体 agent node session。
- 不读取或写入 run/node 状态。
- 不消费 Runtime MCP structured result。
- 不决定权限审批。
- 不解析 agent 任务输出。

## 3. 依赖关系

Setup Service 可以依赖：

- 本地文件系统。
- 包管理器或 installer。
- agent CLI 的 version/login/status 命令。
- connector 的 `healthCheck(profile)`，例如 Codex 的 `codex --version` 探测。
- StorePort 保存 profile 和 setup 状态。

Setup Service 不被 Workflow Service 依赖。Run Service 不直接安装依赖，只读取已经配置好的 profile。

## 4. 核心接口

```ts
interface SetupService {
  listAgentSetups(): Promise<AgentSetupStatus[]>;
  inspectAgent(kind: AgentRuntimeKind): Promise<AgentSetupStatus>;
  installAgent(kind: AgentRuntimeKind, options?: InstallOptions): Promise<SetupOperation>;
  updateAgent(kind: AgentRuntimeKind): Promise<SetupOperation>;
  startAgentServer(profileId: string): Promise<AgentServerHealth>;
  stopAgentServer(profileId: string): Promise<void>;
  createOrUpdateProfile(input: AgentProfileDraft): Promise<AgentProfile>;
}
```

```ts
interface AgentSetupStatus {
  kind: string;
  installed: boolean;
  version?: string;
  commandPath?: string;
  transport: "stdio" | "websocket" | "custom";
  connectorHealthy: boolean;
  authStatus: "unknown" | "authenticated" | "required" | "failed";
  capabilities: string[];
  issues: SetupIssue[];
}
```

## 5. 安装策略

Codex：

- 检测 Codex CLI，并由 runtime 在执行时启动 `codex app-server --listen stdio://`。
- 如果需要 CLI 或 desktop app support，由 Setup Service 负责提示安装或执行安装步骤。
- 记录 command path、版本、登录状态和 App Server 参数。

OpenCode：

- 检测 OpenCode CLI。
- 如果 OpenCode 没有原生 server，安装或启动 thin server wrapper。
- thin server wrapper 对 Agent Runtime Service 暴露 OpenCode-compatible server API。

安装动作必须可被 UI 明确触发。自动安装需要用户确认。

## 6. Profile 生成

Setup Service 成功检测或安装后，可以生成默认 profile：

```ts
interface AgentProfileDraft {
  type: "codex" | "fake" | "custom";
  runtimeKind: string;
  name: string;
  commandPath: string;
  appServerArgs?: string[];
  defaultModel?: string;
  defaultEnv?: Record<string, string>;
  connectorConfig?: Record<string, unknown>;
}
```

Profile 是 Agent Runtime Service 的输入，不是安装流程本身。

## 7. 状态模型

```ts
type SetupOperationStatus =
  | "queued"
  | "running"
  | "waiting_for_user"
  | "succeeded"
  | "failed"
  | "canceled";

interface SetupOperation {
  id: string;
  kind: AgentRuntimeKind;
  status: SetupOperationStatus;
  startedAt: string;
  endedAt?: string;
  logs: SetupLogEvent[];
  result?: AgentSetupStatus;
  error?: SetupIssue;
}
```

安装过程中的日志和错误只描述 setup，不写入 run event store。

## 8. UI 工作流

建议 UI 提供：

- Agent runtimes 列表。
- 每个 runtime 的 installed/auth/server 状态。
- Install / Update / Start Server / Recheck 按钮。
- Profile 创建和默认 profile 选择。
- 登录缺失时的修复动作。

Run 创建页只展示可用 profile；不可用 profile 提示去 Setup 页面修复。

## 9. 与其他模块的契约

对 Agent Runtime Service：

- 提供可连接的 profile。
- 提供 `runtimeKind`、command/transport 配置和 capabilities。
- 不参与 session 执行。

对 Run Service：

- Run Service 不调用 install/update。
- Run Service 只在开始 run 时校验 profile 是否可用；不可用则 fail fast 或提示 setup required。

对 Workflow Service：

- Workflow DSL 只引用 `agentProfileId`。
- Workflow Service 不校验 agent 是否已安装。

## 10. 测试策略

单元测试：

- path detection。
- version parsing。
- profile generation。
- setup state transitions。
- auth/server health mapping。

集成测试：

- fake installer 成功生成 profile。
- fake installer 失败返回 actionable issue。
- fake server health check。
- Run Service 遇到 unavailable profile 时不会尝试安装。

# `@any-harness/cli` 应用包设计

日期：2026-08-03

状态：目标设计，尚未实现。

## 1. 定位

`cli` 是 `any-harness` 命令行产品入口。它把 SDK 的应用能力转换为适合人类终端、Shell 脚本和 CI 的稳定命令接口。

CLI 与 SDK 必须分开：SDK 是可嵌入的程序 API；CLI 是 SDK 的一个 Adapter。CLI 不能替代 SDK，也不应成为 Desktop 或 MCP 的依赖。

## 2. 依赖

```text
cli → sdk
cli → platform-node
cli → workflow-pro             # 商业发行版可选
cli → execution-engine-pro     # 商业发行版可选
cli → entitlements             # 商业发行版可选
```

禁止其他 package 依赖 CLI。需要复用的逻辑必须进入 SDK 或其他领域包。

## 3. 核心职责

- 命令、参数、环境变量和配置文件解析。
- 使用 `createNodeHarness()` 创建本地运行环境。
- 将命令映射为 `HarnessClient` 方法。
- 人类可读输出与机器可读 JSON 输出。
- 稳定退出码、stderr/stdout 约定。
- 执行 Event 的实时流式展示。
- SIGINT/SIGTERM、取消和资源关闭。
- CLI 版本、帮助、Shell completion。
- 商业发行版的 entitlement 与 Pro 扩展组装。

## 4. 禁止职责

- 实现 Workflow 校验、编译或 Engine 状态机。
- 直接访问 WorkflowRepository、ExecutionStore 或 SQLite 表。
- 复制 SDK DTO，或根据内部数据库结构输出结果。
- 以终端文本作为跨进程协议。
- 将 Authoring MCP Server 塞入 Command Handler。
- CLI 基础包自动扫描和执行工作目录中的未知 npm 插件。
- 为 Pro 功能修改 OSS 命令的基础语义。

## 5. 目录设计

```text
apps/cli/
├── src/
│   ├── bin.ts
│   ├── application/
│   │   ├── create-cli-context.ts
│   │   ├── run-cli.ts
│   │   └── shutdown.ts
│   ├── commands/
│   │   ├── node/
│   │   ├── workflow/
│   │   ├── run/
│   │   ├── capability/
│   │   ├── mcp/
│   │   └── config/
│   ├── config/
│   │   ├── load-config.ts
│   │   ├── schema.ts
│   │   └── paths.ts
│   ├── output/
│   │   ├── formatter.ts
│   │   ├── human-formatter.ts
│   │   ├── json-formatter.ts
│   │   └── execution-reporter.ts
│   ├── errors/
│   │   ├── exit-code.ts
│   │   └── render-error.ts
│   └── composition/
│       ├── create-oss-cli.ts
│       └── create-commercial-cli.ts
├── test/
│   ├── commands/
│   ├── fixtures/
│   └── e2e/
└── package.json
```

## 6. 初始命令面

```text
any-harness node list
any-harness node describe <kind>

any-harness workflow validate <file>
any-harness workflow inspect <file>
any-harness workflow upgrade <file>
any-harness workflow import <file>
any-harness workflow export <workflow-id> [--output <file>]

any-harness run start <workflow-ref> [--input <json-or-file>]
any-harness run status <execution-id>
any-harness run events <execution-id> [--follow]
any-harness run cancel <execution-id>
any-harness run retry <execution-id>

any-harness capability list
any-harness config doctor
any-harness mcp serve
```

命令名面向用户任务，不暴露 Repository、TransitionPlan、Runtime MCP 等内部概念。

`mcp serve` 仅启动 `@any-harness/mcp-server` 的标准入口；MCP 实现本身仍在独立 workspace 中。

## 7. Command Handler 设计

Command Handler 只做适配：

```ts
export interface CliCommand<TArgs> {
  execute(args: TArgs, context: CliContext): Promise<CliResult>;
}

export interface CliContext {
  client: HarnessClient;
  output: OutputWriter;
  signal: AbortSignal;
  cwd: string;
}
```

规则：

- Handler 不自行 new Repository/Engine。
- 每个 Handler 可以用 Fake HarnessClient 做纯单元测试。
- 参数默认值只属于展示/交互时放在 CLI；领域默认值必须来自 Schema/SDK。
- 一个命令调用一个清晰 Use Case；跨步骤操作由 SDK Application Service 保证一致性。
- 不捕获并吞掉 `AbortSignal`。

## 8. 配置模型

配置优先级统一为：

```text
命令行参数
  > ANY_HARNESS_* 环境变量
  > 项目配置 .any-harness/config.json
  > 用户配置
  > 产品默认值
```

配置分类：

- workspace/data 目录。
- 默认输出模式、颜色和日志级别。
- Agent profile 的非敏感引用。
- 是否允许 Shell、网络、发布和远程 transport。
- MCP transport 配置。

Secret 只接受安全环境变量或外部 secret provider，不在 `config show` 和诊断输出中显示。

## 9. 输出协议

### 人类模式

- 默认 stdout 展示结果，stderr 展示诊断和进度。
- TTY 时允许颜色、表格和动态刷新。
- 非 TTY 时禁用动画，保持逐行可读。
- `--quiet` 不改变错误退出码。

### JSON 模式

所有命令支持 `--json`，stdout 只输出一个版本化 JSON value 或 JSON Lines：

```ts
interface CliEnvelope<T> {
  apiVersion: "any-harness.cli/v1";
  ok: boolean;
  data?: T;
  error?: ApiErrorDto;
}
```

约束：

- 日志、进度条和警告只写 stderr。
- `run events --follow --json` 使用 JSON Lines，每行一个稳定 Event DTO。
- 不输出类实例、stack、绝对数据目录或 Secret。
- 新字段只能向后兼容增加；破坏性变更升级 `apiVersion`。

## 10. 退出码

```text
0   成功
1   未分类运行失败
2   参数或配置错误
3   Workflow 校验/编译失败
4   目标资源不存在
5   revision/conflict
6   capability/entitlement 不满足
7   execution 以失败状态结束
8   权限或安全策略拒绝
130 用户中断（SIGINT）
```

退出码与 `ApiError.code` 的映射集中维护并做 snapshot test，Command Handler 不自行选择任意数字。

## 11. 执行与信号处理

`run start` 默认行为需明确：

- 默认等待终态并返回与终态匹配的退出码。
- `--detach` 只返回 `executionId`。
- `--follow` 订阅公开 Execution Event。
- 第一次 SIGINT 请求取消当前操作/Execution。
- 再次 SIGINT 可强制结束 CLI，但仍尝试关闭 Harness。

顶层 `runCli()` 是唯一设置 `process.exitCode` 和 signal listener 的位置。库代码不得调用 `process.exit()`。

## 12. OSS 与商业发行

建议两个发布入口共享相同 Command 定义：

```text
OSS CLI          create-node-harness + OSS extensions
Commercial CLI   create-node-harness + verified Pro extensions
```

- capability discovery 决定帮助信息是否标记某能力可用。
- 调用时 SDK/Pro 再做真正授权，不能只靠隐藏命令。
- OSS tarball、lockfile 和 bundle 必须验证不包含 Pro 包。
- 初期使用静态 Composition Root，不开放任意动态插件加载。

## 13. 可嵌入关系

```text
其他 App 想调用功能 → 使用 @any-harness/sdk
Shell/CI 想调用功能 → 使用 any-harness CLI
Agent 想调用功能     → 使用 MCP Server
```

不要让其他 Node App spawn CLI 来代替 SDK；这会损失类型、取消、事件流和结构化错误能力。

## 14. 测试设计

### 单元测试

- 使用 Fake HarnessClient 测试每个 Command Handler。
- 参数、配置优先级和 secret redaction。
- ApiError 到退出码映射。
- Human/JSON/JSONL formatter golden files。
- TTY、非 TTY、颜色和 quiet 模式。

### 集成测试

- 使用 memory harness 验证 node/workflow/run 全命令链。
- 使用临时 SQLite 验证 `createNodeHarness()` 组合。
- 执行 follow、cancel、retry 和 SIGINT。
- workflow file round-trip。
- capability 缺失与 entitlement 过期。

### E2E

- 从打包后的 `bin` 执行，不直接 import TS Handler。
- 校验 stdout、stderr、退出码和无颜色模式。
- OSS 安装包 dependency audit。
- CLI 启动 MCP Server 的 stdio smoke test。

## 15. 当前代码迁移

当前仓库没有 CLI。迁移时不从 `src/main` 复制领域 Service，而是：

1. 先建立 `sdk` 的 `HarnessClient`。
2. 由 `platform-node` 提供 `createNodeHarness()`。
3. CLI 只实现参数、输出和生命周期。
4. 复用 `@any-harness/testing` fixture 验证与 Desktop 行为一致。

`src/main/runs`、`src/main/workflows`、`src/main/nodes` 中的逻辑必须先迁往相应 library，不能以 CLI helper 名义保留第二份实现。

## 16. 重构顺序

1. 固化 SDK API 和错误模型。
2. 创建 CLI skeleton、配置和输出协议。
3. 实现 `workflow validate`、`node list/describe` 等只读命令。
4. 接入 `run start/status/events/cancel`。
5. 增加信号、关闭和 JSONL 流。
6. 接入 workflow import/export。
7. 增加 `mcp serve` 委托入口。
8. 建立商业 Composition Root。
9. 完成打包和跨平台 E2E。

## 17. 验收标准

- CLI 的业务调用只经过 `HarnessClient`。
- Desktop、CLI、MCP 对相同 Fixture 得到相同领域结果。
- `--json` 可作为稳定自动化协议使用。
- 所有长任务都可取消，关闭后无残留子进程和数据库连接。
- OSS CLI 产物不包含 Pro 包。
- Command Handler 可在不启动真实 Node runtime 时进行单元测试。

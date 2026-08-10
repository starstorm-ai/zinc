# `@any-harness/platform-node`

> 状态：Node.js 默认平台基线已实现。数据库升级、文件 Adapter、workspace isolation 等增强项见 [engineering-backlog.md](../engineering-backlog.md)。

## 1. 定位与命名

`platform-node` 是 Node.js 具体实现的开放聚合包，为 Electron Main、未来 CLI/MCP Server 和 Node.js 嵌入宿主提供 Adapter 与默认组合。

它不直接叫 `platform`，因为实现明确依赖 Node.js：文件、路径、子进程、stdio、loopback HTTP 和 sql.js。未来若出现其他宿主，可以并列提供 `platform-web` 或 `platform-cloud`；平台无关 contract 始终留在领域包和 SDK。

## 2. 依赖

```mermaid
flowchart LR
  PN["platform-node"] --> SDK["sdk"]
  PN --> EE["execution-engine"]
  PN --> WF["workflow"]
  PN --> NS["node-schema"]
  PN --> CORE["core"]
  PN --> NODE["Node.js / sql.js / MCP SDK"]
```

允许依赖 Node.js built-ins、sql.js、AJV、Zod 与 MCP SDK。禁止依赖 Electron、React 和任何 Pro 包。

## 3. 为什么先聚合为一个包

当前以下模块共享一个发布节奏和一个主要消费者，不值得拆成多个 npm 包：

- SQLite Workflow Repository、Execution Store、Agent State Store；
- Shell Process Runner 与 Shell Node Executor；
- Agent Node Executor、Agent Runtime、Codex/Fake Connector；
- execution-scoped Runtime MCP；
- Node VM Expression Evaluator；
- Clock、ID、Wake Scheduler、路径和生命周期资源；
- `createNodeHarness()`。

内部仍维持 ports/adapters 边界；“不拆 npm 包”不等于“所有代码互相引用”。

## 4. 禁止职责

- Workflow/Execution 领域规则。
- React UI、Electron Window/IPC。
- CLI 参数解析或 Authoring MCP tools。
- Pro entitlement、高级控制流和商业分支。
- Project Catalog 产品数据。
- 全局进程单例或 import 时启动资源。

## 5. 当前默认组合

```ts
interface CreateNodeHarnessOptions {
  dataDir: string;
  workspaceRoot: string;
  sqlJsWasmPath?: string;
  dependenciesRoot?: string;
  agentProfiles?: readonly AgentProfile[];
  nodeDefinitions?: readonly NodeDefinition[];
  nodeExecutors?: readonly NodeExecutor[];
}

interface NodeHarness extends HarnessClient {
  readonly platform: {
    readonly agents: AgentRuntimeService;
    readonly shell: ShellRunnerService;
  };
}
```

`createNodeHarness()` 当前：

1. 打开 `{dataDir}/any-harness-v1.sqlite`。
2. 创建 SQLite Workflow/Execution/Agent adapters。
3. 创建默认 Node Definitions。
4. 注册 Agent 与 Shell executors，以及调用者附加的 definitions/executors。
5. 创建 Node VM evaluator、SystemClock、RandomIdGenerator、NodeWakeScheduler。
6. 调用 SDK `createHarness()` 并执行 `recover()`。
7. 返回 `HarnessClient` 加只读 `platform.agents/shell` 诊断入口。

初始化失败会关闭已创建资源。`close()` 由 SDK 统一触发，不能要求宿主逐项释放数据库或子进程。

当前并没有 `workflowExtensions`/`executionExtensions` 参数；待 Extension SPI 完成后再扩展签名。

## 6. 当前 SQLite 模型

`SqliteDatabase` 使用 sql.js，并把数据库文件原子写为临时文件后 rename。所有访问经过进程内串行队列，写入使用 `BEGIN IMMEDIATE` transaction。

当前表：

| 表 | 内容 |
| --- | --- |
| `workspace_meta` | 当前数据库 schema version |
| `workflow_documents` | Workflow Record JSON + status/revision |
| `workflow_publications` | immutable published version JSON |
| `execution_aggregates` | 每个 run 的完整 aggregate JSON + revision/status |
| `platform_agent_state` | Agent profiles/session/events/result 的单 JSON state |

这是一套可运行的 aggregate-oriented 基线，不是已经规范化的最终数据库。后续可以增加 migration runner、索引、细粒度表、备份恢复和多进程锁，但必须保持 Repository/Store contract。

SQL.js WASM 路径由宿主显式提供或从 `dependenciesRoot`/当前工作目录解析；packaged Electron 使用 `process.resourcesPath` 对应资源。

## 7. Workflow 文件边界

当前 `.workflow.json` 的 Project 文件发现与同步由 Desktop 的 `ProjectWorkspaceService` 完成；`platform-node` 尚无通用 Workflow File Adapter。

若 CLI/MCP/第三方 Node App 需要同样能力，应在本包增加可复用 Adapter，职责限定为：

- parse/serialize `WorkflowDocument`；
- 当前支持版本校验/upgrade；
- 临时文件 + rename；
- content hash、外部修改检测和可选 file lock。

Project Catalog、Draft/Published 产品状态和 UI preference 不属于该 Adapter。文件与 Repository 的同步由 SDK Application Use Case 编排，两个 Adapter 不互相调用。

## 8. Shell

```mermaid
flowchart LR
  SNE["ShellNodeExecutor"] --> SRS["ShellRunnerService"]
  SRS --> PROC["Node child_process"]
```

- Executor：校验 resolved input、权限/成功策略，把 process result 映射为 `NodeOutcome`。
- Runner：spawn、stdio event、timeout、cancel、输出截断和活动进程管理。

Runner 不理解 Workflow、Token、Retry 或 Store。Executor 不能直接推进 Execution Aggregate。

当前 Shell cwd 必须在 workspace root 内；process env 经过 Runtime Environment 策略构造。

## 9. Agent Runtime

内部三层：

```text
AgentNodeExecutor
  → Node Input、permissions、result contract、NodeOutcome

Agent Runtime
  → connector/session/timeout/cancel/events/Runtime MCP

Agent Connector
  → Codex App Server 或 Fake provider protocol
```

第三方只想执行自定义节点时，可以直接实现公开 `NodeExecutor`，不必使用内部 Connector SPI。只有 Agent Runtime 有多个生产 Provider、独立消费者或独立版本需求时，才考虑抽包。

详细设计见 [agent-runtime.md](./agent-runtime.md) 和 [runtime-mcp.md](./runtime-mcp.md)。

## 10. 两类 MCP

```text
platform-node/src/agent/runtime-mcp
  → execution-scoped Agent result/evidence

apps/mcp-server
  → 外部 Agent 创建、校验、发布和运行 Workflow
```

Runtime MCP 不暴露 Workflow CRUD；Authoring MCP 不访问 Agent result repository。两者不共享 token、namespace 或 lifecycle。

## 11. 表达式与运行环境

- `NodeVmExpressionEvaluator` 是 `ExpressionEvaluator` 的 Node.js Adapter，当前每次表达式执行使用隔离 VM context 与 50 ms timeout。
- `SystemClock`/`RandomIdGenerator` 实现 `core` ports。
- `NodeWakeScheduler` 提供进程内 wake timer，不等价于 durable scheduler。
- Runtime path/environment helpers 统一处理 cwd、PATH 和子进程环境；不能把宿主完整 environment 无条件转发。

表达式语义见 [expressions.md](../guides/expressions.md)。

## 12. 安全规则

- Workspace 和 artifact path 使用 canonical/real path 检查。
- Runtime MCP bearer token 只保存在内存。
- 日志/Event 不记录 secret、token 或完整 MCP credential config。
- Shell/Agent 子进程必须可 timeout/cancel，并在 close 时回收。
- `platform-node` 不提供绕开 Agent/Shell permissions 的隐藏入口。
- 数据库与 workspace 路径来自宿主配置，不使用 package 安装目录保存用户数据。

## 13. 代码位置

```text
packages/oss/platform-node/src/
  composition/create-node-harness.ts
  persistence/sqlite/
  executors/agent/
  executors/shell/
  agent/
    core/
    connectors/
    runtime-mcp/
  shell/
  environment/
    expression/
    runtime/
  ports.ts
  index.ts
```

依赖方向：composition/facade → use-case/core → ports；SQLite、Codex、Node VM 和 child process 是外层 Adapter。

## 14. 测试策略

当前应保持：

- SQLite Workflow/Execution/Agent persistence integration。
- Execution revision conflict 与进程内序列化写入。
- Shell success/failure/timeout/cancel/output limit。
- Agent Fake/Codex Connector、Runtime MCP、Executor mapping。
- Node VM context、error 和 timeout。
- `createNodeHarness()` 初始化、recover、close 与异常清理。
- 真实 Codex opt-in E2E，默认测试不依赖外部认证。
- packaged app 中 sql.js WASM 与 materialized workspace packages smoke。

未来规范化数据库时，应让 Memory 与 SQLite 跑同一套 Repository/Store conformance suite。

## 15. 何时拆包

满足以下条件之一，再拆 Agent、SQLite、Shell 或 Connector：

- 出现第二个独立宿主消费者；
- 需要独立 SemVer/发布节奏；
- 第三方明确只需安装该模块；
- 依赖体积显著影响不使用者；
- 有多个生产实现，需要公开稳定 SPI。

不能只因目录较大而增加 npm 包。

## 16. 验收标准

- Electron Main、CLI、MCP 和 Node App 可复用同一 `createNodeHarness()`。
- 包不依赖 Electron、React 或 Pro。
- Workflow/Execution 不反向依赖本包类型。
- 数据库、Agent、Shell、VM 的资源能统一关闭。
- 当前行为和目标演进在文档中明确区分。

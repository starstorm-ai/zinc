# Any Harness Monorepo 架构

日期：2026-08-03

状态：Monorepo 基线已实现。功能计划见 [`../roadmap.md`](../roadmap.md)，内部实现事项见 [`../engineering-backlog.md`](../engineering-backlog.md)。

本文是跨包依赖、开源/闭源边界和宿主组合的主架构文档。包内细节以同目录的包文档为准。

## 1. 架构目标

- Node Schema、Workflow、Execution Engine 和嵌入 API 可免费开源。
- 高级 Workflow/Execution 能力以闭源二方 npm 包注册，不污染 OSS。
- Desktop、CLI、MCP 和第三方 App 复用一个 `HarnessClient` 语义。
- Node.js 具体能力集中在 `platform-node`，领域包保持平台无关。
- 最少包数量下仍保持依赖方向、测试边界和发布边界清晰。

## 2. 依赖方向

```mermaid
flowchart TB
    CORE["@any-harness/core"]
    SCHEMA["@any-harness/node-schema"]
    WORKFLOW["@any-harness/workflow"]
    ENGINE["@any-harness/execution-engine"]
    SDK["@any-harness/sdk"]
    PLATFORM["@any-harness/platform-node"]
    TESTING["@any-harness/testing"]

    ENT["@any-harness/entitlements (private)"]
    WPRO["@any-harness/workflow-pro (private)"]
    EPRO["@any-harness/execution-engine-pro (private)"]

    DESKTOP["apps/desktop"]
    CLI["apps/cli"]
    MCP["apps/mcp-server"]

    SCHEMA --> CORE
    WORKFLOW --> SCHEMA
    WORKFLOW --> CORE
    ENGINE --> WORKFLOW
    ENGINE --> SCHEMA
    ENGINE --> CORE
    SDK --> WORKFLOW
    SDK --> ENGINE
    PLATFORM --> SDK
    TESTING --> SDK

    ENT --> CORE
    WPRO --> ENT
    WPRO --> WORKFLOW
    EPRO --> ENT
    EPRO --> ENGINE

    DESKTOP --> PLATFORM
    CLI --> PLATFORM
    MCP --> PLATFORM
```

硬性约束：

- OSS 不依赖 Pro。
- `workflow` 不依赖 `execution-engine`。
- `sdk` 不依赖 Node.js、Electron、SQLite、Agent Connector 或 MCP SDK。
- `platform-node` 实现领域包定义的 Ports，领域包不反向依赖它。
- App 不直接写 Repository/Store，不复制 Workflow 或 Execution 规则。
- 只有 Composition Root 可以同时知道 SDK、平台 Adapter 和可选 Pro 包。

## 3. 当前目录

```text
any-harness/
├── apps/
│   ├── desktop/                 # 已实现 Electron 宿主
│   ├── cli/                     # Placeholder
│   └── mcp-server/              # Placeholder
├── packages/
│   ├── oss/
│   │   ├── core/
│   │   ├── node-schema/
│   │   ├── workflow/
│   │   ├── execution-engine/
│   │   ├── sdk/
│   │   ├── platform-node/
│   │   └── testing/
│   └── pro/
│       ├── entitlements/        # Placeholder
│       ├── workflow-pro/        # Placeholder
│       └── execution-engine-pro/# Placeholder
├── docs/
├── scripts/
├── package.json
├── tsconfig.base.json
└── tsconfig.build.json
```

## 4. Workspace 职责

| Workspace | 状态 | 单一职责 |
|---|---|---|
| [`core`](core.md) | 已实现 | JSON、错误、ID、时钟、Capability 等稳定基础契约 |
| [`node-schema`](node-schema.md) | 基线已实现 | Node Kind、Definition、IO Schema、升级契约 |
| [`workflow`](workflow.md) | 基线已实现 | Document、Operations、Validation、Compilation、Repository Port |
| [`execution-engine`](execution-engine.md) | 基线已实现 | Execution Aggregate、调度、Transition、Executor/Store Ports |
| [`sdk`](sdk.md) | 基线已实现 | `HarnessClient`、Application Use Cases、平台无关组合 |
| [`platform-node`](platform-node.md) | 基线已实现 | SQLite、Agent、Shell、Node VM 和 `createNodeHarness()` |
| [`testing`](testing.md) | 基线已实现 | Memory/Fake/Builder 与可复用回归工具 |
| [`desktop`](desktop.md) | 基线已实现 | Electron Main/Preload/Renderer 和产品 Composition Root |
| [`cli`](cli.md) | Placeholder | 终端 Adapter |
| [`mcp-server`](mcp-server.md) | Placeholder | Workflow Authoring/Execution MCP Adapter |
| [`entitlements`](entitlements.md) | Placeholder | License 到 Capability Snapshot |
| [`workflow-pro`](workflow-pro.md) | Placeholder | 高级 Workflow 扩展 |
| [`execution-engine-pro`](execution-engine-pro.md) | Placeholder | 高级 Execution 扩展 |

## 5. API、SDK、CLI 的关系

`API` 是类型化能力面，`SDK` 是这些 API 的程序化入口和 Application 实现，CLI/MCP/Desktop 是 Adapter。

```mermaid
flowchart LR
    DESKTOP["Desktop IPC"] --> CLIENT["HarnessClient"]
    CLI["CLI commands"] --> CLIENT
    MCP["Authoring MCP"] --> CLIENT
    EMBED["Embedded App"] --> CLIENT
    CLIENT --> WF["Workflow application"]
    CLIENT --> EX["Execution coordinator"]
```

因此：

- 不创建独立、重复业务逻辑的 `api` 包。
- 公共 DTO 从 `@any-harness/sdk/api` 导出。
- CLI 永远不是 SDK 的替代品，也不被 Desktop/MCP 调用。
- 将来出现独立远程协议消费者后，再评估拆出纯 contracts 包。

## 6. Ports 与 Adapter

Port 定义在使用它的包中：

| Port | 定义方 | 当前实现 |
|---|---|---|
| `WorkflowRepository` | `workflow` | SQLite、Memory |
| `ExecutionStore` | `execution-engine` | SQLite、Memory |
| `NodeExecutor` | `execution-engine` | Agent、Shell、Fake/Controllable |
| `ExpressionEvaluator` | `execution-engine` | Node VM |
| `Clock` / `IdGenerator` | `core` | System/Random、Fake/Deterministic |
| `WakeScheduler` | `execution-engine` | Node timer、测试 scheduler |

不建立中央 `idb` 或 `platform-contracts` 包。Adapter 依赖 Port，Port 不知道 Adapter。

## 7. 组合方式

### 7.1 平台无关嵌入

宿主自行提供 Ports：

```ts
const client = createHarness({
  workflowRepository,
  executionStore,
  nodeDefinitions,
  nodeExecutors,
  expressionEvaluator,
  clock,
  idGenerator,
  workspaceRoot,
  wakeScheduler,
});
```

### 7.2 Node.js 默认嵌入

```ts
const client = await createNodeHarness({
  dataDir,
  workspaceRoot,
  sqlJsWasmPath,
});
```

`createNodeHarness()` 组合 SQLite、Agent、Shell、Node VM 和生命周期资源。它不依赖 Electron，可用于 Node App、CLI 和 MCP Server。

### 7.3 Desktop

Electron Main 调用 `createNodeHarness()`，IPC 只做输入校验和 SDK 调用；Renderer 只通过 Preload 白名单访问后端。

## 8. Workflow 到 Execution

```mermaid
sequenceDiagram
    participant Host
    participant SDK
    participant Workflow
    participant Engine
    participant Executor
    participant Store

    Host->>SDK: workflows.apply / validate
    SDK->>Workflow: operations + expectedRevision
    Workflow->>Store: save draft
    Host->>SDK: executions.start
    SDK->>Workflow: getRunnableVersion
    Workflow-->>Engine: immutable CompiledWorkflow
    Engine->>Store: create ExecutionSnapshot
    Engine->>Executor: execute typed Node Input
    Executor-->>Engine: NodeOutcome + runtime events
    Engine->>Store: atomic aggregate transitions
```

详细数据语义见 [`dataflow.md`](dataflow.md)。

## 9. OSS 与 Pro

公开 `node-schema` 可以声明高级 Node Kind；Compiler 将它们转成 `requiredCapabilities`。没有对应实现时，Publish/Start 返回 `CAPABILITY_NOT_AVAILABLE`。

目标扩展方式：

```text
WorkflowExtension
  → validation rules / compiler passes / capabilities

ExecutionExtension
  → control handlers / recovery / workspace / scheduling capabilities
```

当前 Extension SPI 尚未完成，Pro 包保持 Placeholder。首次开源发布前必须完成：

- manifest 和 API version 校验；
- requires/provides 与重复注册检查；
- entitlement 激活；
- OSS tarball/依赖/源码历史隔离检查。

## 10. 两类 MCP

- `apps/mcp-server`：外部 Agent 作为调用者创建、编辑和运行 Workflow。
- `platform-node/agent/runtime-mcp`：正在执行的 Agent 向所属 Attempt 提交结果和 evidence。

两者不能共享 token、tool namespace、生命周期或 Repository。

## 11. 可靠性边界

- Workflow 写入使用 `expectedRevision`。
- Published `CompiledWorkflow` 不可变，并用 `contentHash` 去重。
- Execution 以单 Aggregate 原子提交；Coordinator 对同一 Run 保持单写队列。
- Store revision 是跨实例和异常写入保护，不是正常并发控制手段。
- Executor 不直接推进 Run、创建 Token 或写 Store。
- Agent 业务结果、进程状态和 Trace 分开保存。
- 当前 OSS recovery 会取消进程重启前遗留的 active Run；durable resume 属于后续/Pro。

## 12. 命名约定

- Node Kind 使用 `namespace:name`，例如 `any-harness:agent`。
- 持久化节点版本叫 `kindVersion`。
- Workflow 文档版本叫 `schemaVersion`，当前为数字 `1`。
- 单次节点执行叫 `NodeAttempt`；UI 聚合投影叫 `NodeRunSummary`。
- 时间字段使用 ISO timestamp，时长字段统一 `*Ms`。
- Node.js 实现叫 `platform-node`；只有真正平台无关的包才可使用无后缀名称。

## 13. 架构完成条件

- package manifests 与本文依赖方向一致。
- OSS 构建和发布不需要 Pro 包。
- SDK + Memory、SDK + Node 平台运行同一核心回归。
- Desktop/CLI/MCP 只通过 `HarnessClient` 进入业务层。
- 未实现能力显式失败，不保留旧代码兼容分支。
- 所有公开 Package Export 和关键 Adapter 有 contract/integration tests。

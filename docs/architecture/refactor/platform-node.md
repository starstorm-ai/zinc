# `@any-harness/platform-node` 包设计

日期：2026-08-03

状态：已完成迁移基线；后续项见 [`todo.md`](./todo.md)。

## 1. 定位

`platform-node` 是 Node.js 平台具体实现的开放聚合包，为 CLI、MCP Server、Electron Main 和 Node.js 嵌入宿主提供“开箱可用”的适配器集合与默认组合。

它不是新的领域层。Workflow、Execution Engine 和 SDK 定义 Ports；`platform-node` 实现这些 Ports。

## 2. 命名

不使用 `platform`，因为本包直接依赖 Node.js 能力，并非平台无关。未来可以新增：

```text
platform-node
platform-web
platform-cloud
```

如果实际发布时需要避免与 Workflow Node 混淆，可改为 `platform-nodejs`，但本文统一使用 `platform-node`。

## 3. 依赖

```text
platform-node → sdk
platform-node → execution-engine
platform-node → workflow
platform-node → node-schema
platform-node → core
```

允许依赖 Node.js built-ins、sql.js/SQLite、MCP SDK 等平台库。禁止依赖 Electron、React 和 Pro 包。

## 4. 聚合职责

初期聚合以下模块，不分别发布 npm 包：

- SQLite WorkflowRepository。
- SQLite ExecutionStore。
- Workflow `.workflow.json` 文件导入导出。
- Node.js Clock/IdGenerator。
- Shell Process Runner 和 Shell NodeExecutor。
- Agent NodeExecutor。
- Provider-neutral Agent Runtime。
- Codex App Server Connector。
- execution-scoped Runtime MCP Result Channel。
- Node 环境、路径、取消和资源生命周期。

## 5. 禁止职责

- Workflow/Engine 领域规则。
- React UI。
- Electron Window/IPC。
- CLI 参数解析。
- Workflow Authoring MCP Tools。
- Pro entitlement 和高级行为。
- 全局进程单例 Registry。

## 6. 目录设计

```text
packages/oss/platform-node/
├── src/
│   ├── composition/
│   │   ├── create-node-harness.ts
│   │   └── node-platform-options.ts
│   ├── persistence/
│   │   ├── sqlite/
│   │   │   ├── database.ts
│   │   │   ├── migrations.ts
│   │   │   ├── workflow-repository.ts
│   │   │   ├── execution-store.ts
│   │   │   └── agent-runtime-repository.ts
│   │   └── workflow-file/
│   │       ├── reader.ts
│   │       ├── writer.ts
│   │       └── file-lock.ts
│   ├── executors/
│   │   ├── shell/
│   │   └── agent/
│   ├── agent/
│   │   ├── runtime/
│   │   ├── connectors/codex/
│   │   └── result-channel/runtime-mcp/
│   ├── environment/
│   ├── workspace/
│   ├── lifecycle/
│   └── index.ts
└── test/
```

内部 persistence、agent、shell 模块不得通过对方内部文件交叉访问，只能依赖公开 Port/Interface，为未来拆包保留边界。

## 7. 默认组合

```ts
export interface CreateNodeHarnessOptions {
  dataDir: string;
  workspaceRoot: string;
  workflowDirectory?: string;
  agentProfiles?: readonly AgentProfileInput[];
  workflowExtensions?: readonly WorkflowExtension[];
  executionExtensions?: readonly ExecutionExtension[];
  logger?: PlatformLogger;
}

export async function createNodeHarness(
  options: CreateNodeHarnessOptions
): Promise<HarnessClient>;
```

默认组合：

```text
SqliteWorkflowRepository
SqliteExecutionStore
WorkflowFileAdapter（可选）
SystemClock
NodeIdGenerator
ShellNodeExecutor
AgentNodeExecutor
CodexAgentConnector
RuntimeMcpResultChannel
```

`createNodeHarness` 只组合 OSS 默认能力。Pro Extension 由 Desktop/Commercial CLI Composition Root 传入。

## 8. SQLite 设计

目标从当前全量 `HarnessStoreShape` 迁为增量 Repository：

```text
SQLite Database
├── workflow documents/revisions
├── execution aggregate records
├── execution events
├── packets/state/tokens/scopes
└── agent runtime records
```

要求：

- 一个 TransitionPlan 在单个 DB 事务内提交。
- 使用 aggregate revision 做乐观并发。
- Repository 不返回内部可变数组。
- 表 migration 独立版本化。
- 迁移失败不覆盖旧数据库。
- 数据导出前关闭或 checkpoint。

`sql.js` 是否继续使用属于 Adapter 实现决策，不影响 Port。未来可以替换原生 SQLite。

## 9. Workflow File Adapter

目标文件扩展名：`.workflow.json`。

职责：

- Parse/serialize `WorkflowDocument`。
- Workflow/Node Schema upgrade。
- 原子临时文件 + rename。
- 可选 file lock。
- content hash 和 external modification 检测。

不负责：

- Project Registry。
- Draft/Published 产品状态。
- 运行数据。
- UI Layout 以外的 Desktop 状态。

文件与 DB 的同步由 SDK Application Use Case 编排，Adapter 不互相调用。

## 10. Shell 模块

拆为：

```text
ShellNodeExecutor
  → 命令策略、Input/Outcome 映射、审批结果

ProcessRunner
  → spawn、stdio、timeout、kill process tree、输出截断
```

ShellNodeExecutor 实现 execution-engine 的 `NodeExecutor`。ProcessRunner 不理解 Workflow、Token 或 Retry。

权限策略由 Node Input/Caller Context/Execution Policy 计算，不允许 App 通过字符串约定跳过。

## 11. Agent Runtime 聚合

初期不拆独立 npm 包，但内部维持三层：

```text
AgentNodeExecutor
  → 将 Node Input 和 Result Policy 映射为 NodeOutcome

AgentRuntime
  → Connector 选择、Session、Timeout、Cancel、Event、Result Binding

AgentConnector
  → Codex App Server 等 Provider 协议
```

AgentConnector 接口只在 `platform-node/agent` 子模块内使用。第三方可以直接实现公开 `NodeExecutor`，不必依赖 Connector SPI。

当 Connector 出现独立消费者和多个生产实现后，再提取 `agent-runtime` 包。

## 12. 两类 MCP 必须分开

```text
platform-node/agent/result-channel/runtime-mcp
  → execution-scoped Agent structured result 提交

apps/mcp-server
  → Agent 创建/校验/运行 Workflow 的公开入口
```

Runtime MCP 不暴露 Workflow CRUD；Authoring MCP 不直接访问 Agent Result Repository。

## 13. Agent Runtime Persistence

Agent Session、Message、Tool Call、MCP Call、Server Request 和 Result Evidence 可以继续保存在同一 SQLite Database，但使用专用 Repository 接口。

Execution Engine 只接收最终 `NodeOutcome` 和公开观察事件，不依赖 Agent 表结构。

## 14. 环境和安全

- 默认环境变量采用 allowlist/denylist 清洗。
- 日志和公共 Event 不记录 Secret、Bearer Token、完整 MCP config。
- Workspace Root 使用 canonical path 校验。
- Artifact path 必须位于允许 Root。
- Shell `cwd` 和 Agent `cwd` 不能逃逸 Workspace Policy。
- 子进程关闭必须有 timeout 和强制回收兜底。
- Runtime MCP capability token 只保存在内存，不持久化。

## 15. 生命周期

```text
createNodeHarness
→ open/migrate SQLite
→ initialize repositories
→ initialize agent runtime
→ create SDK Harness
→ recover runs
→ ready

close
→ stop accepting commands
→ cancel/drain runs
→ close agent sessions/runtime MCP
→ stop shell processes
→ flush/close database
```

关闭流程必须幂等。

## 16. 当前代码迁移

| 当前目录 | 目标模块 |
|---|---|
| `src/main/store/json-store.ts` | `persistence/sqlite` |
| `src/main/projects/project-workspace-service.ts` | `persistence/workflow-file` + Desktop Project Catalog |
| `src/main/nodes/shell/*` | `executors/shell` |
| `src/main/shell/*` | `executors/shell/process-runner` |
| `src/main/nodes/agent/*` | `executors/agent` |
| `src/main/agents/core/*` | `agent/runtime` |
| `src/main/agents/connectors/codex/*` | `agent/connectors/codex` |
| `src/main/agents/runtime-mcp/*` | `agent/result-channel/runtime-mcp` |
| `src/main/util/runtime-*` | `environment` |
| `src/main/git/*` | `workspace` 或 Desktop；最终由 WorkspaceProvider 决定 |

## 17. 测试

- SQLite WorkflowRepository Conformance。
- SQLite ExecutionStore Conformance。
- Migration fixture 和旧 DB compatibility。
- 原子 commit/crash simulation。
- Workflow file round-trip/rename/conflict。
- Shell ProcessRunner timeout/cancel/output limit。
- NodeExecutor Conformance。
- Agent Runtime Fake Connector 集成测试。
- Codex E2E opt-in 测试。
- Runtime MCP idempotency/security/path 测试。
- create/close 多次调用和异常关闭。

## 18. 何时拆包

满足任一条件再从 `platform-node` 拆独立 npm 包：

- 模块有第二个独立宿主消费者。
- 模块需要独立 SemVer/发布节奏。
- 第三方必须只安装该模块。
- 模块依赖体积明显影响不使用者。
- 出现两个以上生产实现，需要公开 SPI。

## 19. 验收标准

- Desktop、CLI、MCP 可复用同一个 `createNodeHarness()`。
- platform-node 不包含 Electron/React/Pro。
- SQLite、Agent、Shell 内部边界可通过 dependency test 检查。
- Engine 不反向依赖任何 platform-node 类型。
- 当前 Agent/Shell Integration Tests 在新 Adapter 下通过。
- 关闭 App 后没有孤立子进程或开放 Runtime MCP listener。

## 20. 重构顺序

1. 建立目录但保留当前 Service Adapter。
2. 先迁移 Clock/Id/Environment 默认实现。
3. 将 JsonStore 包装为旧 WorkflowRepository/ExecutionStore Adapter。
4. 迁移 Shell 模块。
5. 迁移 Agent Runtime/Codex/Runtime MCP。
6. 实现增量 SQLite Repository。
7. 迁移 Workflow File。
8. 提供 `createNodeHarness()`。
9. Desktop/CLI/MCP 切换默认组合。
10. 删除旧 Main 层具体 Service 初始化。

# Any Harness 目标 Monorepo 架构

日期：2026-08-03

状态：**Monorepo 迁移基线已实现；未完成设计见 [`todo.md`](./todo.md)**。

本文描述 Any Harness 从单应用代码库演进为“开源内核 + 闭源 Pro 扩展 + 多宿主入口”的目标 Monorepo 结构。包目录和基础运行链路已经按本文落盘；更深入的 SPI、Pro 和多宿主能力以 [`todo.md`](./todo.md) 为准。

以下旧专题文档仍可作为业务语义背景，但不再代表代码目录：

- [`workflow-dataflow.md`](../workflow-dataflow.md)：当前 Workflow `0.3` 与运行时设计。
- [`agent-runtime-service.md`](../agent-runtime-service.md)：当前 Agent Runtime 与 Codex Connector。
- [`runtime-mcp-result.md`](../runtime-mcp-result.md)：当前 execution-scoped Runtime MCP 结果协议。
- [`workflow-ui-design.md`](../workflow-ui-design.md)：当前 Desktop Workflow UI。

本文用于后续重构、包拆分、开源发布、Pro 隔离以及 CLI/MCP/Desktop 集成时的统一依据。

---

## 1. 目标

目标架构需要同时支持：

1. 将 Node Schema、Workflow 和 Execution Engine 作为免费开源能力发布。
2. 将 Workflow 和 Execution Engine 的高级能力放入闭源商业 npm 包。
3. 确保开源包不依赖闭源包，且不会通过构建产物意外携带闭源实现。
4. 允许第三方 App 在不依赖 Electron 的情况下嵌入 Workflow 和 Execution Engine。
5. 同一套应用能力可以被 SDK、CLI、MCP Server 和 Desktop IPC 复用。
6. 支持 Agent 通过 MCP 创建、修改、校验、发布和运行 Workflow。
7. 保持核心执行逻辑确定、可回放、可做集成测试和回归测试。
8. 初期尽量减少 npm 包数量；只有出现独立消费者或独立版本需求时才继续拆包。

## 2. 非目标

本轮架构设计不要求：

- 立即实现远程 HTTP Server。
- 立即支持浏览器执行环境。
- 立即拆出独立的 Agent Runtime、Codex Connector、SQLite、Shell npm 包。
- 立即发布 React UI 组件库。
- 立即迁移现有 Workflow `0.3` 数据。
- 通过技术手段阻止第三方根据开放 Schema 和 SPI 重新实现 Pro 语义。

商业边界由闭源实现、分发许可、官方质量、支持和高级运行能力构成，而不是依赖循环、混淆代码或在 OSS 中散布 `isPro` 分支。

---

## 3. 核心设计原则

### 3.1 依赖方向

所有依赖必须指向更稳定、更抽象的包：

```mermaid
flowchart TB
    CORE["@any-harness/core"]
    SCHEMA["@any-harness/node-schema"]
    WORKFLOW["@any-harness/workflow"]
    ENGINE["@any-harness/execution-engine"]
    SDK["@any-harness/sdk"]
    PLATFORM["@any-harness/platform-node"]
    TESTING["@any-harness/testing"]

    WPRO["@any-harness/workflow-pro"]
    EPRO["@any-harness/execution-engine-pro"]
    ENT["@any-harness/entitlements"]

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
    TESTING --> WORKFLOW
    TESTING --> ENGINE

    WPRO --> WORKFLOW
    WPRO --> SCHEMA
    WPRO --> ENT
    EPRO --> ENGINE
    EPRO --> WORKFLOW
    EPRO --> ENT

    DESKTOP --> SDK
    DESKTOP --> PLATFORM
    DESKTOP --> WPRO
    DESKTOP --> EPRO
    CLI --> SDK
    CLI --> PLATFORM
    MCP --> SDK
    MCP --> PLATFORM
```

硬性规则：

- OSS 包不得依赖 Pro 包。
- `workflow` 不得依赖 `execution-engine`。
- `execution-engine` 只消费编译完成的 Workflow，不负责 Workflow 编辑和持久化。
- `sdk` 不得依赖 Node.js、Electron、SQLite、Codex、Shell 或文件系统实现。
- `platform-node` 实现 OSS 包定义的 Ports；OSS 内核不反向依赖 `platform-node`。
- UI、CLI、MCP 和 Desktop IPC 不得直接修改 Store 或 Engine 内部记录。
- 只有 App Composition Root 可以同时知道 SDK、平台实现和 Pro 包。

### 3.2 Ports 定义在使用方

不创建含义模糊的中央 `idb`、`database-interface` 或 `platform-contracts` 包。

Ports 应定义在使用它们的领域包中：

```text
workflow
  └── WorkflowRepository

execution-engine
  ├── ExecutionStore
  ├── NodeExecutor
  ├── EventPublisher
  └── WorkspaceProvider（需要时）

sdk
  └── HarnessClient
```

具体 SQLite、文件、Shell、Agent 等实现放入 `platform-node`。

### 3.3 Pro 使用扩展注册，不使用条件分支

禁止在 OSS 业务逻辑中散布：

```ts
if (isPro) {
  // proprietary behavior
}
```

Pro 应通过公开的 `WorkflowExtension`、`ExecutionExtension`、Capability 和 Registry 注册。

---

## 4. 推荐 Monorepo 目录

```text
any-harness/
├── apps/
│   ├── desktop/                         # Electron 产品
│   │   ├── src/main/
│   │   ├── src/preload/
│   │   └── src/renderer/
│   ├── cli/                             # any-harness 命令行
│   └── mcp-server/                      # Workflow Authoring/Execution MCP
│
├── packages/
│   ├── oss/
│   │   ├── core/
│   │   ├── node-schema/
│   │   ├── workflow/
│   │   ├── execution-engine/
│   │   ├── sdk/
│   │   ├── platform-node/
│   │   └── testing/
│   │
│   └── pro/
│       ├── workflow-pro/
│       ├── execution-engine-pro/
│       └── entitlements/
│
├── fixtures/
│   ├── workflows/
│   ├── compiled-workflows/
│   ├── commands/
│   ├── execution-traces/
│   └── compatibility/
│
├── tooling/
│   ├── architecture-tests/
│   ├── package-boundaries/
│   └── release/
│
├── package.json
├── pnpm-workspace.yaml
└── tsconfig.base.json
```

目标初始规模：

- 7 个 OSS library 包。
- 3 个闭源 library 包。
- 3 个 App 入口。

`apps/*` 可以拥有自己的 `package.json` 和可执行入口，但不作为领域库维护公共 API。

### 4.1 包级设计文档索引

以下文档分别定义每个 workspace 的职责、代码结构、公共接口、依赖禁区、现有代码迁移、测试策略和验收标准。

OSS libraries：

- [`@any-harness/core`](core.md)
- [`@any-harness/node-schema`](node-schema.md)
- [`@any-harness/workflow`](workflow.md)
- [`@any-harness/execution-engine`](execution-engine.md)
- [`@any-harness/sdk`](sdk.md)
- [`@any-harness/platform-node`](platform-node.md)
- [`@any-harness/testing`](testing.md)

Private Pro libraries：

- [`@any-harness/workflow-pro`](workflow-pro.md)
- [`@any-harness/execution-engine-pro`](execution-engine-pro.md)
- [`@any-harness/entitlements`](entitlements.md)

App workspaces：

- [`@any-harness/desktop`](desktop.md)
- [`@any-harness/cli`](cli.md)
- [`@any-harness/mcp-server`](mcp-server.md)

---

## 5. OSS 包职责

## 5.1 `@any-harness/core`

### 职责

只包含多个领域包共同需要、且没有 Workflow/Execution/Agent 领域含义的稳定基础：

- `JsonValue`。
- 品牌 ID 基础工具。
- `DomainError` 和稳定错误结构。
- `Clock`。
- `IdGenerator`。
- `CapabilityId`。
- `ExtensionManifest`。

建议结构：

```text
core/src/
├── json.ts
├── ids.ts
├── errors.ts
├── clock.ts
├── id-generator.ts
├── capabilities.ts
└── extensions.ts
```

### 禁止内容

- `WorkflowDocument`、`WorkflowNode`。
- `ExecutionRun`、`NodeAttempt`。
- Agent Session、Codex 类型。
- 数据库表结构。
- Electron IPC DTO。
- React View Model。
- Pro entitlement 判断。
- 通用工具函数大杂烩。

`core` 必须保持小而稳定，不能成为新的 `shared/types.ts`。

## 5.2 `@any-harness/node-schema`

### 职责

- `NodeDefinition`。
- `WorkflowNodeSpec` 中与节点类型相关的稳定契约。
- Node Config/Input/Output JSON Schema。
- Outlet 定义。
- Node Definition Registry。
- 节点 `kindVersion` upgrade。
- 节点所需 Capability 声明。
- 内置节点 Schema。

建议结构：

```text
node-schema/src/
├── model/
│   ├── node-definition.ts
│   ├── node-spec.ts
│   ├── node-io.ts
│   └── outlet.ts
├── registry/
├── schema/
├── upgrades/
└── builtins/
    ├── agent.ts
    ├── shell.ts
    ├── if.ts
    ├── parallel.ts
    ├── join.ts
    ├── loop.ts
    └── approval.ts
```

节点持久化标识不再使用封闭 union，改为稳定命名空间和独立版本：

```ts
interface WorkflowNodeSpec {
  id: NodeId;
  kind: string;        // 例如 any-harness:agent
  kindVersion: number;
  config: JsonValue;
  io: NodeIoContract;
}
```

### 开源与 Pro

即使某些节点执行能力属于 Pro，也建议开放：

- 持久化 Schema。
- `kind` / `kindVersion`。
- Input/Output Schema。
- Outlet。
- Capability 标识。
- 文件版本 upgrade 规则。

闭源部分是高级语义验证、Compiler Pass、Control Handler、Scheduling/Recovery 实现和高级 UI。

## 5.3 `@any-harness/workflow`

### 职责

- Portable `WorkflowDocument`。
- `WorkflowDefinition`。
- 与执行语义分离的 `WorkflowLayout`。
- Workflow Operations。
- 规范化和版本升级。
- 静态验证。
- Workflow Compiler。
- `CompiledWorkflow`。
- Capability 收集。
- `WorkflowRepository` Port。
- `WorkflowExtension` SPI。

建议结构：

```text
workflow/src/
├── model/
│   ├── workflow-document.ts
│   ├── workflow-definition.ts
│   ├── workflow-layout.ts
│   └── workflow-revision.ts
├── authoring/
├── validation/
├── compiler/
├── upgrades/
├── repositories/
└── extensions/
```

目标数据模型：

```ts
interface WorkflowDocument {
  schemaVersion: number;
  definition: WorkflowDefinition;
  layout?: WorkflowLayout;
  metadata?: WorkflowMetadata;
}

interface WorkflowDefinition {
  id: WorkflowId;
  revision: number;
  nodes: WorkflowNodeSpec[];
  edges: WorkflowEdgeSpec[];
  state?: WorkflowStateSpec;
  settings: WorkflowSettings;
}
```

以下内容不得进入可执行 Definition：

- 节点 `x/y`。
- `projectId`。
- `filePath`。
- Draft/Published/Archived 产品状态。
- UI 展开、选择、颜色等状态。
- Desktop 项目目录。

Compiler 输出应包含：

```ts
interface CompiledWorkflow {
  workflowId: WorkflowId;
  revision: number;
  contentHash: string;
  nodes: CompiledNode[];
  edges: CompiledEdge[];
  requiredCapabilities: CapabilityId[];
}
```

## 5.4 `@any-harness/execution-engine`

### 职责

- Headless 执行引擎。
- Execution Command。
- Execution Event。
- Pure Planner/Reducer。
- 状态迁移。
- Activation Token、Packet、Scope、State Snapshot。
- Retry、Timeout、Cancel、Wait 等基础执行语义。
- NodeExecutor SPI 和 Registry。
- ControlNodeHandler SPI。
- ExecutionStore Port。
- Effect 描述和 Effect Runner 契约。
- `ExecutionExtension` SPI。

建议结构：

```text
execution-engine/src/
├── model/
│   ├── execution-run.ts
│   ├── node-attempt.ts
│   ├── activation-token.ts
│   ├── execution-scope.ts
│   ├── data-packet.ts
│   └── state-snapshot.ts
├── commands/
├── events/
├── planner/
├── coordinator/
├── transitions/
├── effects/
├── executors/
├── control-handlers/
├── stores/
└── extensions/
```

目标执行链路：

```mermaid
flowchart LR
    CMD["ExecutionCommand"] --> COORD["ExecutionCoordinator"]
    COORD --> LOAD["Load ExecutionSnapshot"]
    LOAD --> PLAN["Pure ExecutionPlanner"]
    PLAN --> TP["TransitionPlan"]
    TP --> COMMIT["ExecutionStore.commit"]
    COMMIT --> EFFECTS["EffectRunner"]
    EFFECTS --> EXEC["NodeExecutor"]
    EXEC --> OUTCOME["Typed NodeOutcome"]
    OUTCOME --> CMD2["CompleteAttempt Command"]
```

`TransitionPlan` 应显式包含：

- Domain Events。
- Record Mutations。
- 待执行 Effects。
- 下一次唤醒时间。
- Expected Revision。

Engine 不得直接依赖：

- Electron。
- React。
- Node.js `fs` / `child_process`。
- SQLite。
- Codex。
- MCP Server SDK。

## 5.5 `@any-harness/sdk`

### 决策

初期不单独创建 `@any-harness/api` 或 `@any-harness/contracts` 包。API 契约通过 SDK 子路径导出，以减少包数量：

```ts
import type { HarnessClient } from "@any-harness/sdk/api";
import { createHarness } from "@any-harness/sdk";
```

建议 exports：

```json
{
  "exports": {
    ".": "./dist/index.js",
    "./api": "./dist/api/index.js",
    "./extensions": "./dist/extensions/index.js"
  }
}
```

当 Remote Client、Web Client 或多个独立 UI 包出现后，再考虑将 `/api` 提取为 `@any-harness/contracts`。

### 职责

- `HarnessClient`。
- Workflow/Execution/Node Commands 和 Queries。
- 稳定 DTO、Event、Error Code。
- Application Use Cases。
- 调用上下文与授权入口。
- Extension Registry。
- `createHarness()`。
- 进程内嵌入和生命周期管理。

建议结构：

```text
sdk/src/
├── api/
│   ├── harness-client.ts
│   ├── workflow-api.ts
│   ├── execution-api.ts
│   ├── node-api.ts
│   ├── events.ts
│   └── errors.ts
├── application/
│   ├── workflow-use-cases.ts
│   ├── execution-use-cases.ts
│   ├── node-use-cases.ts
│   └── caller-context.ts
├── composition/
│   ├── create-harness.ts
│   ├── harness-builder.ts
│   └── extension-registry.ts
└── index.ts
```

目标 API：

```ts
interface HarnessClient {
  nodes: NodeCommands & NodeQueries;
  workflows: WorkflowCommands & WorkflowQueries;
  executions: ExecutionCommands & ExecutionQueries;
  subscribe(listener: HarnessEventListener): Unsubscribe;
}
```

### 禁止内容

- CLI 参数解析和终端格式化。
- MCP Server 生命周期。
- Electron IPC。
- SQLite、文件系统、Shell、Codex。
- Repository/Engine 内部可变对象。

## 5.6 `@any-harness/platform-node`

### 命名

该包包含 Node.js 平台具体实现，因此命名为 `platform-node`，不使用含义过宽的 `platform`。

未来可以与以下包对称：

```text
@any-harness/platform-node
@any-harness/platform-web
@any-harness/platform-cloud
```

如果担心 `node` 与 Workflow Node 混淆，可备选 `@any-harness/platform-nodejs`。当前首选仍为 `@any-harness/platform-node`。

### 聚合范围

为减少初期包数量，以下实现先作为 `platform-node` 的内部模块，不单独发布：

- SQLite Workflow Repository。
- SQLite Execution Store。
- Workflow 文件导入导出。
- Shell Process Runner。
- Shell NodeExecutor。
- Agent NodeExecutor。
- Provider-neutral Agent Runtime。
- Codex App Server Connector。
- execution-scoped Runtime MCP Result Channel。
- Node.js 环境变量、路径、进程和取消逻辑。

建议结构：

```text
platform-node/src/
├── composition/
│   └── create-node-harness.ts
├── persistence/
│   ├── sqlite/
│   └── workflow-file/
├── executors/
│   ├── shell/
│   └── agent/
├── agent/
│   ├── runtime/
│   ├── connectors/codex/
│   └── result-channel/runtime-mcp/
├── environment/
├── workspace/
└── index.ts
```

主要公开入口：

```ts
const client = await createNodeHarness({
  dataDir,
  workspaceRoot,
  extensions
});
```

### 何时再拆 Agent Runtime

只有满足以下条件之一时，再考虑拆为独立包：

- 第三方需要独立实现 Agent Connector。
- Agent Runtime 被非 Node.js 平台复用。
- Codex Connector 需要独立发布周期。
- 出现多个生产 Connector，例如远程 Agent Service、Claude 或 Gemini。
- Shell、Agent 或 Persistence 有独立安装需求。

在拆包前，`platform-node` 内部目录必须遵守未来可拆边界，不允许 persistence、agent、shell 相互读取内部状态。

## 5.7 `@any-harness/testing`

### 职责

- Fake Clock。
- Deterministic IdGenerator。
- Memory WorkflowRepository。
- Memory ExecutionStore。
- Deterministic NodeExecutor。
- Workflow Builder 和 Fixtures。
- 公共 Conformance Suites。

建议结构：

```text
testing/src/
├── clocks/
├── ids/
├── stores/
├── executors/
├── fixtures/
├── workflow-builder.ts
└── conformance/
```

公共 Conformance API 示例：

```ts
runWorkflowRepositoryContract(factory);
runExecutionStoreContract(factory);
runNodeExecutorContract(factory);
runWorkflowExtensionContract(factory);
runExecutionExtensionContract(factory);
```

Memory Store 初期放在 `testing`，不单独创建 `storage-memory` 包。只有出现生产环境纯内存使用需求时才提升为正式 Adapter。

---

## 6. 闭源 Pro 包职责

## 6.1 `@any-harness/workflow-pro`

建议承载：

- Subflow。
- Workflow Template。
- Environment Overlay。
- Policy Pack。
- 高级兼容性和 Schema 演进分析。
- 高级 Validation Rules。
- 高级 Compiler Pass。
- 企业治理和发布策略。

依赖：

```text
core
node-schema
workflow
entitlements
```

不依赖 `execution-engine-pro`。Workflow Compiler 只输出 `requiredCapabilities`。

## 6.2 `@any-harness/execution-engine-pro`

推荐商业能力边界可包括：

- Parallel/Join。
- Loop 高级控制区。
- 企业 Approval/Human-in-the-loop。
- Durable Resume 和高级 Recovery。
- Checkpoint。
- Workspace 隔离。
- 运行配额和高级调度策略。
- 分布式 Worker/Queue。

最终哪些控制节点属于 OSS、哪些属于 Pro，需要在首次公开发布前明确。

依赖：

```text
core
node-schema
workflow
execution-engine
entitlements
```

## 6.3 `@any-harness/entitlements`

负责：

- `EntitlementProvider`。
- 签名 License 校验。
- 离线 License。
- Product/Feature/Version/Expiry 判断。
- 将商业授权转换为公开 Capability。

不得包含 Workflow 或 Execution 业务实现。

OSS Engine 只理解 Capability，不理解订单、用户账号、Stripe 或 License Server。

Pro 装配只能发生在 Composition Root：

```ts
const extensions = [coreWorkflowExtension, coreExecutionExtension];

if (entitlements.has("workflow.pro")) {
  extensions.push(createWorkflowProExtension({ entitlements }));
}

if (entitlements.has("execution.pro")) {
  extensions.push(createExecutionEngineProExtension({ entitlements }));
}
```

---

## 7. App 入口

## 7.1 `apps/desktop`

包含：

- Electron Main。
- Preload。
- Renderer。
- 安全 IPC。
- Desktop Composition Root。
- 项目目录和产品配置。
- OSS/Pro 最终装配。

初期不单独拆 `ui-react` 和 `desktop-rpc` npm 包，以避免包数量膨胀；但内部目录需要保持边界。

Renderer 只能通过 `HarnessClient` 或等价的 IPC Client 访问业务能力，不能直接依赖 SQLite 或 Execution Engine 内部记录。

## 7.2 `apps/cli`

CLI 是独立入站适配器，不与 SDK 合并。

职责：

- argv 解析。
- 配置文件和环境加载。
- stdin/stdout/stderr。
- Human-readable 和 `--json` 输出。
- 稳定退出码。
- 创建 `platform-node` 默认 Harness。

建议命令：

```text
any-harness node list
any-harness node schema <kind>

any-harness workflow create
any-harness workflow get <id>
any-harness workflow apply <id> --file operations.json
any-harness workflow validate <id>
any-harness workflow publish <id>
any-harness workflow export <id>

any-harness run start <workflow-id>
any-harness run get <run-id>
any-harness run events <run-id> --follow
any-harness run cancel <run-id>

any-harness mcp serve
```

CLI 调用链固定为：

```text
argv
  → CLI Command
  → HarnessClient
  → Result DTO
  → text / JSON / exit code
```

CLI 不直接读取 Store、不调用 Engine 内部方法、不自行修改 Workflow 文件。

## 7.3 `apps/mcp-server`

该 MCP Server 面向 Agent 创建和操作 Workflow，与 Agent 执行内部使用的 Runtime MCP Result Channel 是两个不同概念：

```text
apps/mcp-server
  → Workflow Authoring / Validation / Execution API

platform-node/agent/result-channel/runtime-mcp
  → 当前 NodeAttempt 的 structured result 提交
```

推荐首批 Tools：

```text
node_types_list
node_schema_get

workflow_create
workflow_get
workflow_apply_operations
workflow_validate
workflow_publish
workflow_export

execution_start
execution_get
execution_cancel
execution_resolve_wait
```

MCP Server 只将 Tool 请求转换为 `HarnessClient` 调用，不直接依赖 Workflow Repository、Execution Store 或 Engine 内部对象。

如果未来需要专用 Pro MCP Tools，可新增私有 `@any-harness/mcp-pro`，但初期不创建该包。优先让通用 Workflow Operations 和 Capability Discovery 覆盖 OSS/Pro 节点。

---

## 8. Agent 创建 Workflow 的操作协议

Agent 不应直接覆盖完整 Workflow JSON，也不应直接写 `.workflow.json` 文件。

统一使用可审计的 Workflow Operations：

```ts
type WorkflowOperation =
  | { type: "node.add"; node: WorkflowNodeSpec }
  | { type: "node.update"; nodeId: NodeId; patch: JsonPatch }
  | { type: "node.remove"; nodeId: NodeId }
  | { type: "edge.add"; edge: WorkflowEdgeSpec }
  | { type: "edge.remove"; edgeId: EdgeId }
  | { type: "binding.set"; nodeId: NodeId; binding: FieldBinding }
  | { type: "settings.update"; patch: Partial<WorkflowSettings> };

interface ApplyWorkflowOperationsInput {
  workflowId: WorkflowId;
  expectedRevision: number;
  idempotencyKey: string;
  operations: WorkflowOperation[];
}
```

目的：

- 防止多个 Agent 或 UI 并发覆盖。
- 每一步都经过 Node Schema 和 Workflow 语义校验。
- 错误可以定位到具体 Operation、Node 和字段。
- CLI、MCP、Desktop UI 共用同一套 Application Command。
- 保留修改审计和确定性回归能力。

推荐 Agent 流程：

```mermaid
sequenceDiagram
    participant A as Agent
    participant M as MCP Server
    participant S as HarnessClient
    participant W as Workflow Application

    A->>M: node_types_list
    A->>M: node_schema_get(kind)
    A->>M: workflow_create
    M->>S: CreateWorkflow
    A->>M: workflow_apply_operations(expectedRevision, ops)
    M->>S: ApplyWorkflowOperations
    S->>W: Validate + transactional update
    W-->>A: revision + diagnostics
    A->>M: workflow_validate
    A->>M: workflow_publish
    A->>M: execution_start
```

---

## 9. 调用上下文和权限

SDK、CLI、MCP 和 Desktop 的权限范围不同。Application Command 内部统一携带调用上下文：

```ts
interface CallerContext {
  source: "sdk" | "cli" | "mcp" | "desktop";
  callerId?: string;
  workspaceRoot?: string;
  grantedCapabilities: CapabilityId[];
  permissionPolicy: PermissionPolicy;
}
```

MCP 场景至少需要限制：

- 可访问的 Workspace Root。
- 是否只允许读取/创建 Draft。
- 是否允许 Publish。
- 是否允许运行 Workflow。
- 是否允许 Agent Full Access 或危险 Shell 命令。
- 单次操作数、Workflow 大小和运行配额。
- Caller/Session 审计信息。

---

## 10. 存储设计

当前全量 `HarnessStoreShape` 需要逐步替换为聚合级 Port。

目标：

```text
WorkflowRepository
  ├── createDocument
  ├── loadDocument
  ├── applyOperations(expectedRevision)
  ├── saveRevision
  └── listRevisions

ExecutionStore
  ├── createRun
  ├── loadSnapshot
  ├── commit(TransitionPlan, expectedRevision)
  ├── listRuns
  └── append/read events
```

Execution Store 使用：

```text
load(runId, revision)
  → pure plan
  → commit(runId, expectedRevision, mutations, events)
```

SQLite Adapter 负责原子事务和增量 SQL，不再让领域服务操作完整内存数组，也不应每次重写所有表并导出整个数据库。

数据边界：

- `.workflow.json`：Portable、可 Git 管理的公开定义。
- Workflow Repository：Draft、Revision、索引。
- Execution Store：Run、Attempt、Token、Packet、Snapshot、Event。
- Project Registry：Desktop 产品状态，不进入 Workflow 包。

---

## 11. 当前代码到目标包的映射

| 当前实现 | 目标位置 | 重点 |
|---|---|---|
| `src/shared/types.ts` | `core`、`node-schema`、`workflow`、`execution-engine`、`sdk/api` | 按领域拆分，禁止共享大类型桶 |
| `src/shared/workflow-dsl.ts` | `workflow` | 演进为 Document/Definition/Compiler |
| `src/main/workflows/*` | `workflow` | Authoring、Validation、Compiler、Repository Port 分离 |
| `src/main/runs/run-service.ts` | `execution-engine` | 拆为 Coordinator、Planner、Transitions、Handlers、Committer |
| `src/main/state-machines/transition.ts` | `execution-engine/transitions` | 成为生产代码唯一状态迁移入口 |
| `src/main/nodes/core/*` | `node-schema` + `execution-engine` | NodeDefinition 与 Executor/Handler SPI 分开 |
| `src/main/nodes/agent/*` | `platform-node/executors/agent` | 标准 NodeExecutor Adapter |
| `src/main/nodes/shell/*` | `platform-node/executors/shell` | 标准 NodeExecutor Adapter |
| `src/main/agents/*` | `platform-node/agent` | Agent Runtime、Codex、Runtime MCP 内部模块化 |
| `src/main/shell/*` | `platform-node/executors/shell` | 进程运行与执行语义分离 |
| `src/main/store/json-store.ts` | `platform-node/persistence/sqlite` | 拆 WorkflowRepository 和 ExecutionStore |
| `src/main/projects/*` | `platform-node/persistence/workflow-file` + `apps/desktop` | Portable 文件与产品 Project Catalog 分离 |
| `src/main/git/*` | `platform-node/workspace` 或 `apps/desktop` | 先定义 WorkspaceProvider 边界，再决定 OSS/Pro |
| `src/main/main.ts` | `apps/desktop/src/main` | 只保留进程、安全、IPC 和 Composition Root |
| `src/main/preload.ts` | `apps/desktop/src/preload` | Typed HarnessClient IPC Adapter |
| `src/renderer/*` | `apps/desktop/src/renderer` | UI 只依赖 HarnessClient 和 Node UI Contribution |

---

## 12. 测试设计

## 12.1 包内 Unit Tests

- Node Schema upgrade。
- Workflow normalize/validate/compile。
- Binding 和 State Reducer。
- Execution Planner 状态迁移。
- Retry、Cancel、Wait、Timeout。
- Extension 和 Capability 校验。

Planner 测试必须使用 Fake Clock 和 Deterministic IdGenerator，确保相同输入产生相同结果。

## 12.2 Conformance Tests

由 `@any-harness/testing` 发布：

- WorkflowRepository Contract。
- ExecutionStore Contract。
- NodeExecutor Contract。
- WorkflowExtension Contract。
- ExecutionExtension Contract。

SQLite、未来 IndexedDB/Postgres、第三方 Executor 和所有 Pro 包必须运行同一套 Contract Tests。

## 12.3 Golden Regression

版本化保存：

```text
WorkflowDocument
+ Command Sequence
→ Expected CompiledWorkflow
→ Expected Execution Event Trace
→ Expected Final Snapshot
→ Expected Result
```

建议 Fixtures：

```text
fixtures/
├── workflows/v1/
├── compiled-workflows/v1/
├── commands/
├── execution-traces/
└── compatibility/
```

拆分当前 `RunService` 前，必须先为关键路径建立 Golden Trace。

## 12.4 集成矩阵

| Core | Pro | Store | Executor |
|---|---|---|---|
| OSS | 无 | Memory | Fake |
| OSS | 无 | SQLite | Shell |
| OSS | Pro | Memory | Fake |
| OSS | Pro | SQLite | Agent |
| OSS N | Pro N | 全部 | 全部 |
| OSS N+1 | Pro N | Compatibility Rejection | 不启动 |

## 12.5 Architecture Tests

CI 必须阻止：

- OSS 依赖 Pro。
- Workflow 依赖 Execution Engine。
- SDK 依赖 Node.js/Electron/SQLite/Codex。
- Renderer 依赖 Store 实现。
- 跨包 deep import。
- Pro 直接修改 OSS 内部模块。
- 未声明 Capability 的高级节点或 Compiler Pass。

---

## 13. 开源与闭源发布拓扑

逻辑 Monorepo 可以包含 `packages/oss` 和 `packages/pro`，但公开仓库不能包含 Pro 源码。

推荐两种方式：

### 方案 A：私有 Canonical Monorepo + 公共 OSS Mirror

- 内部私有 Monorepo 包含 Apps、OSS、Pro。
- CI 只将 `packages/oss/*`、公共 Fixtures、公共文档和必要 Tooling 镜像到公共仓库。
- OSS 包发布到公共 npm Registry。
- Pro 包发布到私有 Registry。
- CI 对发布 tarball 做文件白名单和 License Scan。

### 方案 B：OSS Repo + Pro Repo + Product Repo

- OSS Repo：公共内核。
- Pro Repo：私有包。
- Product Repo：Desktop/CLI/MCP 最终组合。

方案 B 的开源协作边界更天然，但跨仓库改动和版本联调成本更高。当前以减少实现复杂度为目标时，可先采用方案 A，但发布隔离必须自动化测试。

如果 Parallel/Join/Loop/Approval 等已有实现计划转为商业能力，必须在第一次公开源码发布前完成拆分。已经公开的 Git 历史无法重新变为闭源。

---

## 14. 渐进迁移顺序

1. 为当前关键 Workflow 建立 Command/Event/Snapshot Golden Fixtures。
2. 建立 Workspace 和 Architecture Boundary Tests。
3. 提取 `core`，只迁移真正无领域含义的稳定基础。
4. 提取 `node-schema`，将固定 `WorkflowNodeType` union 改为 Registry。
5. 提取 `workflow`，拆分 Document、Definition、Layout、Revision。
6. 在当前 RunService 内部引入 Command、Planner、TransitionPlan，不立即改变外部 API。
7. 让所有控制节点通过 ControlNodeHandler Registry 执行。
8. 将 StorePort 替换为 WorkflowRepository 和 ExecutionStore。
9. 将 Agent、Shell、Codex、SQLite、Workflow File 迁入 `platform-node`。
10. 建立 SDK `/api` 和 `HarnessClient`，再迁移 Desktop IPC/Renderer。
11. 新建 `apps/cli` 并复用 `createNodeHarness()`。
12. 新建 `apps/mcp-server`，通过 Workflow Operations 支持 Agent 创建 Workflow。
13. 在首次公开发布前迁出 Workflow Pro 和 Execution Engine Pro。
14. 建立 OSS/Pro Peer Version、Capability 和 Conformance Matrix。

整个迁移过程禁止同时重写存储、执行语义和 UI。每一步都必须保持当前 Integration/Golden Tests 通过。

---

## 15. 已确定决策

1. 初期使用 7 个 OSS library 包，不进一步拆 Agent Runtime、Codex、SQLite、Shell。
2. SDK 内通过 `@any-harness/sdk/api` 导出 API，不单独创建 API/Contracts 包。
3. CLI、MCP Server、Desktop 是三个独立入站适配器，不与 SDK 合并。
4. Node.js 具体实现聚合到 `@any-harness/platform-node`。
5. `platform-node` 是 Node.js 适配器集合，不是新的领域层。
6. OSS 只理解 Capability；商业 Entitlement 由闭源包和 App Composition Root 处理。
7. Agent 创建 Workflow 必须通过 Workflow Operations 和 Expected Revision，不能直接写 Store 或覆盖文件。
8. UI、CLI、MCP 共享同一套 `HarnessClient` 语义。

## 16. 待确认决策

以下内容应在实际迁移前通过 ADR 单独确认：

1. Parallel、Join、Loop、Approval 的 OSS/Pro 具体边界。
2. OSS License 选择，例如 Apache-2.0 或其他许可证。
3. Canonical Private Monorepo + Public Mirror，还是多仓库模式。
4. React UI 是否在后续作为独立 OSS 包发布。
5. Git Workspace、Worktree、Checkpoint 分别属于 OSS Platform 还是 Execution Engine Pro。
6. Workflow `0.3` 到新 `WorkflowDocument` 的 Schema Version 和 upgrade 兼容策略。
7. Pro npm Registry、签名 License 和离线 Entitlement 的发布方式。

---

## 17. 一句话定位

> Any Harness OSS 是可嵌入、存储无关、Provider 无关的 Node Schema、Workflow Definition 与 Deterministic Execution Engine；Any Harness Pro 是基于公开 Capability SPI 的官方高级编排和执行扩展；SDK、CLI、MCP 和 Desktop 只是复用同一 Application API 的不同入口。

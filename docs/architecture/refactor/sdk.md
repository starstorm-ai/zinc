# `@any-harness/sdk` 包设计

日期：2026-08-03

状态：已完成迁移基线；API 收敛项见 [`todo.md`](./todo.md)。

## 1. 定位

`sdk` 是面向嵌入宿主的稳定程序化入口，同时承载轻量 API 契约、Application Use Cases 和平台无关的对象组合。

CLI、MCP、Desktop IPC 和第三方 App 使用相同的 `HarnessClient` 语义。SDK 不是 CLI，也不实现任何传输协议或 Node.js 平台能力。

## 2. 依赖

```text
sdk → workflow
sdk → execution-engine
sdk → node-schema
sdk → core
```

禁止依赖 platform-node、Electron、React、SQLite、文件系统、Agent Connector、MCP SDK 和 Pro。

## 3. 初期包决策

为了减少包数量，不单独创建 `@any-harness/api` 或 `@any-harness/contracts`。API 通过 SDK 子路径导出：

```ts
import type { HarnessClient } from "@any-harness/sdk/api";
import { createHarness } from "@any-harness/sdk";
```

当 Remote Client、Web Client 或独立 UI 包需要只安装契约时，再将 `/api` 提取为单独包。

## 4. 公共职责

- `HarnessClient`。
- Workflow/Node/Execution Commands 和 Queries。
- 稳定 DTO、Event、Error Code。
- Application Use Cases。
- Caller Context、权限和 Capability 校验入口。
- Extension Registry 和 Builder。
- `createHarness()`。
- 进程内生命周期管理。
- 平台无关 Event Subscription。
- 将领域错误映射为公共 API Error。

## 5. 禁止职责

- argv/stdin/stdout。
- CLI 输出格式和退出码。
- MCP Tool Schema 和 Server 生命周期。
- Electron IPC。
- Node.js 路径、文件、进程和环境变量。
- SQLite 或 IndexedDB 实现。
- Codex、Shell、Agent Provider。
- 用户账号、Billing、License Server。

## 6. 目录设计

```text
packages/oss/sdk/
├── src/
│   ├── api/
│   │   ├── harness-client.ts
│   │   ├── node-api.ts
│   │   ├── workflow-api.ts
│   │   ├── execution-api.ts
│   │   ├── events.ts
│   │   ├── pagination.ts
│   │   └── errors.ts
│   ├── application/
│   │   ├── node-use-cases.ts
│   │   ├── workflow-use-cases.ts
│   │   ├── execution-use-cases.ts
│   │   ├── event-hub.ts
│   │   └── caller-context.ts
│   ├── composition/
│   │   ├── harness-builder.ts
│   │   ├── extension-registry.ts
│   │   └── create-harness.ts
│   ├── lifecycle/
│   ├── api-index.ts
│   └── index.ts
└── test/
```

## 7. Package Exports

```json
{
  "exports": {
    ".": "./dist/index.js",
    "./api": "./dist/api-index.js",
    "./extensions": "./dist/extensions-index.js"
  }
}
```

`./api` 必须保持轻量，不能从根入口反向 import 平台实现。

## 8. HarnessClient

```ts
export interface HarnessClient {
  readonly nodes: NodeApi;
  readonly workflows: WorkflowApi;
  readonly executions: ExecutionApi;
  subscribe(listener: HarnessEventListener): Unsubscribe;
  close(): Promise<void>;
}
```

### NodeApi

```ts
interface NodeApi {
  list(input?: ListNodeKindsInput): Promise<ListNodeKindsResult>;
  getSchema(input: GetNodeSchemaInput): Promise<NodeSchemaView>;
}
```

### WorkflowApi

```ts
interface WorkflowApi {
  create(input: CreateWorkflowInput): Promise<WorkflowView>;
  get(input: GetWorkflowInput): Promise<WorkflowView>;
  list(input?: ListWorkflowsInput): Promise<Page<WorkflowSummary>>;
  apply(input: ApplyWorkflowOperationsInput): Promise<WorkflowView>;
  validate(input: ValidateWorkflowInput): Promise<WorkflowValidationView>;
  publish(input: PublishWorkflowInput): Promise<WorkflowRevisionView>;
  export(input: ExportWorkflowInput): Promise<WorkflowDocument>;
}
```

### ExecutionApi

```ts
interface ExecutionApi {
  start(input: StartExecutionInput): Promise<ExecutionRunView>;
  get(input: GetExecutionInput): Promise<ExecutionSnapshotView>;
  list(input?: ListExecutionsInput): Promise<Page<ExecutionRunView>>;
  cancel(input: CancelExecutionInput): Promise<void>;
  retry(input: RetryNodeInput): Promise<void>;
  resolveWait(input: ResolveWaitInput): Promise<void>;
}
```

API DTO 不直接复用数据库 Record，也不暴露可变领域 Aggregate。

## 9. CallerContext

```ts
interface CallerContext {
  source: "sdk" | "cli" | "mcp" | "desktop";
  callerId?: string;
  workspaceRoot?: string;
  grantedCapabilities: readonly CapabilityId[];
  permissionPolicy: PermissionPolicy;
  correlationId?: string;
}
```

CallerContext 由入站 Adapter 创建。Use Case 负责：

- Workspace 范围检查。
- Command 权限。
- Capability 可用性。
- 审计字段注入。
- 将敏感信息从公共 Event/Error 中移除。

## 10. Application Use Cases

Use Case 是 API 与领域包之间的应用层：

```text
HarnessClient method
→ validate DTO
→ authorize CallerContext
→ call Workflow/Engine/Repository Port
→ map domain result to API View
→ publish HarnessEvent
```

Application 不应重新实现 Workflow Validation 或 Engine Transition。

## 11. HarnessBuilder

```ts
const harness = createHarness({
  workflowRepository,
  executionStore,
  clock,
  idGenerator,
  eventPublisher,
  nodeDefinitions,
  nodeExecutors,
  workflowExtensions,
  executionExtensions
});
```

Builder 在启动阶段完成：

- 重复 Definition/Executor/Extension 检查。
- Extension API Version 检查。
- Capability requires/provides 检查。
- Repository schema compatibility 检查。
- 生命周期依赖排序。

构建完成后 Registries 只读。

## 12. Events

公共 `HarnessEvent` 是稳定 API，不等同于底层每一条 ExecutionEvent：

```ts
type HarnessEvent =
  | { type: "workflow.changed"; workflowId: WorkflowId; revision: number }
  | { type: "workflow.published"; workflowId: WorkflowId; revision: number }
  | { type: "execution.updated"; runId: RunId; revision: number }
  | { type: "execution.event"; event: ExecutionEventView }
  | { type: "capabilities.changed"; capabilities: CapabilityId[] };
```

Desktop 可以基于 `execution.updated` 做 Query 刷新，也可以消费结构化 Event Stream。禁止向 API 泄漏 Agent bearer token、完整环境变量或内部数据库 payload。

## 13. 生命周期

```text
createHarness
→ initialize repositories
→ validate extensions
→ recover execution store
→ ready
→ close: stop new commands
→ cancel/drain effects
→ close platform resources
```

SDK 只协调生命周期；具体资源关闭由注入的 `Disposable`/Port 实现。

## 14. 当前代码迁移

迁入或改写：

- `src/main/ports.ts` 中对外 Use Case 契约。
- `src/main/main.ts` IPC handlers 对应的业务调用，迁为 API 方法。
- Renderer 使用的 Query/View DTO。

不迁入：

- Electron `ipcMain` 和 `contextBridge`。
- Store、Shell、Agent 具体实现。
- Project directory dialog。
- UI selection/local state。

过渡阶段 Main IPC 只做：

```text
IPC payload → SDK API DTO → HarnessClient → result
```

## 15. 测试

- 每个 API DTO validation。
- DomainError 到 ApiError 映射。
- CallerContext 权限矩阵。
- Extension/Capability 构建失败。
- Use Case 使用 Fake Repository/Engine 的单元测试。
- Memory Store 下的 SDK 黑盒集成测试。
- Event 顺序和取消订阅。
- close 后拒绝新 Command。

## 16. 验收标准

- 第三方 Node.js/Web 宿主可只通过 SDK API 完成 Workflow 和 Run 全流程。
- CLI、MCP、Desktop 没有重复业务逻辑。
- SDK production dependencies 无 Node.js/Electron/SQLite/MCP SDK。
- `/api` 不导出 Store Record 或内部 Aggregate。
- Pro 通过注册扩展装配，SDK 不 import Pro。
- 当前 IPC 能通过 Adapter 映射到 HarnessClient。

## 17. 重构顺序

1. 先定义 `/api` DTO 和 `HarnessClient`，由旧 Service Adapter 实现。
2. Renderer 改为依赖 HarnessClient 形状。
3. 引入 CallerContext 和稳定错误码。
4. Workflow 新实现接入 Use Cases。
5. Execution Engine 新实现接入 Use Cases。
6. 引入 HarnessBuilder/Extension Registry。
7. platform-node 接管默认对象装配。
8. 删除旧 Main Service 直接暴露接口。

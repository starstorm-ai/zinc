# `@any-harness/sdk`

> 状态：平台无关的 SDK 基线已实现。API DTO、CallerContext、Extension Registry 等收敛项见 [engineering-backlog.md](../engineering-backlog.md)。

## 1. 定位

SDK 是嵌入宿主的统一程序化入口，当前包含：

- `HarnessClient` API contract；
- Workflow Application Service；
- Execution Coordinator 的应用级组合；
- `createHarness()` 平台无关 composition function。

Desktop、未来 CLI/MCP 和第三方 App 应使用同一套 `HarnessClient` 语义。SDK 不是 CLI、远程服务或 Node.js Adapter。

## 2. 为什么 API 不单独成包

为减少包数量，当前公共 contract 从 SDK 子路径导出：

```ts
import type { HarnessClient } from "@any-harness/sdk/api";
import { createHarness } from "@any-harness/sdk";
```

当前不创建 `@any-harness/api` 或 `@any-harness/contracts`。只有 Remote/Web Client 成为独立消费者、且只安装 contract 的收益足以抵消版本与发布成本时，才考虑拆包。

## 3. 依赖规则

```mermaid
flowchart LR
  SDK["sdk"] --> CORE["core"]
  SDK --> NS["node-schema"]
  SDK --> WF["workflow"]
  SDK --> EX["execution-engine"]
```

SDK 禁止依赖：

- `platform-node`、Electron、React；
- Node.js 文件、进程、环境变量；
- SQLite、MCP SDK、Agent Provider；
- Pro 包、License Server、Billing。

这条规则保证 `createHarness()` 可被任意能实现 Ports 的宿主嵌入。

## 4. 当前 Package Exports

```json
{
  "exports": {
    ".": "./dist/index.js",
    "./api": "./dist/api/index.js"
  }
}
```

- 根入口导出 `createHarness()` 和公共 API。
- `/api` 只导出 contract/type，不导入平台实现。
- 尚未存在 `/extensions` export；Extension SPI 完成后再增加。

## 5. 当前 HarnessClient

```ts
interface HarnessClient {
  readonly nodes: NodeApi;
  readonly workflows: WorkflowApi;
  readonly executions: ExecutionApi;
  subscribe(listener: HarnessEventListener): () => void;
  recover(): Promise<void>;
  close(): Promise<void>;
}
```

### 5.1 Node API

```ts
interface NodeApi {
  list(): Promise<NodeSchemaView[]>;
  getSchema(input: { kind: NodeKind; version?: number }): Promise<NodeSchemaView>;
}
```

Node API 返回 Definition 的可消费投影，包括版本、显示信息、config schema、required capabilities 和默认节点。

### 5.2 Workflow API

当前包含：

- `create`、`get`、`list`；
- `apply`、`rename`、`duplicate`、`archive`、`delete`；
- `validate`、`validateGraph`、`publish`、`export`；
- `assignProjectFile`、`importProjectDocument`。

所有写操作都必须经 Application Service；调用者不得直接写 `WorkflowRepository`。Revision-sensitive 操作携带 `expectedRevision`。

### 5.3 Execution API

当前包含：

- `start({ workflowId, startNodeId, payload })`；
- `get({ runId })`、`list()`；
- `getNodeActions`、`pause`、`continueRun`、`step`、`rerun`、`retryAttempt`、`cancel`；其中 `rerun` 默认继承 source Run 的逐节点 Agent thread，可通过 `clearedAgentThreadIds` 排除已经明确 Clear 的旧 thread；
- 兼容入口 `retry`、`resume` 与 `resolveWait`。

`startNodeId` 当前必须指向用户主动输入的 Agent 或 Shell。尚未安装对应 Capability 时，高级操作显式失败。

### 5.4 当前 DTO 限制

初始版本仍直接返回 `WorkflowRecord`、`WorkflowVersion`、`ExecutionRun` 和 `ExecutionSnapshot`。这是已知技术债，不能把它误写成已经完成的独立 View DTO。

目标是在公共 API 稳定前拆出不可变 DTO/View，并统一分页与 `ApiError`，而不改变宿主的用例语义。

## 6. Application Use Cases

当前调用链：

```text
HarnessClient method
→ WorkflowApplicationService / ExecutionCoordinator
→ domain validation / transition
→ Repository or Store Port
→ current public result
```

Application 层可以：

- 编排多个领域对象或 Port；
- 建立 revision/capability 边界；
- 把领域事件桥接为公共事件；
- 管理资源关闭顺序。

Application 层不能复制 Workflow Validation、Binding evaluation 或 Execution Transition 规则。

## 7. `createHarness()`

当前签名接收已经构造的 Ports/Registries：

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
  capabilities, // 临时显式列表
  resources,
});
```

它同步创建 Application Service 与 Execution Coordinator，不打开数据库、不读取文件、不启动 Electron。`platform-node` 或其他宿主负责先创建 Adapter。

当前 `capabilities` 是临时裸列表；在 Extension SPI 完成前不要围绕它建立长期插件 API。

## 8. 生命周期

职责分层：

- `createHarness()`：组合纯应用对象。
- `client.recover()`：让 Coordinator 处理 Store 中遗留的 active run；当前安全策略是取消而非 durable resume。
- `client.close()`：拒绝后续工作并按逆序关闭注入的 `resources`。
- `createNodeHarness()`：打开 SQLite、构造 Node Adapter、调用 `createHarness()`、执行 recovery，并在失败时清理资源。

资源生命周期通过最小 `HarnessResource { close() }` 约束；SDK 不知道具体资源是数据库、Agent session 还是子进程。

## 9. 当前事件

```ts
type HarnessEvent =
  | { type: "execution.event"; event: ExecutionEvent }
  | { type: "execution.updated"; runId: string };
```

Desktop 可以在 `execution.updated` 后重新 Query snapshot，也可以消费 execution event。当前没有稳定的 workflow/capability 公共事件；它们属于后续 API 收敛。

公共事件不得包含 bearer token、完整环境变量或未经脱敏的 MCP config。

## 10. CallerContext（目标设计）

CLI、MCP 和 Desktop 需要统一 caller/权限语义时，引入：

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

Use Case 将负责 workspace 范围、命令权限、Capability、审计和脱敏。当前实现尚未提供该 contract，Host 不应自行发明不兼容版本。

## 11. Extension Registry（目标设计）

未来 `HarnessBuilder`/Registry 在启动阶段完成：

- Definition、Executor、Extension 重复检查；
- Extension API version 与依赖排序；
- Capability requires/provides 校验；
- Repository schema compatibility；
- 生命周期依赖排序。

构建后 Registry 只读。OSS SDK 只定义 SPI，不 import Pro；Composition Root 注入已验证的 Pro Extension。

## 12. 错误边界

当前领域层主要通过 `DomainError(code, message, details)` 报错，SDK 尚未完整映射成独立 `ApiError`。

目标规则：

- 稳定行为依据 `code`，不能匹配 message。
- Domain/Adapter 原始 stack 不跨 IPC/MCP 边界。
- details 必须可序列化并经过脱敏。
- CLI、MCP、Desktop 对相同 code 使用一致语义。

## 13. 测试策略

### 当前基线

- Workflow Application 的 create/apply/validate/publish 与 revision。
- SDK + Memory Repository/Store 的基础黑盒链路。
- Execution event bridge、recover 与 close resource。
- Node Schema query。

### API 稳定前必须补齐

- 每个公共 DTO 的 runtime validation。
- `DomainError -> ApiError` contract。
- CallerContext 权限矩阵。
- Extension/Capability composition failure。
- Event 顺序、取消订阅和 close 后拒绝新命令。
- 同一 conformance fixture 在 Memory 与 Node Platform 上产生一致结果。

## 14. 代码位置

```text
packages/oss/sdk/src/
  api/
    agent.ts
    harness-client.ts
    index.ts
  application/
    default-harness-client.ts
    workflow-application-service.ts
  composition/
    create-harness.ts
  index.ts
```

## 15. 验收标准

- 第三方宿主只通过 `HarnessClient` 完成 Workflow 与 Execution 主链路。
- CLI、MCP、Desktop 不复制应用业务逻辑。
- Production dependencies 不包含 Node.js 平台、Electron、SQLite 或 MCP SDK。
- `/api` 不反向加载 Platform Adapter。
- Pro 只能通过公开扩展点装配，SDK 不 import Pro。
- 当前限制和目标能力在文档/API 中有明确区分。

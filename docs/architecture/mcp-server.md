# `@any-harness/mcp-server` 应用包设计

日期：2026-08-03

状态：可构建 Placeholder；Tools、Resources 和 transport 尚未实现。

## 1. 定位

`mcp-server` 是面向 Agent 的 Workflow Authoring/Execution Adapter。它把 SDK 的节点发现、Workflow 创建修改、校验、运行和观察能力暴露为 MCP Tools/Resources。

它与 Agent 节点执行期使用的 Runtime MCP Result Channel 是两套不同协议：

```text
apps/mcp-server
  → Agent 作为外部调用者创建、修改、校验和运行 Workflow

packages/oss/platform-node/src/agent/runtime-mcp
  → 正在执行的 Agent Node 向所属 Execution 提交结构化结果
```

两者不共享 Tool 命名空间、Session、Token 或 Repository。

## 2. 依赖

```text
mcp-server → sdk/api
mcp-server → MCP SDK

standalone composition → sdk
standalone composition → platform-node
```

核心 MCP Adapter 只依赖 `HarnessClient` 接口。可执行入口才使用 `platform-node` 创建本地 Harness，因此同一个 Server 也可嵌入 Desktop、云服务或测试宿主。

## 3. 核心职责

- 定义面向 Agent 的稳定 Tool 和 Resource 契约。
- 将 MCP 请求映射为 `HarnessClient` 方法。
- 为请求注入 Caller、Workspace、权限和 Idempotency Context。
- 管理 MCP Session、Transport、订阅和取消。
- 统一分页、输出截断、结构化错误和 capability discovery。
- 防止 Agent 绕过 SDK 直接访问文件、数据库或 Engine。
- 提供可嵌入 Server Factory 和独立 CLI 入口。

## 4. 禁止职责

- 直接访问 WorkflowRepository、ExecutionStore 或 SQLite。
- 在 MCP Tool 内实现 Workflow 校验、编译和执行状态机。
- 向 Authoring Agent 暴露 Runtime MCP 的 result submission token。
- 接受任意方法名、任意 JSON Patch path 或任意本地文件路径。
- 把 LLM prompt、对话策略或某个 Agent Provider 写入协议层。
- 让 Tool 是否存在成为唯一的 Pro 授权机制。
- 将大型 Execution trace 不分页地塞进单次响应。

## 5. 目录设计

```text
apps/mcp-server/
├── src/
│   ├── server/
│   │   ├── create-mcp-server.ts
│   │   ├── register-tools.ts
│   │   ├── register-resources.ts
│   │   └── server-context.ts
│   ├── tools/
│   │   ├── nodes/
│   │   ├── workflows/
│   │   ├── executions/
│   │   └── capabilities/
│   ├── resources/
│   │   ├── node-schema-resource.ts
│   │   ├── workflow-resource.ts
│   │   └── execution-resource.ts
│   ├── protocol/
│   │   ├── schemas.ts
│   │   ├── errors.ts
│   │   ├── pagination.ts
│   │   └── uri.ts
│   ├── security/
│   │   ├── caller-context.ts
│   │   ├── permission-policy.ts
│   │   └── redaction.ts
│   ├── transport/
│   │   ├── stdio.ts
│   │   └── streamable-http.ts
│   ├── composition/
│   │   └── create-standalone-server.ts
│   └── bin.ts
├── test/
│   ├── contract/
│   ├── integration/
│   └── e2e/
└── package.json
```

## 6. 可嵌入 Server API

```ts
export interface CreateHarnessMcpServerOptions {
  client: HarnessClient;
  callerContextFactory: CallerContextFactory;
  permissions: McpPermissionPolicy;
  limits?: McpServerLimits;
}

export function createHarnessMcpServer(
  options: CreateHarnessMcpServerOptions,
): HarnessMcpServer;
```

Server Factory 不创建全局单例、不读取 `process.cwd()`、不选择数据库。宿主显式提供 Client、Caller 和权限。

Standalone 入口额外负责：

```text
加载配置
→ createNodeHarness
→ createHarnessMcpServer
→ connect transport
→ shutdown/close
```

## 7. 初始 Tools

### 节点发现

```text
nodes_list
node_schema_get
```

### Workflow Authoring

```text
workflows_list
workflow_get
workflow_create
workflow_validate
workflow_node_add
workflow_node_update
workflow_node_remove
workflow_edge_add
workflow_edge_remove
workflow_publish
```

### Execution

```text
execution_start
execution_get
execution_events_list
execution_cancel
execution_retry
```

### 能力发现

```text
capabilities_list
```

命名使用名词前缀，避免 `create_workflow_v2_pro` 一类产品/版本耦合名称。

## 8. Authoring 命令模型

不建议只暴露 `workflow_put(document)` 让 Agent 每次覆盖整个文档。优先使用细粒度、可校验、可重试的 Command：

```ts
interface WorkflowNodeUpdateInput {
  workflowId: WorkflowId;
  nodeId: NodeId;
  expectedRevision: number;
  changes: NodePropertyChange[];
  idempotencyKey: string;
}
```

要求：

- 所有写命令带 `expectedRevision`。
- 创建和可重试写操作带 `idempotencyKey`。
- 返回新 revision、受影响实体和结构化 diagnostics。
- 冲突返回当前 revision，不静默 last-write-wins。
- Change path 必须受 Schema/Command 类型约束，不接受任意对象原型路径。
- 批量操作由 SDK 提供原子 Use Case 后再暴露，不在 Tool 中手工 rollback。

## 9. Tool 返回模型

Tool 返回以结构化内容为主，并附简短文本摘要：

```ts
interface McpToolResult<T> {
  apiVersion: "any-harness.mcp/v1";
  data?: T;
  error?: ApiErrorDto;
  diagnostics?: DiagnosticDto[];
  nextCursor?: string;
}
```

错误保持稳定分类：validation、not_found、conflict、capability_required、permission_denied、execution_failed 和 internal。

禁止把 stack、SQL 错误、绝对用户路径、环境变量或完整 Agent 消息作为 Tool 错误返回。

## 10. Resources

建议提供只读、可缓存的 Resource：

```text
any-harness://nodes/{kind}/schema
any-harness://workflows/{workflowId}
any-harness://executions/{executionId}
any-harness://executions/{executionId}/events
```

规则：

- URI segment 统一编码并做 ID 校验。
- Workflow Resource 返回公开 DTO，不返回 Repository record。
- Event Resource 分页，Cursor 不暴露数据库 offset。
- Resource 可带 revision/etag 元信息。
- Secret 和内部 Execution evidence 默认不可见。

## 11. Capability 与 Pro

MCP Server 不直接依赖 Pro 包。它通过 SDK 发现 capability，并使用相同的通用 Workflow/Execution API：

```text
Agent → capabilities_list
      → 发现高级 capability
      → 调用标准或 capability-specific SDK operation
      → Pro Extension 在宿主内完成授权和执行
```

当高级功能确实需要新增公开 Operation 时，先在 SDK API 中定义 capability-gated 契约，再由 MCP Adapter 暴露 Tool。

只有当 Pro 专属 MCP 协议数量和发布节奏明显独立时，才考虑未来增加 `mcp-server-pro`；初始不新增包。

## 12. Caller、权限与安全

`CallerContext` 至少包含：

```ts
interface CallerContext {
  callerId: string;
  sessionId: string;
  workspaceId: string;
  permissions: readonly PermissionId[];
}
```

安全规则：

- Stdio 默认绑定一个显式 Workspace Root。
- HTTP transport 必须认证，并从认证身份生成 CallerContext。
- Tool 不能通过输入切换到未授权 Workspace。
- 分别授权 read、author、publish、execute、cancel 和 shell/agent-sensitive operations。
- 对 Tool 调用、返回大小、并发执行和 Event page 设置限额。
- MCP 日志记录 operation、caller、resource ID 和 outcome，不记录 secret payload。
- Prompt Injection 不能改变服务器权限；所有输入始终按不可信数据处理。

## 13. Transport

初始优先：

```text
stdio             本地 Agent/CLI，默认支持
streamable HTTP   远程或多客户端，配置开启
```

Transport 只负责连接和身份上下文，不改变 Tool 业务语义。

- Stdio 模式 stdout 只能写 MCP 协议，日志写 stderr。
- HTTP 模式配置 origin、认证、body 限额、超时和并发数。
- Session 关闭时取消其订阅，但不默认取消已经 detach 的 Execution。
- Server shutdown 停止新请求、排空短请求并关闭 Harness（仅当 Server 拥有它）。

## 14. 与 Agent Runtime 的边界

| 维度 | Authoring/Execution MCP | Runtime MCP Result Channel |
|---|---|---|
| 所在位置 | `apps/mcp-server` | `packages/oss/platform-node/src/agent/runtime-mcp` |
| 调用者 | 外部 Agent/开发工具 | 某次执行中的 Agent Node |
| 生命周期 | App/Server Session | Execution/Node Attempt |
| 权限 | Workspace + Caller | 单次 capability token |
| 能力 | CRUD、校验、运行、观察 | 提交该 Node 的结构化结果 |
| 数据入口 | SDK | Agent Runtime Result Port |

禁止从 Authoring MCP 直接调用 `ResultRepository`，也禁止 Runtime MCP 创建或修改 Workflow。

## 15. 测试设计

### 协议契约

- Tool/Resource 名称和 input/output schema snapshot。
- 所有 schema 拒绝 unknown dangerous fields。
- `ApiError` 到 MCP error/result 的稳定映射。
- URI、Cursor、分页和版本兼容。

### 单元测试

- 用 Fake HarnessClient 验证每个 Tool 只调用预期 API。
- CallerContext 和权限矩阵。
- revision conflict、idempotency 和 result size limit。
- secret/path/error redaction。

### 集成与 E2E

- 使用 `@any-harness/testing` Workflow fixture 完成 discover → create → validate → execute → observe。
- 两个 Agent 并发修改同一 Workflow 的冲突处理。
- stdio 协议输出无日志污染。
- HTTP auth、session teardown、cancel 和 reconnect。
- OSS Harness 与带 Pro Extension Harness 运行同一基础 contract suite。
- 验证 Authoring MCP 无法访问 Runtime MCP result Tool。

## 16. 当前实现

`apps/mcp-server` 当前只导出 `implemented: false` Placeholder。执行期 Runtime MCP 已位于 `packages/oss/platform-node/src/agent/runtime-mcp`，不得移动或复用为本应用。

实施时：

1. 从 `sdk/api` 使用公开 DTO 和 `HarnessClient`。
2. 不 import 领域包内部路径或具体 Store。
3. 复用 `node-schema` 经 SDK 暴露的节点目录和 JSON Schema。
4. 将 Desktop/CLI/Standalone 需要的 Server 创建逻辑保持为纯 Factory。

## 17. 实现顺序

1. 固化 SDK API、CallerContext、错误和 Event DTO。
2. 建立 Server Factory 与 Fake HarnessClient contract tests。
3. 实现 nodes/capabilities 只读 Tools。
4. 实现 Workflow get/create/validate 和细粒度编辑命令。
5. 实现 Execution start/get/events/cancel。
6. 增加 Resource、分页和 revision/idempotency。
7. 接入 stdio transport 和独立入口。
8. 增加 HTTP transport、安全策略和配额。
9. 与 Desktop 嵌入场景及 CLI `mcp serve` 联调。

## 18. 验收标准

- MCP Adapter 只依赖 HarnessClient，不依赖具体 Store/Engine。
- Agent 可仅通过 MCP 完成 Workflow 创建、校验、运行和观察闭环。
- 并发写入不会静默覆盖，重复请求不会创建重复实体。
- OSS 与 Pro 能力通过 capability 统一发现和授权。
- Authoring MCP 与 Runtime MCP 在包、Tool、Token 和生命周期上完全隔离。
- stdio stdout 无非协议内容，HTTP 请求具有身份、限额和清理机制。

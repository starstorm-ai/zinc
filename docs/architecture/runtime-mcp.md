# Runtime MCP

> 状态：当前实现说明。Runtime MCP 是 Agent 节点执行期间的内部结果通道，位于 `@any-harness/platform-node`；它与未来供外部 Agent 创建/管理 Workflow 的 [MCP Server](./mcp-server.md) 不是同一个组件。

## 1. 为什么需要独立结果通道

Agent 最终文本适合人阅读，但不适合作为节点状态与结构化 Output 的权威来源：文本可能缺字段、混入解释、格式漂移，也无法安全携带可信 execution identity。

Runtime MCP 提供 execution-scoped 工具，将以下两类输出分开：

- 对话输出：Agent final text，用于展示与审计。
- 执行结果：`submit_result` 提交的 typed result，用于节点 `NodeOutcome` 与下游绑定。

```mermaid
sequenceDiagram
  participant EC as Execution Coordinator
  participant EX as AgentNodeExecutor
  participant AR as Agent Runtime
  participant AG as Agent Provider
  participant RM as Runtime MCP

  EC->>EX: execute(NodeExecutionContext)
  EX->>AR: runTurn(resultContract)
  AR->>RM: createBinding(execution scope)
  AR->>AG: start thread/turn + MCP config
  AG->>RM: submit_result(...)
  RM-->>AG: accepted revision
  AG-->>AR: turn/completed
  AR->>RM: finalizeBinding(processStatus)
  RM-->>AR: structuredResult + evidence + diagnostics
  AR-->>EX: AgentRuntimeResult
  EX-->>EC: NodeOutcome
```

核心原则是：`submit_result accepted` 不等于节点完成；只有 Provider turn 正常完成且 binding finalize 后，结果才成为执行事实。

## 2. Result Contract

`AgentNodeExecutor` 根据节点配置生成 `AgentResultContract`：

```ts
interface AgentResultContract {
  submission: "required" | "optional" | "disabled";
  resultSchema?: JsonSchema;
  maxBytes: number;
  allowRevisions: boolean;
  evidence: {
    artifacts: boolean;
    metrics: boolean;
    issues: boolean;
  };
}
```

当前节点模式映射：

| 节点 result mode | submission | 行为 |
| --- | --- | --- |
| `structuredRequired` | `required` | 没有合法 submission 时节点失败 |
| `structuredOptional` | `optional` | 有 submission 使用结构化结果，否则返回 final text |
| `textOnly` | `disabled` | 不启用 `submit_result`，返回 final text |

业务 `result` 单独按节点的 `io.outputSchema` 校验。`status`、`summary`、`error` 与 `blocking` 是执行协议字段，不属于下游业务 Output Packet。

## 3. Binding 与信任边界

每次 Agent attempt 创建唯一 binding：

```text
binding = bindingId + sessionId + runId + nodeId + executionId + attempt
```

对 Provider 暴露的是：

- server name：`any-harness-runtime`；
- loopback Streamable HTTP URL：`http://127.0.0.1:{port}/mcp/{bindingId}`；
- 随机 bearer token；
- 本次 contract 开启的工具列表。

安全规则：

- run/node/execution identity 从 binding 注入，不接受 Agent 自报身份。
- token 使用加密安全随机数，鉴权比较使用 constant-time comparison。
- binding 带过期时间；finalize/close 后不可继续写入。
- HTTP 只监听 `127.0.0.1`，只接受 `POST`，请求体当前限制为 1 MiB。
- Runtime 不把 token 持久化到 `AgentStateStore`。
- 节点业务 MCP 禁止使用保留名称 `any-harness-runtime`。

Fake Connector 测试可通过同一 binding 的 in-process `invokeTool` 调用，不改变工具语义。

## 4. 工具契约

### 4.1 `submit_result`

```ts
{
  idempotencyKey: string;
  status: "pass" | "failure" | "partial" | "blocked";
  summary: string;
  result?: unknown;
  error?: { code: string; message: string; retryable: boolean };
  blocking?: { reason: string; requiredAction?: string };
}
```

校验规则：

- `pass`、`partial` 必须带 `result`。
- `failure` 必须带 `error`。
- `blocked` 必须带 `blocking`。
- `result` 必须满足 Output JSON Schema，且序列化大小不得超过 contract 的 `maxBytes`；当前 Agent Executor 设置为 256 KB。
- `idempotencyKey` 最长 128 字符，只接受字母、数字、`.`、`_`、`:`、`-`。

### 4.2 `register_artifact`

```ts
{
  idempotencyKey: string;
  kind: "patch" | "markdown" | "json" | "text" | "binary" | "other";
  path: string;
  label?: string;
  mediaType?: string;
}
```

Artifact 必须已经存在、必须是普通文件，并且其 `realpath` 必须位于当前 execution workspace 内；Runtime 保存 canonical path，拒绝目录和路径逃逸。

### 4.3 `report_metric`

```ts
{
  idempotencyKey: string;
  name: string;
  value: string | number | boolean;
  unit?: string;
}
```

### 4.4 `report_issue`

```ts
{
  idempotencyKey: string;
  severity: "info" | "warning" | "error";
  code?: string;
  message: string;
  details?: unknown;
}
```

只有 contract 中开启的工具会注册并注入 Provider。未知或未开启的工具调用必须失败。

## 5. 幂等与 Revision

每条写入以 `bindingId + idempotencyKey` 判重：

- 相同 key、相同 payload：返回已有记录，不重复产生业务副作用。
- 相同 key、不同 payload：返回 `IDEMPOTENCY_CONFLICT`。
- 新 key：生成下一 revision。
- 若不允许 revision，则已存在 accepted result 后拒绝新 submission。
- 若允许 revision，finalize 时最后一个 accepted revision 成为最终结果，之前 accepted revision 标记为 `superseded`。

无效 submission 也作为 `rejected` 诊断保留；它不能覆盖 accepted 结果。

## 6. 生命周期与 Finalization

```mermaid
stateDiagram-v2
  [*] --> created
  created --> active
  active --> finalized: completed + accepted result
  active --> closed: no final result / failure / cancel / timeout
  active --> expired: TTL reached
  finalized --> [*]
  closed --> [*]
  expired --> [*]
```

Finalization 规则：

1. `submit_result` 只把 submission 标记为 `accepted`。
2. Provider 继续正常完成 turn。
3. `processStatus === completed` 且存在 accepted submission 时，最后一条转为 `finalized`。
4. Provider failed/canceled/timed_out 时，accepted submissions 标记为 `orphaned`，不能驱动节点成功。
5. required 模式在首个 completed turn 后仍无 accepted submission 时，Codex Connector 在同一 thread 最多追加一次 recovery turn。
6. Recovery 后仍无结果，Executor 返回 `AGENT_RESULT_MISSING` 或最后一次 rejection 的错误码。

该设计避免 Agent 提前调用工具后继续失败，却被系统误判为成功。

## 7. 状态投影

Finalized structured result 由 `AgentNodeExecutor` 映射：

| Runtime result | NodeOutcome | Output |
| --- | --- | --- |
| `pass` | `succeeded` | `result` |
| `blocked` | `waiting` | 可选 `result` |
| `failure` | `failed` | 可选 `result` |
| `partial` | `failed` | `result` |

若 submission 为 optional/disabled 且没有 structured result，则节点成功并把 Agent final text 作为 Output。Execution Coordinator 不直接读取 Runtime MCP Store。

所有 accepted/rejected/finalized submission 以及 artifact/metric/issue 都映射为 canonical Agent events，进入 Execution event stream，供 UI 与审计投影使用。

## 8. 当前持久化

`AgentResultRepository` 面向 `AgentStateStore` 工作，逻辑记录包括：

- Runtime binding；
- result submission 与 diagnostics；
- artifact、metric、issue evidence。

当前 Node Platform 的 SQLite Adapter 把整个 `AgentState` 保存到 `platform_agent_state` JSON 文档中，而不是独立的 `agent_result_*` SQL 表。将来可以仅替换 Adapter，不改变 Runtime MCP contract。

## 9. 错误语义

错误应是稳定 code，而不是依赖字符串匹配。主要类别：

| Code | 含义 |
| --- | --- |
| `BINDING_NOT_FOUND` | binding 不存在 |
| `BINDING_CLOSED` | binding 已关闭或 finalized |
| `BINDING_EXPIRED` | binding 超时 |
| `AGENT_RESULT_INVALID` | 状态组合或 Output Schema 不合法 |
| `AGENT_RESULT_TOO_LARGE` | result 超过 contract 上限 |
| `AGENT_RESULT_SCHEMA_INVALID` | 节点声明的 JSON Schema 无法编译 |
| `IDEMPOTENCY_CONFLICT` | 同 key 被用于不同 payload |
| `ARTIFACT_PATH_OUTSIDE_WORKSPACE` | Artifact 路径逃逸 workspace |
| `ARTIFACT_NOT_FILE` | Artifact 不是文件 |

MCP 工具错误通过 `isError: true` 与结构化 `{ code, message, details }` 返回，同时写入 result diagnostics/event。

## 10. 测试要求

至少覆盖：

- contract 到 enabled tools 的映射。
- bearer token、binding scope、expiry 和 close。
- JSON Schema、状态组合和大小限制。
- 幂等 replay、conflict、revision 与 final selection。
- process failed/canceled/timed_out 时 accepted submission orphaning。
- required result recovery turn 与最终缺失错误。
- artifact realpath 校验和 workspace escape。
- evidence event 与持久化。
- Fake in-process 与 Codex Streamable HTTP 两条路径的一致语义。

## 11. 代码位置

```text
packages/oss/platform-node/src/agent/runtime-mcp/
  runtime-mcp-service.ts     # binding、HTTP MCP server、tools
  result-repository.ts       # lifecycle、idempotency、finalization
  schemas.ts                 # tool input schemas
  runtime-mcp-service.test.ts

packages/oss/platform-node/src/
  agent/core/runtime-service.ts
  agent/connectors/codex/connector.ts
  executors/agent/agent-node-executor.ts
  persistence/sqlite/agent-state-store.ts
```

对外保持 `Agent Runtime -> RuntimeMcpService -> AgentStateStore` 的依赖方向；MCP SDK、HTTP transport 和 SQLite 都不得进入 `execution-engine`。

## 12. 兼容策略

当前只支持新架构协议，不保留旧 stdout marker、final-text JSON 猜测、legacy harness/report 或旧 Runtime MCP payload 的兼容分支。若 contract 发生破坏性变化，应提升明确版本并提供离线 upgrade 工具，而不是在执行热路径长期双读。

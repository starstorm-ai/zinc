# Runtime MCP Structured Result 技术设计

> `0.3` 说明：本文的 `turn/completed + Runtime MCP structured result + typed outcome` 原则继续保留；result 如何组合进 Agent Output 并通过 Binding 传给下游，以 `workflow-dataflow.md` 为准。

日期：2026-07-15

状态：核心实现已完成。旧 Agent Report CLI、report dir 与 NDJSON 路径已删除，不提供兼容层。

## 1. 一句话定位

Runtime MCP 是 Any Harness 为每个 Agent execution 注入的系统 MCP server。Agent 使用它提交结构化业务结果、artifact、metric 和 issue；它不启动 Agent、不结束 turn，也不直接推进 workflow 状态。

Agent 节点的完整结束链路固定为：

```text
Codex turn/completed
  -> AgentRuntimeResult
  -> AgentNodeExecutor typed outcome
  -> Scheduler atomic transition
  -> downstream Flow Token
```

Runtime MCP structured result 是上述链路中的提交协议，不是完成信号。其中只有 `result` 是业务数据；`status / summary / error / blocking` 是执行报告字段。

## 2. 核心决策

1. `turn/completed` 是 Codex session 的 authoritative terminal signal。
2. `NodeExecutionOutcome` 是 Executor 与 Scheduler 之间唯一的状态迁移输入。
3. Runtime MCP `submit_result` 只保存 execution-scoped candidate result。
4. Agent 调用 `submit_result` 时不得直接更新 execution、node、run 或 token。
5. Scheduler 只在 executor 返回后，以单事务保存结果、迁移 execution、消费输入 token 并创建下游 token。
6. 不再提供 `harness` 命令、report dir、`events.ndjson`、localhost event sink 或结束后的文件扫描。
7. 不解析 Agent 最终自然语言来猜测 outcome；没有 structured result 时按节点 result policy 处理。
8. Runtime MCP 是 provider-neutral 能力。Codex、fake 和未来其他 Agent Server 通过 connector binding 接入同一内部协议。

## 3. 三类结果必须分离

```ts
type AgentProcessStatus = "completed" | "failed" | "canceled" | "timed_out";
type AgentReportedOutcome = "pass" | "failure" | "partial" | "blocked" | "unknown";
type VerificationStatus = "passed" | "failed" | "skipped" | "unknown";
```

- `AgentProcessStatus`：Agent Server/turn 的运行事实。
- `AgentReportedOutcome`：Agent 通过 Runtime MCP 提交的业务判断。
- `VerificationStatus`：Shell/Verify/Reviewer 等外部证据。

Execution State 只由 typed executor outcome 驱动。`AgentProcessStatus` 与 `AgentReportedOutcome` 是两类事实：turn 可以正常 `completed`，同时 Agent 报告业务任务 `failure`、`partial` 或 `blocked`；AgentNodeExecutor 再把二者映射为 execution 的 succeeded/failed/waiting 状态。

## 4. 模块边界

```text
Orchestration Engine
  -> ExecutionNodeExecutorPort
       -> AgentNodeExecutor
            -> AgentServicePort
                 -> Agent Runtime Service
                      -> AgentServerConnector
                      -> RuntimeMcpBindingPort
                      -> AgentResultRepositoryPort

Agent Server
  -> scoped Runtime MCP server
       -> AgentResultSinkPort
            -> Agent Result Repository
```

职责：

- Agent Runtime Service：管理 session、turn、Runtime MCP binding、结果提交持久化和 provider 事件。
- Runtime MCP server：校验工具输入、绑定调用上下文、幂等写入 candidate result。
- AgentNodeExecutor：组合 runtime result 和 structured result，执行节点 result policy，返回 typed outcome。
- Orchestration Engine：应用状态机、重试策略和 token 传播。
- Run Service：API facade，不读取 MCP 参数，不解释 Codex turn。

明确禁止：

- Runtime MCP 直接依赖 Orchestration Store。
- Connector 直接修改 Run/Execution 状态。
- Executor 自己创建下游 token。
- Agent 在 MCP 参数中自行声明可信的 `runId/nodeId/executionId`。

## 5. Execution-scoped Binding

每次 Agent execution 启动前创建唯一 binding：

```ts
interface RuntimeMcpBinding {
  bindingId: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  attempt: number;
  expiresAt: string;
  transport: RuntimeMcpTransportDescriptor;
  capabilities: RuntimeMcpCapabilities;
}
```

安全约束：

- `runId/nodeId/executionId` 由 binding 注入，不接受 tool arguments 覆盖。
- binding 只对单个 session/execution/attempt 有效。
- execution 终态或 session close 后立即拒绝新写入。
- transport 优先使用每 session 独立 stdio；若使用 loopback transport，必须使用随机 capability token 并限制来源。
- connector 只接收脱敏 transport descriptor，token 不写 Run Event 和 protocol diagnostic。
- retry 创建新 execution attempt binding，旧 binding 不复用。

Connector capability：

```ts
interface AgentRuntimeCapabilities {
  // existing capabilities...
  supportsMcp: boolean;
  supportsRuntimeMcpBinding: boolean;
}
```

Agent 节点要求 structured result，而 connector 不支持 Runtime MCP binding 时，执行必须在启动 turn 前 fail fast，不能静默退化为 prompt 文本解析。

### 5.1 Codex App Server Binding

本机 `codex-cli 0.134.0` 生成的 App Server schema确认：

- `thread/start.config` 接受 thread-scoped configuration overrides。
- `thread/start.developerInstructions` 可携带系统工具使用约定。
- `turn/start.outputSchema` 可以约束最终 assistant message。

Codex connector 的当前实现：

1. 为本地 Agent session 创建 Runtime MCP binding 和 stdio server descriptor。
2. 在 `thread/start.config` 的 `mcp_servers` 中注入 `any-harness-runtime` thread-scoped 配置，标记 server required，并只开放当前 contract 启用的工具。
3. 在 `developerInstructions` 中注入默认 result protocol guidance：每个 required 结果必须调用 `any-harness-runtime.submit_result`，assistant 文本不能替代提交；同时注入 custom result JSON Schema。
4. 再执行 `turn/start`，持续接收 `mcpToolCall` 和 `turn/completed`。
5. 若首个 completed turn 没有 accepted submission，在同一 thread 追加一次专用 recovery turn；如果仍未提交，则保留 `AGENT_RESULT_MISSING` 失败语义。

Recovery turn 是 connector 的有界协议修正，不是 workflow retry：它不增加节点 attempt、不生成下游 token，也不重新创建 Runtime MCP binding。最多执行一次，避免模型忽略工具约定时形成无限循环。

App Server 可能把 MCP tool call 转换为 `mcpServer/elicitation/request`。Connector 只对 `serverName` 精确匹配当前 execution-scoped Runtime MCP binding 的请求自动返回 accept；该 server 的 URL、Bearer token 和 enabled tools 都由 Runtime 生成。任何业务 MCP、命令、文件、权限或用户输入请求都不得使用这条自动批准路径。

禁止通过 `config/value/write` 修改全局 Codex 配置，也不依赖 `config/mcpServer/reload` 在并发 session 之间切换 binding；这会产生跨 run 污染和竞态。

`turn/start.outputSchema` 只可作为 connector 优化，用来约束 final assistant message 或提供无 MCP 的普通结构化文本输出。它不能替代 required Runtime MCP submission，也不能成为状态迁移信号，原因是：

- canonical result contract 必须跨 connector 一致。
- artifact/metric/issue 需要 session 内实时工具通道。
- final message 与 MCP submission 可能同时存在，只有 finalized submission 是 structured business result。

## 6. Runtime MCP Tools

系统 server id 固定为 `any-harness-runtime`。它与 workflow/profile 配置的业务 MCP server 分开管理，用户不能用普通 `allowedTools` 规则冒充或替换它。

首期工具：

```text
any-harness-runtime.submit_result
any-harness-runtime.register_artifact
any-harness-runtime.report_metric
any-harness-runtime.report_issue
```

### 6.1 submit_result

```ts
interface SubmitAgentResultInput {
  idempotencyKey: string;
  status: "pass" | "failure" | "partial" | "blocked";
  summary: string;
  result?: unknown;
  error?: { code: string; message: string; retryable: boolean };
  blocking?: { reason: string; requiredAction?: string };
}

interface SubmitAgentResultResponse {
  accepted: true;
  submissionId: string;
  revision: number;
  executionId: string;
}
```

规则：

- `summary` 必填并限制长度。
- `status=pass/partial` 时必须提交 `result`；`failure` 必须提交 `error`；`blocked` 必须提交 `blocking`。
- `result` 必须满足 Agent Node 的 `io.outputSchema` 和 byte limit。
- 同一 binding 下允许多次提交；turn 结束时使用最后一个 accepted revision。
- 相同 `idempotencyKey + payload hash` 重试返回已有记录。
- 相同 `idempotencyKey` 携带不同 payload 返回 conflict，不覆盖原记录。
- accepted 只表示候选结果已保存，不表示 node succeeded。

固定 MCP 工具 Schema 与用户定义的业务 Schema 是两层不同的契约：

```text
固定 submit_result Schema
  └─ result value --[Agent io.outputSchema 校验]--> accepted submission
```

用户在 Inspector 中只编辑 `io.outputSchema`，不能查看或修改 `status / summary / result / error / blocking` 这层协议结构。

### 6.2 register_artifact

```ts
interface RegisterArtifactInput {
  idempotencyKey: string;
  kind: "patch" | "markdown" | "json" | "text" | "binary" | "other";
  path: string;
  label?: string;
  mediaType?: string;
}
```

- path 必须位于当前 execution workspace 内。
- MCP server 解析 canonical path 并执行 ownership/path traversal 校验。
- 工具只登记 artifact reference；artifact snapshot/归档由 Artifact/Git Service 完成。

### 6.3 report_metric

```ts
interface ReportMetricInput {
  idempotencyKey: string;
  name: string;
  value: string | number | boolean;
  unit?: string;
}
```

Metric 是观测数据，不参与状态迁移，除非后续 If/Verify 节点显式读取。

### 6.4 report_issue

```ts
interface ReportIssueInput {
  idempotencyKey: string;
  severity: "info" | "warning" | "error";
  code?: string;
  message: string;
  details?: unknown;
}
```

Issue 不自动 fail execution。是否失败由 typed executor outcome、验证节点或显式控制流决定。

## 7. Agent Node Result Contract

Workflow DSL `0.3` 的 Agent 配置只声明结果模式，删除旧 `harness` 配置：

```ts
interface AgentResultConfig {
  mode: "structuredRequired" | "structuredOptional" | "textOnly";
}
```

语义：

- `textOnly`：不要求 `submit_result`，节点 Output 是最终 assistant 文本。
- `structuredOptional`：注入工具；未提交时 execution 仍可 succeeded，并以文本作为非结构化 Output。
- `structuredRequired`：必须存在合法 accepted submission；否则 executor 返回 typed failed。
- Agent 业务 `io.outputSchema` 与 MCP 工具 Schema 分离；Runtime 只用前者校验固定 `submit_result` 协议中的 `result` 值。
- `submit_result` 的 status/summary/result/error/blocking Schema 固定且不可由 Inspector 编辑。
- 内部 `AgentResultContract` 负责 max bytes、revision 与 evidence tools；这些不是业务 Output Schema 字段。

当模式为 `textOnly` 且 evidence tools 全部关闭时，不需要创建 Runtime MCP binding。Optional capability 不可用时，run preflight 必须记录明确 warning 和 resolved execution capability；required capability 不可用时必须 fail fast，不能在运行中静默降级。

Runtime MCP 使用说明由 Agent Runtime 自动作为 system tool guidance 注入，不再通过 `appendHarnessInstructions` 修改业务 prompt。

## 8. Runtime 与 Executor Contract

### 8.1 Agent Runtime Result

```ts
interface AgentStructuredResult {
  submissionId: string;
  revision: number;
  status: "pass" | "failure" | "partial" | "blocked";
  summary: string;
  result?: unknown;
  error?: { code: string; message: string; retryable: boolean };
  blocking?: { reason: string; requiredAction?: string };
  submittedAt: string;
}

interface AgentRuntimeResult {
  processStatus: "completed" | "failed" | "canceled" | "timed_out";
  protocolSessionId?: string;
  threadId?: string;
  turnId?: string;
  outputText: string;
  structuredResult?: AgentStructuredResult;
  structuredResultDiagnostics?: {
    acceptedCount: number;
    rejectedCount: number;
    lastRejection?: AgentResultValidationError;
  };
  error?: AgentRuntimeError;
  metadata?: Record<string, unknown>;
}
```

Runtime Service 只有在收到 provider terminal event 后 resolve `runTurn()`：

- Codex：`turn/completed`。
- fake：模拟同一 canonical terminal event。
- 未来 connector：必须映射到相同 terminal result。

`structuredResult` 是 terminal 时刻最后一个 accepted candidate 的 snapshot。被 schema 拒绝的调用不会进入该字段，只进入 diagnostics 和审计事件。Runtime Service 不根据 `status` 修改 provider 的 `processStatus`。

### 8.2 Typed Node Execution Outcome

当前 executor 契约已经替换旧 `completed | waiting + throw`：

```ts
type NodeExecutionOutcome<TOutput = unknown> =
  | { status: "succeeded"; output: TOutput; agentReport?: AgentExecutionReport }
  | { status: "failed"; output?: TOutput; error: ExecutionError; retryable: boolean; agentReport?: AgentExecutionReport }
  | { status: "canceled"; output?: TOutput; agentReport?: AgentExecutionReport }
  | { status: "waiting"; output?: TOutput; reason: string; agentReport?: AgentExecutionReport };

interface AgentExecutionReport {
  status: "pass" | "failure" | "partial" | "blocked" | "unknown";
  summary: string;
  processStatus?: "completed" | "failed" | "canceled" | "timed_out";
  structured: boolean;
}
```

这里最重要的边界是：`outcome.output` 只等于 finalized `structuredResult.result`，而 `status / summary / processStatus` 放在 `agentReport` 中。Run Service 把前者保存为业务 Output Packet，把后者投影到 Execution/Trace；二者不会重新合成一个给下游使用的 envelope。

Executor 对可预期结果返回 typed outcome。只有 bug、存储不可用等不可预期异常可以 throw；Registry boundary 必须将异常规范化为 `ExecutionError`。

### 8.3 Mapping Rules

| processStatus | result policy | structured result | typed outcome |
|---|---|---|---|
| completed | textOnly | 任意 | succeeded，文本 Output |
| completed | structuredOptional | 缺失 | succeeded，文本 Output，report unknown |
| completed | structuredOptional/Required | 合法 `status=pass` | succeeded，`result` 成为业务 Output |
| completed | structuredOptional/Required | 合法 `status=failure/partial` | failed，存在时 `result` 成为 partial business Output |
| completed | structuredOptional/Required | 合法 `status=blocked` | waiting，存在时 `result` 成为 partial business Output |
| completed | structuredRequired | 缺失 | failed，`AGENT_RESULT_MISSING` |
| completed | structuredRequired | 只有 rejected、没有 accepted | failed，返回最后一个 rejection code |
| failed | 任意 | 任意 | failed，按 runtime error 判断 retryable |
| timed_out | 任意 | 任意 | failed，`AGENT_TIMEOUT` |
| canceled | 任意 | 任意 | canceled |

Agent 报告 `failure/partial` 时进入 failure 语义，`blocked` 时进入 waiting；只有 `pass` 进入 success。`processStatus=completed` 只表示 provider turn 正常结束，并不覆盖 Agent 报告的任务语义。

## 9. 完整时序

```mermaid
sequenceDiagram
  participant S as Scheduler
  participant E as AgentNodeExecutor
  participant R as Agent Runtime
  participant C as Codex App Server
  participant M as Runtime MCP
  participant DB as Stores

  S->>E: execute(execution context)
  E->>R: runTurn(result contract)
  R->>M: create scoped binding
  R->>C: thread/start(config scoped MCP) + turn/start
  C->>M: submit_result(candidate)
  M->>DB: validate and idempotently persist
  M-->>C: accepted(revision)
  C-->>R: turn/completed
  R->>DB: read latest accepted result
  R-->>E: AgentRuntimeResult
  E-->>S: typed succeeded/failed/canceled
  S->>DB: atomic execution transition + result + event + token propagation
```

关键顺序：

1. `submit_result` 可以发生多次，但只产生 candidate revision。
2. `turn/completed` 之前 executor 不返回 succeeded。
3. `turn/completed` 后 Runtime MCP binding 关闭，不再接受写入。
4. Executor 根据 result policy 生成 typed outcome。
5. Scheduler 事务提交后，下游才能读取 output。

## 10. Scheduler 原子提交

收到 typed outcome 后，Scheduler 是唯一状态写入者。

成功事务必须同时：

- execution `running -> succeeded`。
- 保存 `structuredResult.result` 对应的业务 Output Packet。
- 把 `status / summary / processStatus` 保存为 Execution/Trace 元数据。
- 写 `execution.completed` 和 UI projection `node.completed`。
- consume input Flow Token。
- create downstream Flow Token 或 Join arrival。
- 更新 RunNode projection。

失败、取消使用同样的单事务原则。Runtime MCP submission 不参与 token transaction，也不能提前唤醒 scheduler。

## 11. Persistence

新增 Agent Runtime 持久化对象：

```ts
interface AgentResultSubmissionRecord {
  id: string;
  bindingId: string;
  sessionId: string;
  executionId: string;
  idempotencyKey: string;
  revision: number;
  status: "accepted" | "rejected" | "superseded" | "finalized" | "orphaned";
  resultStatus?: "pass" | "failure" | "partial" | "blocked";
  summary?: string;
  resultJson?: unknown;
  resultErrorJson?: unknown;
  blockingJson?: unknown;
  payloadHash: string;
  errorJson?: unknown;
  createdAt: string;
  finalizedAt?: string;
}
```

建议表：

- `agent_runtime_bindings`
- `agent_result_submissions`
- `agent_result_metrics`
- `agent_result_issues`
- `agent_result_artifacts`

约束：

- unique `(binding_id, idempotency_key)`。
- unique `(binding_id, revision)`。
- 所有记录必须带 `executionId`，支持 Loop iteration 和 Parallel branch 隔离。
- `turn/completed` 后选中的 submission 标记 finalized，其余 accepted revision 标记 superseded。
- turn 失败或取消时保留 submission 作为诊断证据并标记 orphaned，不作为下游 output。
- 大 payload 和 artifact 内容进入 Artifact Store，关系表只保存 metadata/reference。

Agent Runtime Store 与 Orchestration Store 不要求分布式事务：Runtime Store 先持久化 terminal result/finalized submission；Scheduler 事务再把 immutable `result` snapshot 写入业务 Output Packet，并把协议状态投影到 Execution/Trace。若两步之间崩溃，恢复器根据 session/execution id 重建同一个 typed outcome；下游只能读取已经提交到 Orchestration Store 的业务 Output Packet。

## 12. Events 与 UI

标准 Run Events：

```text
agent.result.submitted
agent.result.finalized
agent.result.rejected
agent.metric.created
agent.issue.created
artifact.created
agent.runtime.binding.created
agent.runtime.binding.closed
```

事件必须带 `sessionId` 和 `executionId`。不在 Run Event 中保存 binding secret。

Runtime MCP 只写 Agent Runtime repository，并把 canonical event 交给 `AgentNodeExecutor.onEvent`；最终 Run Event 仍由 orchestration context 分配 sequence 和持久化。Runtime MCP 不能直接写 Run Event Store。

UI：

- Agent trace 同时展示 turn 状态和 structured result。
- Runtime MCP 调用仍作为 MCP call 展示。
- Loop 中按 execution/iteration 分组 result。
- Parallel 中按 scope/branch 分组，禁止把 sibling result 合并成一个“最后结果”。
- `submitted` 标签不能显示成 node completed；只有 Scheduler 的 `execution.completed/node.completed` 表示完成。

## 13. Failure、Retry 与恢复

- Agent 提交结果后 turn failed：execution failed，submission orphaned。
- `turn/completed` 到 executor 返回之间崩溃：恢复时从持久化 terminal runtime result 和 finalized submission 重建 typed outcome。
- Executor 返回后、Scheduler 提交前崩溃：Scheduler 按 execution command id 幂等重放原子事务。
- retry 使用新 attempt/binding；旧 attempt 的 result 不得被新 attempt 读取。
- Runtime MCP 暂时不可用且 submission required：启动前 fail，错误码 `RUNTIME_MCP_UNAVAILABLE`。
- submission optional 时是否允许无 MCP capability 必须在 publish/run preflight 明确；不得在运行中静默改变已发布语义。

## 14. Security

- MCP tool 参数使用 Zod/JSON Schema 双层校验。
- summary、issue、metric 和 result 都有独立大小限制。
- artifact path canonicalize 后验证 workspace ownership。
- 不允许提交 secret/token/env snapshot。
- 结构化数据在进入 Event Store 前执行统一 redaction。
- binding secret 只存在内存或受保护 credential store。
- 工具调用审计记录 provider item id、session id、execution id 和 payload hash。
- Agent 不能通过提交 `status=pass` 绕过 Verify/Approval。

## 15. Testing

单元测试：

- generic schema、custom output schema 和 byte limit。
- binding scope、过期和终态拒写。
- idempotency replay 与 conflict。
- revision/finalization/orphan rules。
- process status + result policy 到 typed outcome 的完整矩阵。

Connector 测试：

- Codex turn 能看到 scoped Runtime MCP server。
- MCP `submit_result` 映射为 canonical MCP call 并正确持久化。
- `turn/completed` 发生后 binding 关闭。
- fake connector 复用同一 Runtime MCP contract，不走测试专用捷径。

编排集成测试：

- Agent submitted + turn completed -> execution succeeded -> downstream token。
- required missing -> failed，不能创建 success edge token。
- submitted 后 turn failed -> orphaned，不能推进下游。
- duplicate MCP request 不重复 artifact/metric/result。
- Loop 多 iteration 和 Parallel 多 branch 的 result 不串写。
- 在 finalize/atomic token commit 各阶段模拟崩溃并恢复。

真实 Codex E2E：

- 使用 opt-in profile 启动 `codex app-server`。
- 要求 Agent 调用 `any-harness-runtime.submit_result`。
- 断言 App Server `turn/completed`、finalized result、typed outcome 和下游 token 的顺序。

## 16. 当前代码组织

```text
src/main/agents/
  core/
    runtime-service.ts
    runtime-repository.ts
  runtime-mcp/
    runtime-mcp-service.ts
    result-repository.ts
    schemas.ts
    runtime-mcp-service.test.ts
  connectors/
    codex/
    fake/

src/main/nodes/
  core/
    node-executor.ts
  agent/
    agent-node-executor.ts
    agent-result-policy.ts
```

Runtime MCP 实现位于 `agents/runtime-mcp`，因为它绑定 Agent session 和 connector capability；状态迁移逻辑仍位于 orchestration 层。

## 17. Breaking Migration（已完成）

本次迁移不做兼容：

1. 删除 `src/cli/harness`。
2. 删除 `HarnessRuntimePort`、Harness Runtime Service 和 composition root 注入。
3. 删除 Agent Node `harness`、`appendHarnessInstructions`、`requireReport`、`doneCommandRequired` 配置。
4. 新增 Agent Node `result` 配置。
5. 删除 `HARNESS_*` env、report dir、NDJSON reader 和文件恢复逻辑。
6. `AgentRuntimeResult` 增加 `structuredResult`。
7. `NodeExecutionOutcome` 升级为 succeeded/failed/canceled/waiting typed union。
8. Agent session、result、message、tool、MCP 全部关联 `executionId`。
9. Scheduler 原子应用 typed outcome 和 token propagation。
10. 删除旧 CLI 文档、测试、package script 和打包入口。

SQLite runtime schema version `5` 会在首次启动时清理旧 workflow、version、run、execution 与 agent runtime history。含旧字段的数据不做归一化或兼容，必须按当前 DSL `0.3` 契约重新创建并发布。

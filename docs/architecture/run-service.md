# Run Service 技术设计

日期：2026-07-15

## 1. 一句话定位

Run Service 负责某次 workflow 执行的生命周期。它是执行编排的门面服务，负责状态推进、调度、事件持久化和结果组合，但不直接实现 agent server、安装流程、Git 底层命令或 workflow 编辑。

## 2. 新架构边界

新设计把 agent 相关能力拆成三块：

- Setup Service：安装、探测、启动本地 agent CLI/server，维护 agent profile。
- Agent Runtime Service：通过 Codex App Server、OpenCode server 或 fake server 执行 agent session。
- Agent Report CLI：独立 CLI，供 agent 在任务中或结束前上报 outcome、summary、artifact、metric、issue。

Run Service 只编排它们：

- 从 Workflow Service 读取 published version。
- 从 store/profile 中找到 agent profile。
- 调用 Harness Runtime 准备 report dir、token、env 和 instructions。
- 调用 Agent Runtime Service 启动 agent session。
- 消费 agent runtime events。
- 消费 Agent Report CLI events。
- 根据状态机更新 run/node。

## 3. 职责边界

Run Service 负责：

- 创建 run。
- 加载 immutable workflow version。
- 初始化 run workspace。
- 初始化每个 node 的 run record。
- 驱动 graph scheduler。
- 控制并发。
- 调用 node executor。
- 写入 run/node/event/artifact 记录。
- 消费 agent session 事件。
- 消费 agent report events。
- 暂停、继续、取消、重跑节点、从指定节点恢复。
- 向 UI 推送实时状态和事件。

明确不做：

- 不编辑 workflow 定义。
- 不安装 agent CLI 或 agent server。
- 不直接拼接 Codex/OpenCode CLI 命令。
- 不直接连接 Codex/OpenCode 私有协议。
- 不直接执行 git 命令。
- 不定义状态机规则。
- 不把 agent 自报直接等同于节点成功。

## 4. 依赖关系

Run Service 可以依赖：

- Workflow Service：读取 published workflow version。
- State Machine：判断 run/node 状态迁移是否合法。
- Agent Runtime Service：执行 agent node session。
- Harness Runtime：创建 Agent Report CLI 上下文，读取 report events。
- Shell Runner：执行 shell/verify 节点。
- Git Service：workspace、diff、checkpoint。
- StorePort：持久化 run/node/event。
- EventEmitter/IPC/WebSocket：推送事件给 UI。

Run Service 不依赖：

- Setup Service 的安装动作。
- Codex/OpenCode connector 具体实现。
- Agent Report CLI 内部代码。
- Workflow draft graph。

如果 run 开始时发现 profile 不可用，Run Service 应 fail fast，并返回 setup required 类型错误；不要在 run 内自动安装。

## 5. 核心对象

```ts
interface RunRecord {
  id: string;
  workflowId: string;
  workflowVersionId: string;
  status: RunStatus;
  inputJson: Record<string, unknown>;
  workspaceRoot: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
}

interface RunNodeRecord {
  id: string;
  runId: string;
  workflowNodeId: string;
  name: string;
  type: WorkflowNodeType;
  status: NodeStatus;
  attempt: number;
  processStatus?: "completed" | "failed" | "canceled" | "timed_out";
  agentReportedOutcome?: "success" | "partial" | "blocked" | "failed" | "unknown";
  verificationStatus?: "passed" | "failed" | "skipped" | "unknown";
  qualityStatus?: "passed" | "failed" | "needs_review" | "unknown";
  outputJson?: unknown;
  errorJson?: unknown;
  startedAt?: string;
  endedAt?: string;
}
```

字段语义：

- `status`：编排层状态，由状态机约束。
- `processStatus`：agent server session 或 shell process 的事实。
- `agentReportedOutcome`：Agent Report CLI 的最终自报。
- `verificationStatus`：测试、lint、reviewer、schema check 等验证结果。
- `qualityStatus`：Run Service 根据多个信号组合得到的质量裁决。

这几个字段不能混用。

## 6. API 设计

```ts
interface RunService {
  createRun(input: CreateRunInput): Promise<RunRecord>;
  startRun(runId: string): Promise<void>;
  createAndStart(input: CreateRunInput): Promise<RunRecord>;

  getRun(runId: string): Promise<RunRecord>;
  listRuns(query?: RunListQuery): Promise<RunRecord[]>;
  getRunGraph(runId: string): Promise<RunGraphSnapshot>;
  getRunEvents(runId: string, cursor?: string): Promise<RunEventPage>;

  cancelRun(runId: string, reason?: string): Promise<void>;
  retryNode(runId: string, workflowNodeId: string): Promise<void>;
  resumeFromNode(runId: string, workflowNodeId: string): Promise<void>;
  resolveApproval(runId: string, nodeId: string, decision: ApprovalDecision): Promise<void>;
}
```

Pause/resume 可以后续补；MVP 当前重点是 cancel、retry、resume from node、approval resolution。

## 7. 创建和启动流程

```mermaid
sequenceDiagram
  participant UI
  participant RunSvc
  participant WorkflowSvc
  participant GitSvc
  participant Store
  UI->>RunSvc: createAndStart(workflowId, input)
  RunSvc->>WorkflowSvc: listVersions/get latest published
  WorkflowSvc-->>RunSvc: WorkflowVersionRecord(dslJson)
  RunSvc->>Store: insert run(status=created)
  RunSvc->>Store: insert run_nodes(pending/ready start)
  RunSvc->>GitSvc: prepareRunWorkspace(...)
  GitSvc-->>RunSvc: workspace
  RunSvc->>Store: run.status=running
  RunSvc->>RunSvc: continue scheduler
```

如果使用显式 `workflowVersionId`，Run Service 应直接读取指定 version；如果使用 `workflowId`，应选择最新 published version。

## 8. Scheduler

Scheduler 职责：

- 根据 DSL edges 和当前节点状态找出 ready nodes。
- 控制 workflow 全局并发。
- 根据 node type 分发 executor。
- 处理 `if` 的 true/false outlet。
- 处理 `parallel` 分支。
- 处理 `join` 等待策略。
- 处理 `loop` 受控循环。
- 在节点完成、失败、等待、跳过后继续推进。

Scheduler 不直接调用 agent server。它只调用对应 executor。

## 9. Node Executors

建议 executor：

- `StartNodeExecutor`：标记开始节点完成。
- `AgentNodeExecutor`：调用 Agent Runtime Service。
- `ShellNodeExecutor`：调用 Shell Runner。
- `VerifyNodeExecutor`：当前可复用 Shell Runner，未来扩展 reviewer/schema/diff rule。
- `IfNodeExecutor`：运行受限表达式。
- `ParallelNodeExecutor`：打开分支。
- `JoinNodeExecutor`：检查等待策略。
- `LoopNodeExecutor`：检查 condition/maxIterations。
- `ApprovalNodeExecutor`：写 approval request，并把节点置为 waiting。
- `ReportNodeExecutor`：聚合上游结果生成 markdown artifact。

## 10. Agent Node Refine

Agent Node 执行拆成四个阶段：

1. 准备上下文。
2. 启动 agent session。
3. 消费 runtime events 和 report events。
4. 组合结果并推进状态。

### 10.1 准备上下文

Run Service/Harness Runtime 创建：

- session token。
- report dir。
- event sink。
- Agent Report CLI 路径。
- report instructions。
- env。

Run Service 渲染 prompt，并把 report instructions 附加给 agent。

### 10.2 启动 agent session

Run Service 调用：

```ts
const session = await agentRuntime.startSession({
  runId,
  nodeId,
  profile,
  prompt,
  workspaceRoot,
  timeoutSec,
  env,
  permissions,
  reportInstructions
});
```

当前代码中，Run Service 调用结构化 runtime API：

```ts
await agents.runTurn({
  runId,
  nodeId,
  profile,
  prompt,
  cwd: graph.run.workspaceRoot,
  timeoutSec,
  env,
  onEvent
});
```

`AgentRuntimeService` 创建标准 agent session、按 `runtimeKind` 选择 Codex App Server 或 fake connector、消费结构化 runtime events，并写入 session、message、tool call、MCP call、protocol event 和 server request 表。Run Service 不再消费 stdout 文本桥接；它将事件写为 `agent.*` 或 `agent.protocol.*` RunEvent。

Run Service 监听 `session.events`，写入标准 run events：

- `agent.message`
- `agent.tool.call`
- `agent.mcp.call`
- `agent.server.request`
- `agent.error`
- `agent.protocol.<method>`

### 10.3 消费 Agent Report CLI

Agent Report CLI events 可以通过两条路径进入 Run Service：

- 实时 event sink。
- 节点结束后读取 report dir。

Run Service 统一转成：

- `agent.reported`
- `agent.metric.created`
- `agent.issue.created`
- `artifact.created`
- `agent.report.created`

如果同一节点多次 `done`，最后一次为最终自报。

### 10.4 推进状态

状态推进优先看 agent session result：

```ts
function mapAgentRuntimeResult(result: AgentRuntimeResult): NodeMachineEvent {
  if (result.processStatus === "completed") return "SUCCEED";
  if (result.processStatus === "canceled") return "CANCELED";
  return "FAIL";
}
```

`SUCCEED` 只表示 agent session 正常完成。质量裁决另算：

```txt
qualityStatus = combine(processStatus, agentReportedOutcome, verificationStatus)
```

## 11. 质量裁决

建议组合规则：

| `processStatus` | `agentReportedOutcome` | `verificationStatus` | `qualityStatus` |
|---|---|---|---|
| completed | success | passed | passed |
| completed | success | failed | failed |
| completed | partial | unknown/skipped | needs_review |
| completed | blocked | unknown/skipped | needs_review |
| completed | unknown | passed | passed |
| completed | unknown | unknown/skipped | unknown |
| failed | 任意 | 任意 | failed |
| timed_out | 任意 | 任意 | failed |
| canceled | 任意 | 任意 | unknown |

`qualityStatus` 不替代 `NodeStatus`。UI 可以同时展示“编排成功”和“质量需要复核”。

## 12. Event Store

Run Service 是 run event 的唯一持久化入口。其他服务返回事件或回调，但最终由 Run Service 写入 store。

```ts
type RunEventType =
  | "run.created"
  | "run.started"
  | "run.completed"
  | "run.failed"
  | "run.canceled"
  | "node.ready"
  | "node.started"
  | "node.output"
  | "node.completed"
  | "node.failed"
  | "node.waiting"
  | "node.skipped"
  | "approval.requested"
  | "approval.resolved"
  | "agent.message"
  | "agent.tool_call"
  | "agent.permission_request"
  | "agent.reported"
  | "agent.metric.created"
  | "agent.issue.created"
  | "agent.report.created"
  | "artifact.created"
  | "workspace.inspected"
  | "workspace.diff.created"
  | "verification.completed";
```

事件设计原则：

- event payload 可以保留原始 metadata，但必须脱敏。
- 大输出要截断或落 artifact。
- 事件顺序由 Run Service 分配 sequence。

## 13. 失败处理

节点失败策略：

- `failFast`：节点失败后 run 失败。
- `continueOnError`：节点失败但记录 output/error，继续下游。
- `retry`：按节点 retry policy 重试。
- `fallback`：跳转到指定 fallback node。

Run 失败原则：

- 非受控异常必须进入 `failed`。
- 取消必须进入 `canceling -> canceled`，并等待 agent session、shell process 和 Git 操作收敛。
- approval timeout 根据节点策略进入 rejected、failed 或 fallback。
- agent session `completed` 但未调用 Agent Report CLI 不算失败，只记录 `agentReportedOutcome = unknown`。
- agent 自报 `success` 但验证失败，不能当作任务成功；应由 verifier/if/approval 等节点决定后续分支。
- profile 不可用时不要自动安装，返回 setup required。

## 14. 并发控制

并发层级：

- workflow 全局 `settings.maxConcurrency`。
- parallel node `config.maxConcurrency`。
- agent profile `maxConcurrentSessions`。
- agent runtime/server 能力限制。
- OS 资源限制。

实现建议：

```ts
class ConcurrencyLimiter {
  acquire(scope: string, limit: number): Promise<ReleaseFn>;
}
```

Scope 示例：

- `workflow:{runId}`
- `parallel:{runId}:{nodeId}`
- `agent-profile:{profileId}`
- `agent-runtime:{runtimeKind}`

## 15. 目录结构建议

```txt
src/main/runs/
  run-service.ts
  run-repository.ts
  run-event-store.ts
  graph-scheduler.ts
  run-broadcaster.ts
  quality/
    combine-quality-status.ts
  executors/
    start-node-executor.ts
    agent-node-executor.ts
    shell-node-executor.ts
    verify-node-executor.ts
    if-node-executor.ts
    parallel-node-executor.ts
    join-node-executor.ts
    loop-node-executor.ts
    approval-node-executor.ts
    report-node-executor.ts
```

## 16. 与其他模块的契约

Workflow Service：

- 只读取 published version。
- 不读取 draft graph 执行。

Agent Runtime Service：

- Run Service 传入 profile、prompt、workspace、env、permissions、timeout。
- Agent Runtime Service 返回 session events 和 result。
- Run Service 不依赖具体 agent 类型。
- Agent Runtime Service 不判断任务质量。

Harness Runtime / Agent Report CLI：

- Harness Runtime 创建 token/report dir/instructions。
- Agent Report CLI 写 report events。
- Run Service 消费 report events 并更新 `agentReportedOutcome`、artifact、metric、issue。
- Agent Report CLI 不推进状态机。

Setup Service：

- Setup Service 维护本地 agent runtime 安装和 profile。
- Run Service 不做 install/update。
- profile unavailable 时 Run Service 返回 setup required。

Git Service：

- `prepareRunWorkspace`
- `createCheckpoint`
- `getDiff`
- `cleanupRunWorkspace`

Shell Runner：

- 执行 shell/verify 命令。
- 返回 processStatus、stdout、stderr、exitCode。

State Machine：

- 每次状态迁移前调用状态机。
- 状态机拒绝时不写入 DB。

## 17. 测试策略

单元测试：

- ready node 计算。
- if/parallel/join/loop token 传播。
- retry policy。
- cancel 状态收敛。
- `processStatus + agentReportedOutcome + verificationStatus` 质量裁决。
- profile unavailable -> setup required。

集成测试：

- fake Workflow Service + fake Agent Runtime + fake Harness Runtime。
- create -> start -> agent completed -> report done -> node completed。
- agent completed 但没有 report -> `agentReportedOutcome = unknown`。
- agent failed -> retry -> success。
- agent permission request -> approval -> continue。
- parallel branches -> join。
- approval waiting -> resolved -> continue。
- verifier failed 后质量裁决 failed。

真实 Codex/OpenCode server 的测试放在 Agent Runtime connector integration tests，不放在 Run Service 核心测试里。

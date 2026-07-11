# Run Service 技术实现与代码设计

日期：2026-07-12

## 1. 职责边界

Run Service 负责“某次 workflow 执行”的生命周期，是执行编排的门面服务。

它的核心职责：

- 创建 run。
- 加载 immutable workflow version。
- 初始化 run workspace。
- 驱动 Graph Scheduler。
- 写入 run/node/event/artifact 记录。
- 暂停、继续、取消、重跑节点、从失败处恢复。
- 向 UI 推送实时状态和事件。

明确不做：

- 不编辑 workflow 定义。
- 不直接拼接 agent CLI 命令。
- 不直接执行 git 命令。
- 不定义状态机规则。

Run Service 调用 Agent Adapter Service 和 Git Service，但不接管它们内部实现。

## 2. 依赖关系

Run Service 可以依赖：

- Workflow Service：读取 published workflow version。
- State Machine：创建 run/node 状态机实例，判断状态迁移是否合法。
- Agent Adapter Service：执行 agent 节点。
- Git Service：创建 worktree、生成 diff、checkpoint、清理。
- Harness CLI/Runtime：接收 agent 在节点内主动上报的结构化结果。
- SQLite event store。
- IPC/WebSocket/EventEmitter：推送事件给 UI。

Run Service 不被 Workflow Service 依赖。

## 3. 核心对象

```ts
interface RunRecord {
  id: string;
  workflowId: string;
  workflowVersionId: string;
  status: RunStatus;
  inputJson: unknown;
  workspaceRoot: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
}

interface RunNodeRecord {
  id: string;
  runId: string;
  workflowNodeId: string;
  status: NodeStatus;
  attempt: number;
  inputJson?: unknown;
  outputJson?: unknown;
  processStatus?: AgentProcessStatus;
  agentReportedOutcome?: AgentReportedOutcome;
  verificationStatus?: VerificationStatus;
  errorJson?: unknown;
  startedAt?: string;
  endedAt?: string;
}

type RunStatus =
  | "created"
  | "preparing"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "canceling"
  | "canceled";

type NodeStatus =
  | "pending"
  | "ready"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "skipped"
  | "canceling"
  | "canceled";

type AgentProcessStatus = "completed" | "failed" | "canceled" | "timed_out";
type AgentReportedOutcome = "success" | "partial" | "blocked" | "failed" | "unknown";
type VerificationStatus = "passed" | "failed" | "skipped" | "unknown";
```

节点 `status` 是编排层状态，由 State Machine 约束；`processStatus` 是 CLI 进程事实；`agentReportedOutcome` 是 agent 通过 Harness CLI 的自报；`verificationStatus` 是测试、lint、reviewer、schema check 等外部验证结果。四者不能混用。

## 4. API 设计

```ts
interface RunService {
  createRun(input: CreateRunInput): Promise<RunRecord>;
  startRun(runId: string): Promise<void>;
  createAndStart(input: CreateRunInput): Promise<RunRecord>;

  getRun(runId: string): Promise<RunRecord>;
  listRuns(query: RunListQuery): Promise<RunRecord[]>;
  getRunGraph(runId: string): Promise<RunGraphSnapshot>;
  getRunEvents(runId: string, cursor?: string): Promise<RunEventPage>;

  pauseRun(runId: string): Promise<void>;
  resumeRun(runId: string): Promise<void>;
  cancelRun(runId: string): Promise<void>;

  retryNode(runId: string, workflowNodeId: string): Promise<void>;
  resumeFromNode(runId: string, workflowNodeId: string): Promise<void>;
  resolveApproval(runId: string, nodeId: string, decision: ApprovalDecision): Promise<void>;
  appendHarnessReport(input: HarnessReportInput): Promise<void>;
}
```

## 5. 创建 Run 流程

```mermaid
sequenceDiagram
  participant UI
  participant RunSvc
  participant WorkflowSvc
  participant GitSvc
  participant Store
  UI->>RunSvc: createAndStart(workflowVersionId, input)
  RunSvc->>WorkflowSvc: getVersion(workflowVersionId)
  WorkflowSvc-->>RunSvc: WorkflowDsl
  RunSvc->>Store: insert run(status=created)
  RunSvc->>GitSvc: prepareRunWorkspace(...)
  GitSvc-->>RunSvc: workspace plan
  RunSvc->>Store: run.status=preparing/running
  RunSvc->>RunSvc: start scheduler
```

## 6. Scheduler 设计

Run Service 内部包含 Graph Scheduler，但它只是调度器，不是状态机本身。

调度职责：

- 根据 DSL 和当前节点完成情况找出 ready nodes。
- 控制并发。
- 触发对应 executor。
- 处理 node completed/failed/waiting。
- 根据 edge/outlet 激活下游节点。
- 处理 join、parallel、loop 的 token 传播。

```ts
interface GraphScheduler {
  start(ctx: RunExecutionContext): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  cancel(reason?: string): Promise<void>;
  retryNode(nodeId: string): Promise<void>;
}
```

## 7. 节点执行器

Run Service 根据 node type 分发：

```ts
interface NodeExecutor {
  canExecute(node: WorkflowNode): boolean;
  execute(ctx: NodeExecutionContext): Promise<NodeExecutionResult>;
}
```

建议实现：

- `AgentNodeExecutor`：调用 Agent Adapter Service。
- `ShellNodeExecutor`：调用 Shell Adapter 或内部 shell runner。
- `IfNodeExecutor`：运行受限表达式。
- `ParallelNodeExecutor`：只产生分支 token，不直接跑 CLI。
- `JoinNodeExecutor`：检查等待条件。
- `LoopNodeExecutor`：检查 maxIterations 和 condition。
- `ApprovalNodeExecutor`：把节点置为 waiting，等待 UI resolve。
- `ReportNodeExecutor`：聚合上游输出生成 markdown artifact。
- `VerifyNodeExecutor`：执行测试、lint、diff rule、schema rule 或 reviewer prompt，产出 `verificationStatus`。

### 7.1 Agent Node 状态推进

Agent Node 的状态推进分三步：

1. 进程事实：Agent Adapter Service 返回 `processStatus`。
2. agent 自报：Harness CLI 写入 `agentReportedOutcome`、summary、metrics、issues、artifacts。
3. 外部验证：后续 Shell/Reviewer/Approval 节点产出 `verificationStatus`。

Run Service 只在收到进程结束后推进当前 Agent Node 的状态：

```ts
function mapAgentProcessToNodeEvent(result: AgentRunResult): NodeMachineEvent {
  if (result.processStatus === "completed") {
    return { type: "SUCCEED", output: result.outputText };
  }

  if (result.processStatus === "canceled") {
    return { type: "CANCELED" };
  }

  return {
    type: "FAIL",
    error: {
      processStatus: result.processStatus,
      exitCode: result.exitCode,
      stderr: result.errorText
    }
  };
}
```

`SUCCEED` 在这里表示“agent 进程成功完成”，不等于“业务任务已经验证成功”。如果工作流需要判断代码是否正确，必须接 Shell/Test/Reviewer/Approval 节点。

### 7.2 最终质量裁决

对于一个开发任务，建议使用组合裁决：

| `processStatus` | `agentReportedOutcome` | `verificationStatus` | 建议结果 |
|---|---|---|---|
| completed | success | passed | succeeded |
| completed | success | failed | failed 或 needs_review |
| completed | blocked | unknown | failed 或 needs_review |
| completed | unknown | passed | succeeded，但记录 no_agent_report |
| failed | success | passed | failed，进程异常优先 |
| timed_out | success | passed | failed/timed_out，超时优先 |
| canceled | 任意 | 任意 | canceled |

MVP 中 NodeStatus 仍保持 `succeeded/failed/waiting/canceled` 等编排状态；如果 UI 想展示质量裁决，可以增加 `qualityStatus: passed | failed | needs_review | unknown`，不要替换状态机状态。

## 8. Event Store

Run Service 是 run event 的唯一写入方。其他服务返回事件或回调，但最终由 Run Service 统一持久化。

```ts
interface RunEvent {
  id: string;
  runId: string;
  nodeId?: string;
  type: RunEventType;
  payload: unknown;
  createdAt: string;
  sequence: number;
}

type RunEventType =
  | "run.created"
  | "run.started"
  | "run.paused"
  | "run.resumed"
  | "run.completed"
  | "run.failed"
  | "run.canceled"
  | "node.ready"
  | "node.started"
  | "node.output"
  | "node.completed"
  | "node.failed"
  | "node.waiting"
  | "approval.requested"
  | "approval.resolved"
  | "artifact.created"
  | "workspace.diff.created"
  | "agent.reported"
  | "agent.metric.created"
  | "agent.issue.created"
  | "verification.completed";
```

## 9. 失败处理

节点失败策略：

- `failFast`：节点失败后 run 失败。
- `continueOnError`：节点失败但标记 output.error，继续下游。
- `retry`：按节点 retry policy 重试。
- `fallback`：跳转到指定 fallback node。

Run 失败原则：

- 非受控异常必须进入 `failed`。
- 取消必须进入 `canceling -> canceled`，并等待子进程和 Git 操作收敛。
- approval timeout 根据节点策略进入 rejected、failed 或 fallback。
- agent 进程 `completed` 但未调用 Harness CLI 不算失败，只记录 `agentReportedOutcome = unknown`。
- agent 自报 `success` 但验证失败，不能直接继续当作任务成功；应由 If/Reviewer/Approval 节点决定后续分支。

## 10. 并发控制

并发层级：

- workflow 全局 `maxConcurrency`。
- parallel node `maxConcurrency`。
- agent profile `maxConcurrentRuns`。
- OS 资源限制。

实现建议：

```ts
class ConcurrencyLimiter {
  acquire(scope: string, limit: number): Promise<ReleaseFn>;
}
```

## 11. 目录结构建议

```txt
src/main/runs/
  run-service.ts
  run-repository.ts
  run-event-store.ts
  graph-scheduler.ts
  run-broadcaster.ts
  executors/
    agent-node-executor.ts
    shell-node-executor.ts
    if-node-executor.ts
    parallel-node-executor.ts
    join-node-executor.ts
    loop-node-executor.ts
    approval-node-executor.ts
    report-node-executor.ts
```

## 12. 与其他模块的契约

调用 Workflow Service：

- 只读取 published version。

调用 State Machine：

- 每次状态迁移前调用状态机。
- 状态机拒绝时不写入 DB。

调用 Agent Adapter Service：

- 传入已解析 prompt、cwd、env、权限、timeout。
- 接收 stdout/stderr/event stream。
- 不依赖具体 agent 类型。
- 接收 `processStatus`，不要求 adapter 判断任务质量。

调用 Harness CLI/Runtime：

- 为每个 Agent Node 生成短期 session token。
- 接收 `harness report/metric/issue/artifact/done` 上报。
- 将上报写成 `agent.reported`、`agent.metric.created` 等 run events。
- 在节点结束时读取最新 self-report，写入 `run_nodes.agentReportedOutcome`。

调用 Git Service：

- `prepareRunWorkspace`
- `prepareNodeWorkspace`
- `createCheckpoint`
- `getDiff`
- `cleanupRunWorkspace`

## 13. 测试策略

单元测试：

- ready node 计算。
- if/parallel/join/loop token 传播。
- retry policy。
- cancel 状态收敛。

集成测试：

- 使用 fake Workflow Service、fake Agent Adapter、fake Git Service。
- create -> start -> node events -> complete。
- agent failure -> retry -> success。
- parallel branches -> join。
- approval waiting -> resolved -> continue。
- agent completed + harness success + verifier failed 的组合裁决。
- agent completed 但没有 harness report 的 unknown 自报路径。

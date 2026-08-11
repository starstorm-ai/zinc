# `@any-harness/execution-engine`

> 状态：Agent、Shell、If、基础路由/重试/状态/取消的 OSS 执行基线已实现。Command Planner、Effect/Outbox、Pro Control Handler 与 durable recovery 见 [engineering-backlog.md](../engineering-backlog.md)。

## 1. 定位

`execution-engine` 是平台无关、存储无关、Provider 无关的 Headless 执行内核。它消费 immutable `CompiledWorkflow`，管理 Run Aggregate，并通过 Ports 调用 Node Executor、Expression Evaluator、Store 与 Wake Scheduler。

它不编辑 Workflow、不启动具体子进程、不执行 SQL，也不理解 Codex/Electron/License。

## 2. 依赖

```mermaid
flowchart LR
  EE["execution-engine"] --> WF["workflow"]
  EE --> NS["node-schema"]
  EE --> CORE["core"]
```

禁止依赖 SDK、`platform-node`、Electron、React、SQLite、Node `fs/child_process` 和 Pro。

## 3. Execution Aggregate

`ExecutionSnapshot` 当前是一个 Run 的完整原子聚合：

```text
ExecutionRun
CompiledWorkflow
NodeRunSummary[]
NodeAttempt[]
ActivationToken[]
ExecutionScope[]
JoinArrival[]
DataPacket[]
StateSnapshot[]
StateUpdate[]
ExecutionEvent[]
```

Store 每次提交替换整个 next-revision snapshot。这不是最终细粒度存储形态，但提供了清晰的事务边界：Attempt、Packet、Token、State、Summary 和 Event 不会部分提交。

## 4. 核心模型

### 4.1 ExecutionRun

保存 workflow/version/start node、initial input、workspace root、status、revision、时间和最终 result/error。Run 只能从 Agent 或 Shell 节点创建。

终态为 `succeeded`、`failed`、`canceled`；`canceling` 是显式中间态。

### 4.2 NodeAttempt

`NodeAttempt` 是一次具体执行的权威事实：

- 唯一 attempt ID 与 activation key；
- input/output packet；
- scope/branch/iteration；
- attempt number 与 state snapshot；
- selected outlets、failure disposition；
- status、output/error 与时间。

Retry/未来 Loop/Parallel 可以让同一个静态 Node 在一个 Run 中产生多个 Attempt。

### 4.3 NodeRunSummary

`NodeRunSummary` 是 `(runId, workflowNodeId)` 的 UI/Query read model，聚合当前状态、attempt count、latest output/error 和 Agent process/report 信息。

它不是执行器，也不是 source of truth：

- Scheduler 和 Retry 读取 Attempt/Token/Scope，不读 Summary 做决定。
- Summary 可以由事实记录重建。
- UI 不应把 Summary 叫 `NodeRunProjection`；Projection 是构建方式，公开模型使用 `NodeRunSummary`。

当前 Summary 在同一 Aggregate transaction 内同步更新；尚未实现独立 projector/rebuild 命令。

### 4.4 Token、Packet 与 State

- `ActivationToken`：一条 Edge 允许目标节点执行一次；必须从 available → claimed → consumed/canceled。
- `DataPacket`：节点 Input/Output 的 immutable JSON 值，带 schema hash 和 lineage metadata。
- `StateSnapshot`：scope 内共享数据的版本化快照。
- `StateUpdate`：一次显式 reducer 写入的审计记录。
- `ExecutionScope`：root/parallel/loop 的结构边界；当前只有 root 主链路稳定使用，高级 scope 行为待 Pro Handler。

## 5. 当前调度流程

```mermaid
sequenceDiagram
  participant API as SDK
  participant C as ExecutionCoordinator
  participant S as ExecutionStore
  participant E as NodeExecutor

  API->>C: createAndStart(workflowId, startNodeId, payload)
  C->>C: resolve current runnable WorkflowVersion
  C->>S: create initial aggregate
  C->>C: pump / claim ready attempts
  C->>S: atomic claim commit
  C->>E: execute(NodeExecutionContext)
  E-->>C: NodeOutcome
  C->>S: atomic output/state/route/event commit
  C->>C: pump and reconcile terminal state
```

Coordinator 当前负责：

- 验证 required capabilities 和 start node。
- 构建 root scope、initial state/input packet/attempt/summary。
- 按 `settings.maxConcurrency` claim ready work。
- 解析 downstream bindings，创建 Attempt/Input Packet。
- 调用 Executor 或内置 If expression path。
- 原子完成结果、State、Token 和 Event。
- route success/failure/outlet，判断 Run 终态。
- cancel/retry/resume/recover 与 event publishing。

## 6. 单写者与 Revision

同一 Run 的所有 mutation 进入 keyed promise queue：

```text
mutationQueues[runId]
→ load current snapshot
→ clone/mutate
→ revision + 1
→ store.commit(replacementPlan(expectedRevision))
```

这保证同一 Coordinator 实例内的 Agent events、finish、cancel 和 pump 不并行覆盖。Store revision 处理跨实例或异常写入；当前遇到 `EXECUTION_REVISION_CONFLICT` 最多重新加载并重算三次。

不同 Run 可以并行，不应由一个全局锁串行。

## 7. TransitionPlan 与 Planner 现状

当前 contract 已存在：

```ts
interface TransitionPlan {
  runId: string;
  expectedRevision: number;
  events: readonly ExecutionEvent[];
  mutations: readonly { type: "snapshot.replace"; snapshot: ExecutionSnapshot }[];
  effects: readonly ExecutionEffect[];
  nextWakeAt?: string;
}
```

`replacementPlan(previous, next)` 已被 Memory/SQLite Store 原子提交使用。`ExecutionCommand`、`ExecutionPlanner` 和 Effect 类型也已定义。

但当前大部分状态决策仍由 Coordinator 内的 deterministic mutation functions 完成，并没有实现完整的 `Command -> pure Planner -> granular TransitionPlan -> Effect runner`。因此：

- 不能把 Planner/Outbox 描述为已经完成。
- 当前 `snapshot.replace` 是过渡 mutation。
- Executor invoke/cancel 和 event publish 仍由 Coordinator 在 commit 前后显式编排。
- crash window 与外部副作用幂等尚需 Effect/Outbox 解决。

### Execution Planner 是做什么的

目标 Planner 接收旧 Snapshot + typed Command + 注入的时间/ID上下文，只计算：

- 下一状态和事实 Event；
- 原子 mutations；
- commit 成功后应运行的 Effects；
- 下一次 wake 时间。

它不访问 Store、不执行 I/O、不调用 Executor。这样同一 Command 可以做 table test、golden trace、replay 和 crash simulation。

## 8. NodeExecutor Port

```ts
interface NodeExecutor {
  readonly nodeKinds: readonly NodeKind[];
  execute(context: NodeExecutionContext): Promise<NodeOutcome>;
  cancelAttempt?(attemptId: string, reason?: string): Promise<void>;
  cancelRun?(runId: string, reason?: string): Promise<void>;
}
```

`NodeOutcome` 统一为 `succeeded | failed | waiting | canceled`。Executor：

- 只接收 resolved + schema-validated Input。
- 不写 Store、不创建 Token、不修改 Run。
- 可通过 `context.emit()` 发送观察事件，但 event 不是完成信号。
- 通过 `NodeExecutorRegistry` 按 NodeKind 注册，重复 Kind 必须失败。

Agent/Shell Executor 位于 `platform-node`；测试 Executor 位于 `testing`。

## 9. Binding 与表达式

Engine 定义平台无关 `ExpressionEvaluator` Port 和 pure binding/template/path composition：

- `resolveBindings()` 生成节点 Input。
- `evaluateCondition()` 用于 If/state condition。
- `renderTemplate()` 只替换 `{{ path }}`。
- Node VM 实现位于 `platform-node`。

完整上下文和限制见 [expressions.md](../guides/expressions.md)。

## 10. 当前控制流边界

| 能力 | 当前行为 |
| --- | --- |
| Agent/Shell | 通过 NodeExecutor 执行，success/failure routing |
| If | Coordinator 内置表达式求值，选择 true/false |
| Retry | retryable failure + maxAttempts/error/exit-code filter；当前立即重试 |
| Pause/Continue | 持久化 control gate；暂停等待当前运行节点结束后阻止新 claim |
| Step | 冻结当前 ready frontier，按并发配置执行完整 cohort，完成后再次暂停 |
| Rerun | 保留旧 Run，使用冻结 Workflow、原入口/输入创建带 lineage 的新 Run |
| State reducers | replace/append/sum/min/max/mergeObject/setByKey 已实现 |
| Parallel/Join | Schema 公开，缺 `execution.parallel@1` 时启动前失败 |
| Loop | Schema 公开，缺 `execution.loop@1` 时启动前失败 |
| Approval | `resolveApproval` 明确返回 `CAPABILITY_NOT_AVAILABLE` |

目标是由公开 `ControlNodeHandler`/`ExecutionExtension` 注册高级控制流，Coordinator 不再按 Kind 分支。SPI 未完成前，高级能力保持不可用，不恢复已删除的旧实现。

If、基础 Retry、State reducer 的最终 OSS/Pro 产品边界仍需在首次发布前冻结。

## 11. Output、State 与路由

一次 `finish()` mutation 内完成：

1. Output Schema validation。
2. immutable Output Packet。
3. consume Input Token。
4. 按 outcome 应用显式 State Writes。
5. 生成新 State Snapshot/Update。
6. 创建下游 Activation Tokens 或标记 unhandled failure。
7. 更新 Attempt 与 NodeRunSummary。
8. 追加 Execution Event。

任一步失败，整个 Store commit 不发生。Agent structured result 的 status 与业务 result 已在 Agent Executor 边界转换，Coordinator 不解析 Agent final text。

## 12. Retry、Cancel 与 Recovery

### Retry

- 自动 Retry 只在 `outcome.retryable`、attempt 未达上限、error/exit code filter 允许时创建新 Attempt。
- 当前 `backoffMs/backoffMultiplier` 虽在 Schema 中，但自动 Retry 仍立即调度；不能写成已实现 backoff。
- 手动 retry 以 Attempt 为目标，使用当前 Run 最新可见的上游 Output 和 Scope State 重新计算 Input；已有下游执行结果时拒绝同 Run retry。
- 旧 `resumeFromNode` 兼容入口仍存在；操作员暂停后的恢复使用独立 `continueRun`，不再混用语义。

### Cancel

- Run 先进入 `canceling`，相关 Attempt/Token 标记 canceling/canceled。
- Coordinator 调用 Executor Registry 的 attempt/run cancel。
- 完成后原子写入 `run.canceled` 和终态。
- terminal Run 的重复 cancel 不改写事实。

### Recovery

已到安全边界且没有 running Attempt 的 paused Run 可以跨 Desktop 重启保留。其他 active Run 仍会确定性标记为 canceled 并写 `run.recovered.canceled`；这不是运行中 Attempt 的 durable resume。

## 13. ExecutionStore

```ts
interface ExecutionStore {
  create(initial: ExecutionSnapshot): Promise<void>;
  load(runId: string): Promise<ExecutionSnapshot>;
  commit(plan: TransitionPlan): Promise<{ revision: number }>;
  listRuns(): Promise<ExecutionRun[]>;
  listActiveRuns(): Promise<ExecutionRun[]>;
  findAttempt(attemptId: string): Promise<NodeAttempt | undefined>;
  deleteByWorkflow(workflowId: string): Promise<void>;
}
```

Memory/SQLite 实现必须：

- 检查 `expectedRevision`。
- 要求 replacement snapshot revision = expected + 1。
- 原子替换整个 aggregate。
- clone 输入/输出，避免外部可变引用。
- 返回稳定排序的 runs/events。

## 14. 代码位置

```text
packages/oss/execution-engine/src/
  commands.ts
  model.ts
  planner.ts
  store.ts
  coordinator/execution-coordinator.ts
  evaluation/evaluator.ts
  executors/
  transitions/
  index.ts
```

## 15. 测试策略

当前与后续关键回归：

- Run/NodeAttempt/Scope state transition table。
- start node、Input binding/schema、routing 与 unhandled failure。
- max concurrency 和同 Run 单写队列。
- duplicate completion/cancel race/revision conflict retry。
- Output Packet + State + Token + Event atomicity。
- Retry filter、manual retry/resume、cancel、restart recovery。
- Memory/SQLite Store conformance。
- NodeExecutor Registry 与 cancel fan-out。
- Planner golden/replay/crash-point（Planner/Effect 完成时）。
- Pro Handler capability/composition contract（SPI 完成时）。

## 16. 验收标准

- Engine 可在 Memory Store 中运行，无 Node.js API。
- 同一 Run mutation 不会因异步事件丢更新。
- Executor 不能绕过 Coordinator 修改 Aggregate。
- 未实现高级能力在创建 Run 前以 capability error 失败。
- 文档不把目标 Planner/Outbox/Pro 行为描述为当前能力。

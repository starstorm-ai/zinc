# Control Flow Orchestration 完整设计

> **Deprecated for target design:** 本文描述已实现的 DSL `0.2` token/scope 状态机，仅用于迁移审计。DSL `0.3` 的唯一目标设计见 `../workflow-dataflow.md`：Token 变为纯控制对象，业务数据只存在于 Node Input、Node Output 和 State Snapshot；该设计尚未实现。

日期：2026-07-15

状态：核心本地编排已实现。`if / parallel / join / loop` 已由统一 token scheduler、持久化 execution/scope/arrival 与独立 `ControlNodeHandler` 驱动。

当前完成范围包括 typed outcome 原子落库、重试/退避、取消、approval 唤醒、启动恢复、deadlock 检测、parallel all/any、failFast/waitAll/continueOnError 和 loop iteration。多进程 scheduler lease、分支 worktree reconcile、完整 scope-aware template resolver 属于生产部署增强，不影响当前单进程服务的控制流闭环。

## 1. 设计依据

本文基于并补充以下现有文档：

- `run-service.md`：Run Service 是执行门面，负责调度、状态推进和事件持久化。
- `state-machine.md`：状态机只约束生命周期，不直接调度或访问数据库。
- `node-execution.md`：具体执行节点通过依赖倒置的 handler/executor 扩展。
- `workflow-service.md`：Run 只执行 immutable published DSL，edge 使用 `from / to / outlet`。
- `node-schemas.md`：节点配置与执行实现分离。

沿用的原则：

- Run Service 不直接连接 Agent Server 或执行 Shell。
- Agent/Shell executor 不修改 run/node 状态。
- 状态机保持纯函数和可测试。
- Workflow publish 后只执行 immutable version。
- Run Event 由编排层统一分配顺序并持久化。
- `NodeStatus`、`processStatus`、Runtime MCP `agentReportedOutcome`、`verificationStatus` 继续保持不同语义。

本次实现已修正的旧模型问题：

- 一个 `RunNodeRecord` 不能表达 Loop 中同一 Agent 的多次执行。
- 静态检查所有 incoming node 状态无法表达 Parallel scope 和 Join barrier。
- 通过批量 reset downstream nodes 实现 Loop 会覆盖历史结果，也不利于崩溃恢复。
- `if` 通过批量标记下游 skipped 会误伤共享汇合节点。
- 递归调用 `continueRun()` 容易产生重入，不能作为可恢复 scheduler 的最终形态。

## 2. 核心决策

采用 **token-driven orchestration**：控制流是否到达某个节点，以持久化 Flow Token 为准，不再仅通过静态前驱节点的最终状态推导。

采用三层运行时对象：

1. `RunNodeRecord`：workflow node 在本次 run 中的 UI/查询投影。
2. `NodeExecutionRecord`：节点的一次逻辑激活；Loop 每轮、Parallel 每分支都创建独立 execution。
3. `FlowTokenRecord + ControlScopeRecord`：描述控制权当前位置以及 Parallel/Loop 的结构化作用域。

控制节点不作为外部进程执行器。它们实现纯编排 handler，返回结构化控制结果，由 Orchestration Engine 在事务内应用。

## 3. 模块边界与依赖倒置

```txt
RunService
  -> OrchestrationEnginePort
       -> OrchestrationStorePort
       -> StateMachinePort
       -> ExecutionNodeExecutorPort
       -> ControlNodeHandlerPort
       -> ConcurrencyLimiterPort
       -> WorkspaceCoordinatorPort
       -> ClockPort

ExecutionNodeExecutorPort
  <- NodeExecutorRegistry
       |- AgentNodeExecutor -> AgentServicePort
       `- ShellNodeExecutor -> ShellRunnerPort

ControlNodeHandlerPort
  <- ControlNodeHandlerRegistry
       |- IfNodeHandler
       |- ParallelNodeHandler
       |- JoinNodeHandler
       `- LoopNodeHandler
```

职责：

- `RunService`：API facade，创建、取消、恢复、查询 run。
- `OrchestrationEngine`：串行推进一个 run，管理 token、scope、execution、并发和终态收敛。
- `NodeExecutorRegistry`：执行有外部副作用的 Agent/Shell/Verify 节点。
- `ControlNodeHandlerRegistry`：纯计算 If/Parallel/Join/Loop 的控制结果。
- `StateMachinePort`：校验 Run 和 Execution 的迁移。
- `OrchestrationStorePort`：提供事务、幂等写入和 scheduler lease。
- `WorkspaceCoordinatorPort`：Parallel 分支 workspace 分配和 Join 合并。

建议目录：

```txt
src/main/orchestration/
  core/
    orchestration-engine.ts
    orchestration-store.ts
    scheduler.ts
    flow-token.ts
    control-scope.ts
    control-node-handler.ts
    control-node-handler-registry.ts
  handlers/
    if-node-handler.ts
    parallel-node-handler.ts
    join-node-handler.ts
    loop-node-handler.ts
  projections/
    run-node-projection.ts
  recovery/
    run-recovery.ts
  tests/

src/main/nodes/
  core/
  agent/
  shell/
```

## 4. DSL v0.2 控制流约束

这是 breaking design，不兼容现有控制节点的模糊语义。实现时应把 `schemaVersion` 升到 `0.2`，不在 Run Service 中猜测旧 DSL。

### 4.1 通用图约束

- 必须且只能有一个 Start。
- 普通执行节点最多一个 outgoing `default` edge。
- 普通执行节点如果有多个 incoming edge，必须改为显式 Join，避免隐式 AND/OR merge。
- 所有分叉和汇合必须结构化配对。
- 非 Loop 控制的 cycle 一律拒绝。
- 每个 Parallel/If 的 branch region 只能从对应 gateway 进入，从绑定 Join 离开。
- Loop body 只能从 `loop` outlet 进入，并回到同一 Loop gateway；不能从 body 直接跳到 `done` 区域。
- Edge outlet 在同一 source node 内唯一。

### 4.2 If

```ts
interface IfNodeConfig {
  expression: ExpressionAst | string;
  joinNodeId?: string;
}
```

规则：

- 必须恰好一个 `true` edge 和一个 `false` edge。
- 每次 execution 只选择一个 outlet。
- 如果两个分支重新汇合，必须指定一个 `mode: "exclusive"` 的 Join。
- 未选分支不创建 token；不对整条分支做危险的批量 reset。

### 4.3 Parallel

```ts
interface ParallelNodeConfig {
  joinNodeId: string;
  maxConcurrency: number;
  failurePolicy: "failFast" | "waitAll";
  workspaceMerge?: "none" | "applyPatch" | "gitMerge" | "approvalOnConflict";
}
```

规则：

- 至少两个 outgoing edges。
- 每条 edge 必须有唯一 branch outlet，例如 `backend`、`frontend`。
- `joinNodeId` 必须指向一个绑定当前 Parallel 的 Join。
- 每个 branch 必须能到达该 Join，且到达前不能越出 scope。
- `maxConcurrency` 受 workflow 全局并发上限再次约束。

### 4.4 Join

```ts
interface JoinNodeConfig {
  gatewayNodeId: string;
  mode: "exclusive" | "parallel";
  waitFor?: "all" | "any";
}
```

规则：

- `exclusive` 只能绑定 If，收到被选分支 token 后立即通过。
- `parallel/all` 等待所有 branch terminal arrival。
- `parallel/any` 等待第一个成功 branch；成功后取消其余 branch。
- `parallel/any` 只有在所有 branch 均失败时失败。
- Join 必须恰好一个 outgoing `default` edge。
- Join 不允许同时汇合不同 Parallel scope 的 token。

### 4.5 Loop

Loop 采用 while-gateway 语义：进入 Loop 时先判断条件，`true` 执行一轮 body，body 返回 Loop 后再次判断；`false` 从 `done` 离开。

```ts
interface LoopNodeConfig {
  condition: ExpressionAst | string;
  maxIterations: number;
  limitReached: "fail" | "done";
}
```

规则：

- 必须恰好一个 `loop` edge 和一个 `done` edge。
- `loop` edge 指向 body entry。
- body 的所有正常出口最终必须回到同一个 Loop node。
- 每轮创建新的 scope iteration 和新的 NodeExecution，禁止 reset/覆盖上一轮 execution。
- 条件仍为 true 且达到 `maxIterations` 时，默认 `fail`；只有显式配置 `done` 才允许正常退出。

### 4.6 Run Result

Workflow settings 增加可选的显式结果选择器：

```ts
interface WorkflowResultConfig {
  nodeId: string;
  path?: string;
}
```

- 推荐指向所有控制分支汇合后的 Report/Join/Loop 下游节点。
- Validator 必须保证 result node 不会只存在于某个 exclusive branch。
- 未配置时，Run Result 聚合所有正常 terminal sink execution 的 output。
- 多个 sink 的默认结果按 node id 保存为 object，不能按完成时间选择“最后一个”。

## 5. 持久化运行时模型

### 5.1 RunNodeRecord 变为投影

现有 `RunNodeRecord` 保留，作为 workflow node 级别的汇总，不再作为每次执行的唯一事实来源。

建议新增字段：

```ts
interface RunNodeRecord {
  // existing fields...
  executionCount: number;
  activeExecutionCount: number;
  lastExecutionId?: string;
  lastOutputJson?: unknown;
}
```

投影规则：

- 任一 execution running -> node projection running。
- 任一 execution waiting 且没有 running -> waiting。
- 存在未处理 failed execution -> failed。
- 至少一次 succeeded 且没有 active execution -> succeeded。
- 从未激活且 run 已证明无 token 可达 -> skipped。
- `outputJson` 仅作为 latest output 的便捷投影；权威结果来自 execution。

### 5.2 NodeExecutionRecord

```ts
interface NodeExecutionRecord {
  id: string;
  runId: string;
  workflowNodeId: string;
  activationKey: string;
  inputTokenId: string;
  scopeId: string;
  scopePath: string[];
  branchId?: string;
  loopIteration?: number;

  status: ExecutionStatus;
  waitKind?: "approval" | "barrier" | "resource";
  attempt: number;
  leaseVersion: number;

  inputJson?: unknown;
  outputJson?: unknown;
  errorJson?: unknown;
  startedAt?: string;
  endedAt?: string;
}
```

`activationKey` 必须稳定且唯一，例如：

```txt
{runId}:{workflowNodeId}:{inputTokenId}:{scopePathHash}
```

Retry 增加同一 execution 的 `attempt`，Loop/Parallel 则创建新的 execution。

### 5.3 FlowTokenRecord

```ts
interface FlowTokenRecord {
  id: string;
  runId: string;
  targetNodeId: string;
  sourceExecutionId?: string;
  sourceEdgeId?: string;
  scopeId: string;
  scopePath: string[];
  branchId?: string;
  loopIteration?: number;
  status: "available" | "claimed" | "consumed" | "canceled";
  payloadJson?: unknown;
  createdAt: string;
  consumedAt?: string;
}
```

唯一约束：

```txt
(runId, sourceExecutionId, sourceEdgeId, scopeId, loopIteration)
```

这个约束保证 scheduler 重试时不会重复发出 token。

### 5.4 ControlScopeRecord

```ts
interface ControlScopeRecord {
  id: string;
  runId: string;
  kind: "root" | "parallel" | "loop";
  parentScopeId?: string;
  openerNodeId?: string;
  openerExecutionId?: string;
  joinNodeId?: string;
  status: "open" | "closing" | "completed" | "failed" | "canceled";
  stateJson: ParallelScopeState | LoopScopeState | Record<string, never>;
  createdAt: string;
  endedAt?: string;
}
```

Parallel state：

```ts
interface ParallelScopeState {
  branches: Record<string, {
    status: "pending" | "running" | "succeeded" | "failed" | "canceled";
    entryNodeId: string;
    terminalExecutionId?: string;
    outputJson?: unknown;
  }>;
}
```

Loop state：

```ts
interface LoopScopeState {
  iteration: number;
  maxIterations: number;
  lastCondition?: boolean;
  iterationOutputs: Array<{ iteration: number; terminalExecutionId: string; outputJson?: unknown }>;
}
```

### 5.5 JoinArrivalRecord

```ts
interface JoinArrivalRecord {
  id: string;
  runId: string;
  joinNodeId: string;
  controlScopeId: string;
  branchId: string;
  tokenId?: string;
  status: "succeeded" | "failed" | "canceled";
  outputJson?: unknown;
  createdAt: string;
}
```

唯一约束 `(controlScopeId, joinNodeId, branchId)`，防止同一 branch 重复到达 barrier。

## 6. 状态机

### 6.1 Run Machine

沿用现有 Run 状态：

```txt
created -> preparing -> running -> succeeded
                         |  |  |
                         |  |  +-> failed
                         |  +----> waiting -> running
                         +-------> canceling -> canceled
```

关键语义：

- Join barrier 等待是内部等待；只要仍有 branch running，Run 保持 `running`。
- 只有 scheduler 已 quiescent，且存在 `approval/resource` 等外部等待时，Run 才进入 `waiting`。
- 存在 Join barrier 但没有 active/available token，也没有外部等待时，判定为 deadlock 并 fail，不进入无限 waiting。
- Run succeeded 必须同时满足：没有 available/claimed token、没有 active execution、所有 scope terminal、没有未处理 failure。

### 6.2 Execution Machine

新增 `retrying`，状态迁移以 execution 为粒度：

```txt
pending --ACTIVATE--> ready --START--> running --SUCCEED--> succeeded
                                      |   |
                                      |   +--WAIT------> waiting --WAKE--> ready
                                      |   +--RETRY-----> retrying --RETRY_READY--> ready
                                      |   +--FAIL------> failed
                                      +------CANCEL----> canceling --CANCELED--> canceled
```

规则：

- 非法迁移必须产生 `orchestration.transition.rejected` 并让当前 scheduler tick 失败，不能静默忽略。
- `WAIT(kind=barrier)` 由 Join 使用。
- `WAIT(kind=approval/resource)` 可能导致 Run waiting。
- `SUCCEED`、`FAIL` 和 token advance 必须在同一数据库事务中提交。
- Retry 不创建新 activation，只增加 execution attempt；每次 Agent Runtime session 仍创建新的 session record。

### 6.3 Control Scope Machine

```txt
open -> closing -> completed
  |         |
  +-------> failed
  +-------> canceled
```

- Parallel fork 后 scope 为 open。
- Join 达成 release condition 后进入 closing。
- Workspace reconcile 成功后 completed，失败则 failed/approval waiting。
- Loop 从首次进入到 done/fail 之间保持 open。

## 7. Control Node Handler 契约

```ts
interface ControlNodeHandler {
  readonly nodeTypes: readonly ("if" | "parallel" | "join" | "loop")[];
  evaluate(context: ControlNodeContext): Promise<ControlOutcome>;
}

type ControlOutcome =
  | { type: "route"; outlet: string; output: unknown }
  | { type: "fork"; scope: ParallelScopePlan; branches: BranchPlan[]; output: unknown }
  | { type: "wait"; reason: "barrier" | "approval" | "resource"; details: unknown }
  | { type: "release"; outlet: "default"; closeScopeId: string; output: unknown }
  | { type: "iterate"; scopeId: string; iteration: number; outlet: "loop"; output: unknown }
  | { type: "exitLoop"; scopeId: string; outlet: "done"; output: unknown }
  | { type: "fail"; code: string; error: unknown; output?: unknown };
```

Handler 约束：

- 不访问 Store。
- 不修改状态。
- 不创建 token。
- 不调用 Agent/Shell/Git。
- 只根据 immutable context 计算 outcome。

Orchestration Engine 验证 outcome 与 DSL outlet 一致后，在事务中应用。

## 8. 节点执行与推进流程

### 8.1 通用执行节点

```mermaid
sequenceDiagram
  participant Scheduler
  participant Store
  participant Machine
  participant Executor
  Scheduler->>Store: claim available token
  Scheduler->>Store: create execution(pending)
  Scheduler->>Machine: ACTIVATE, START
  Scheduler->>Executor: execute(snapshot + execution context)
  Executor-->>Scheduler: typed succeeded/failed/canceled/waiting
  Scheduler->>Store: transaction: execution succeeded + output + event + consume token + create next token
  Scheduler->>Scheduler: enqueue next tick
```

### 8.2 Agent 到下一个节点

1. Token 到达 Agent node。
2. Scheduler 创建唯一 `NodeExecutionRecord`。
3. Execution `pending -> ready -> running`。
4. AgentNodeExecutor 使用 execution-aware snapshot 渲染 prompt。
5. Agent Runtime 创建带 `executionId` 的 session/message/tool/MCP/result records，并注入 scoped Runtime MCP。
6. Runtime MCP `submit_result` 只保存 candidate；Codex `turn/completed` 后 Runtime 才返回 terminal result。
7. AgentNodeExecutor 应用 result policy，返回 typed outcome。
8. 单事务写入：
   - execution `running -> succeeded`
   - execution output
   - `node.completed`
   - input token consumed
   - default edge output token created
   - RunNode projection updated
9. Scheduler 领取新 token，激活下一个 If/Parallel/Loop/Agent/Shell/Join。

Agent 输出必须在事务提交后才能被下游模板读取。

完整 result tool schema、required/optional 规则和崩溃恢复见 `../runtime-mcp-result.md`。

## 9. If 执行语义

1. If token 被 claim，创建 If execution。
2. IfHandler 在当前 execution scope 中解析 expression。
3. 返回 `route(true|false)`。
4. 单事务保存：
   - If execution succeeded
   - output `{ decision, selectedOutlet, expression }`
   - `if.evaluated`
   - 只创建 selected outlet token
5. 未选 branch 没有 token，不立即批量修改整个下游。
6. 如果配置 exclusive Join，被选 branch 到达后 Join 直接 release。

表达式必须使用结构化 parser/AST，禁止 `eval`。第一版可支持：

- boolean/null/number/string literal
- `inputs.*`
- 当前 scope 中的 `nodes.<id>.output.*`
- `status/processStatus/qualityStatus`
- `== != > >= < <= && || !`
- `exists()`、`length()`

## 10. Parallel 与 Join 执行语义

### 10.1 Fork

1. ParallelHandler 校验 branch plan 和 join binding。
2. Engine 创建 Parallel scope。
3. 为每个 branch 创建独立 token，携带相同 scopeId 和不同 branchId。
4. Parallel execution 在 fork 持久化完成后即 succeeded。
5. Branch 在 global limit 和 scope limit 双重约束下执行。

有效并发：

```txt
min(workflow.maxConcurrency, parallel.maxConcurrency, runtime/profile limit, available OS resources)
```

### 10.2 Branch 到达 Join

1. Branch terminal token 到达绑定 Join。
2. Engine upsert `JoinArrivalRecord`。
3. JoinHandler 根据当前 scope arrivals 计算 wait/release/fail。
4. 未满足时 Join execution 进入 `waiting(barrier)`，Run 仍可保持 running。
5. 新 arrival 写入后发出 WAKE，Join 重新进入 ready/running 评估。

### 10.3 all

- 所有 branch succeeded -> Join succeeded。
- `failFast`：任一 branch failed，立即取消同 scope 其他 branch，Join failed。
- `waitAll`：等待所有 branch terminal，再让 Join failed，并输出完整 branch result。

### 10.4 any

- 第一个 succeeded branch 成为 winner。
- winner 提交后取消其余 branch token/execution/runtime。
- 所有 branch terminal 且没有 succeeded -> Join failed。

### 10.5 Join 输出

```ts
interface JoinOutput {
  gatewayNodeId: string;
  controlScopeId: string;
  waitFor: "all" | "any" | "exclusive";
  winnerBranchId?: string;
  branches: Array<{
    id: string;
    status: "succeeded" | "failed" | "canceled";
    terminalExecutionId?: string;
    outputJson?: unknown;
  }>;
}
```

### 10.6 Parallel workspace

- 包含写文件 Agent/Shell 的 Parallel 默认要求 `isolatedPerBranch`。
- 每个 branch token 绑定独立 workspaceRoot。
- Join release 前调用 `WorkspaceCoordinatorPort.reconcile()`。
- `approvalOnConflict` 返回外部 waiting；用户处理后 WAKE Join。
- Merge/reconcile 完成后才能创建 Join 的下游 token。

## 11. Loop 执行语义

例子：

```txt
Start -> Loop --loop--> Agent -> Verify -> Loop
                 `--done----------------> Report
```

首次进入：

1. 创建 Loop scope，`iteration = 0`。
2. LoopHandler 评估 condition。
3. false -> Loop execution succeeded，关闭 scope，创建 done token。
4. true -> 检查 limit，创建 iteration 1 token 到 body entry。

Body 返回：

1. body terminal token 回到同一 Loop gateway。
2. 保存 iteration output。
3. 创建新的 Loop execution，并在 iteration scope context 中重新评估 condition。
4. true -> 创建下一 iteration；false -> done。

达到上限：

- `limitReached=fail`：Loop execution failed，Run 按错误策略处理。
- `limitReached=done`：Loop succeeded，output 标记 `limitReached: true`。

Loop 输出：

```ts
interface LoopOutput {
  iterations: number;
  lastCondition: boolean;
  limitReached: boolean;
  lastIterationOutput?: unknown;
  iterationExecutionIds: string[];
}
```

Loop 中的 Agent 每轮都有不同 `executionId` 和 Agent session；UI 可以按 iteration 展开消息，不能覆盖前一轮。

## 12. 上下文和结果解析

Parallel/Loop 引入后，“取最新 node output”会产生歧义。Template Renderer 和 Expression Resolver 必须 execution-aware。

解析规则：

1. 优先在当前 `scopePath` 中查找可达前驱 execution。
2. Loop body 中 `nodes.<id>.output` 指当前 iteration 内最近完成的 execution。
3. Join 下游读取 Parallel 结果应使用 `nodes.<joinId>.output.branches`。
4. Loop 下游读取聚合结果应使用 `nodes.<loopId>.output`。
5. 禁止跨 sibling branch 直接读取未 Join 的 node output。
6. 多个候选 execution 无法唯一解析时直接报错，不选择全局 latest。

### 12.1 Run 级结果

`RunRecord` 增加：

```ts
interface RunRecord {
  // existing fields...
  resultJson?: unknown;
  errorJson?: unknown;
  terminalExecutionIds?: string[];
}
```

Run completion 事务必须同时：

- 校验 token/execution/scope 已收敛。
- 按 `settings.result` 或 terminal sink 规则生成 `resultJson`。
- 保存 `terminalExecutionIds`，让结果可追溯。
- Run `running -> succeeded`。
- 写入 `run.completed { resultJson, terminalExecutionIds }`。

Run failure 同样保存结构化 `errorJson` 和导致失败的 execution/scope id。这样节点 result、控制节点聚合 result 和 Run final result 三层都可查询。

## 13. Scheduler 算法

每个 run 同一时刻只允许一个 scheduler writer；外部 executor 可以并发。

```ts
async function drain(runId: string) {
  await lease.withRunLease(runId, async () => {
    while (true) {
      await recoverCompletedExternalWork(runId);
      await reconcileControlScopes(runId);
      await wakeSatisfiedBarriers(runId);

      const capacity = await concurrency.available(runId);
      const tokens = await store.claimAvailableTokens(runId, capacity);
      if (tokens.length > 0) {
        launchExecutions(tokens);
        continue;
      }

      const state = await store.readSchedulerState(runId);
      if (state.hasActiveExecutions) return;
      if (state.hasExternalWaits) return transitionRunToWaiting();
      if (state.hasInternalBarrierOnly) return failDeadlock();
      if (state.hasUnhandledFailure) return failRun();
      if (state.isFullyConsumed) return completeRun();
      return;
    }
  });
}
```

禁止从 executor callback 直接递归运行 scheduler。所有完成、审批、取消和 timeout 都只写 command/event 并 enqueue scheduler tick。

## 14. 原子性、幂等和恢复

### 14.1 原子完成

以下操作必须同事务：

- execution 状态和 result。
- node.completed/node.failed event。
- input token consume。
- output token create 或 Join arrival upsert。
- RunNode projection 更新。

### 14.2 幂等

- Execution 使用 activationKey 唯一约束。
- Token 使用 source execution + edge + scope 唯一约束。
- Join arrival 使用 scope + join + branch 唯一约束。
- State transition 使用 expected status + leaseVersion compare-and-set。
- Event 使用 transition command id 去重。

### 14.3 崩溃恢复

应用启动时扫描非终态 run：

- `available` token：重新 enqueue。
- lease 过期但 execution running：标记 interrupted，根据 retry policy 恢复或失败。
- Agent connector 支持 session resume 时优先恢复；否则新 attempt。
- Shell process 无法重连时按 interrupted failure 处理。
- waiting approval/barrier 保持等待，不重复请求。
- 已成功 execution 不重新执行，缺失 output token 时通过幂等事务补发。

## 15. 失败、重试和取消

### 15.1 普通节点失败

- 默认 `failRun`。
- Retry 只重试当前 execution activation，不重跑已完成前驱。
- `continue` 策略创建带 error payload 的下游 token。
- `fallback` 策略只向 fallback edge/target 发 token。

### 15.2 Parallel branch 失败

- 先更新 branch scope 状态，再按 `failurePolicy` 处理 sibling。
- sibling cancel 必须向 Agent Runtime/Shell Runner 发 cancel，并等待收敛。
- 已完成 branch 结果不删除。

### 15.3 Loop body 失败

- Retry 重试当前 iteration 中失败的 execution。
- Retry exhausted 后 Loop scope failed。
- 不自动从 iteration 0 重跑整个 Loop。

### 15.4 Run cancel

1. Run `running/waiting -> canceling`。
2. 停止领取新 token。
3. available token -> canceled。
4. active execution -> canceling，并广播到对应 executor。
5. open scope -> canceled。
6. 所有外部资源收敛后 Run -> canceled。

## 16. 事件协议

RunEvent 建议增加：

```ts
interface RunEvent {
  // existing fields...
  executionId?: string;
  scopeId?: string;
  tokenId?: string;
}
```

控制流事件：

```txt
token.created
token.claimed
token.consumed
token.canceled
execution.created
execution.ready
execution.started
execution.waiting
execution.retrying
execution.completed
execution.failed
if.evaluated
parallel.opened
parallel.branch.started
parallel.branch.completed
parallel.branch.failed
join.arrived
join.waiting
join.released
loop.opened
loop.condition.evaluated
loop.iteration.started
loop.iteration.completed
loop.limit_reached
scope.completed
scope.failed
orchestration.deadlock.detected
orchestration.transition.rejected
```

兼容 UI 的 `node.started/node.completed/node.failed` 可以继续作为 projection events，但必须带 executionId。

## 17. UI 语义

- Node card 展示 RunNode projection。
- 选中 Loop 内 Agent 时，消息区按 iteration/execution 分组。
- Parallel node 展示 branch 数、running/succeeded/failed 数量。
- Join 展示 arrivals 和 wait condition。
- Trace 事件显示 executionId/scope/branch/iteration。
- Retry 操作默认作用于选中的 execution；“从节点恢复”需要明确选择 scope/iteration，不能模糊重置所有实例。

## 18. 校验器必须新增的规则

- 控制 gateway 和 Join 配对。
- If true/false outlet 唯一且完整。
- Parallel branch outlet 唯一，全部到达绑定 Join。
- Join mode 与 gateway type 匹配。
- 普通节点禁止多个 incoming edge。
- Loop body region 单入口、回到同一 Loop、无旁路出口。
- 控制 region 可以嵌套但不能交叉。
- Parallel maxConcurrency 不超过 workflow maxConcurrency 时可 warning，不必 error。
- Parallel 写 workspace 的节点要求 isolatedPerBranch 或显式风险确认。
- 表达式引用必须在当前 scope 中确定且可达。

## 19. 测试矩阵

### 单元测试

- Run/Execution/Scope 所有合法与非法迁移。
- If expression 和 outlet。
- Parallel fork token 唯一性。
- Join exclusive/all/any barrier。
- Loop 0/1/N 次、limit fail/done。
- Scope-aware template resolution。
- Scheduler quiescence/deadlock 判断。
- 幂等 token/arrival 写入。

### 集成测试

- Start -> If(true) -> Agent -> Exclusive Join -> Shell。
- Start -> If(false) -> Shell -> Exclusive Join -> Agent。
- Parallel 两个 Shell -> Join all -> Agent，Agent 读取 Join 聚合结果。
- Parallel 一个 branch 失败，failFast 取消 sibling。
- Parallel waitAll 收集成功和失败结果后 Join failed。
- Join any 首个成功后取消其余 Agent/Shell。
- Loop Agent 执行 3 次后 condition false -> next Shell。
- Loop 达到上限 -> failed。
- Loop iteration 2 Agent retry 后成功，不覆盖 iteration 1 result。
- Parallel 内嵌 Loop、Loop 内嵌 Parallel。
- Approval 位于 Parallel branch，其他 branch 继续运行。
- 进程在 fork、Join arrival、Agent completed 后崩溃，恢复不重复执行。
- Run cancel 等待 Agent/Shell 收敛。

### 真实 runtime 测试

- 核心编排使用 Fake Agent 保证确定性。
- 单独增加 opt-in 的 Codex App Server workflow E2E：Agent execution completed 后生成下游 token。
- 不把外部 Codex 可用性作为核心 scheduler 测试前提。

## 20. 实施记录

### Phase 1：运行时基础（已完成）

- 新增 execution/token/scope/arrival schema 和 repository。
- 新增 Execution Machine 和非法迁移事件。
- 把当前顺序 Start -> Shell -> Agent 迁移到 token scheduler，保持行为不变。

### Phase 2：If 与 Exclusive Join（已完成）

- Expression parser。
- IfHandler、exclusive JoinHandler。
- 移除批量 skip branch 逻辑。

### Phase 3：Parallel 与 Join（核心已完成）

- Parallel scope、branch limiter、all/any barrier。
- failure/cancel policy。
- branch workspace 和 reconcile port（生产增强项）。

### Phase 4：Loop（核心已完成）

- Loop scope 和 iteration execution。
- execution-aware Agent/session/result。
- scope-aware template resolver（生产增强项）。
- 移除 reset downstream loop 原型。

### Phase 5：恢复与 UI（本地恢复已完成）

- crash recovery、deadlock detection 已完成；多进程 scheduler lease 为生产增强项。
- execution/scope/iteration 查询 API。
- UI branch/iteration trace。

每个 Phase 都必须保持：typecheck、state machine unit tests、scheduler unit tests、Run Service integration tests 和文档同步。

## 21. 明确不采用的方案

- 不使用静态 `all incoming succeeded` 作为所有节点的通用 ready 判定。
- 不用 reset/覆盖 `RunNodeRecord` 实现 Loop。
- 不在 If 未选分支上做无 scope 的全图批量 skip。
- 不让 control handler 直接写 DB 或启动 Agent/Shell。
- 不把 Parallel/Loop 图本身编码进 XState；XState/transition table 只约束实体生命周期，token engine 负责图编排。
- 不在一次事务外分别保存 result 和创建下游 token。
- 不允许模糊的隐式 Join 或跨 scope 读取“全局最新 output”。

## 22. 完成定义

只有同时满足以下条件，才认为控制流编排完成：

- 四类 control node 使用独立 handler，不再硬编码在 Run Service。
- 顺序、If、Parallel/Join、Loop 都由同一 token scheduler 推进。
- Agent/Shell result 与下游 token 原子持久化。
- Loop/Parallel 每次 execution 结果可独立查询。
- Retry/cancel/approval/crash recovery 不重复执行已完成 activation。
- Validator 能拒绝非结构化和有歧义的图。
- Fake Agent 全矩阵集成测试通过，并有 opt-in Real Codex workflow E2E。

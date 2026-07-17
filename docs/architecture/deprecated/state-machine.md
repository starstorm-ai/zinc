# State Machine 技术实现与代码设计

> **Deprecated for target design:** 本文描述当前 DSL `0.2` 状态表。纯状态迁移原则继续保留，但 `0.3` 的 Token、Execution、State Snapshot 和原子提交语义以 `../workflow-dataflow.md` 为准。

日期：2026-07-12

当前决策：代码目前使用 `transition.ts` 的纯 transition table，而不是 XState。下一阶段继续保持 State Machine 只约束 Run/Execution/Control Scope 生命周期；workflow 图推进由 token-driven Orchestration Engine 负责。不要把 Parallel/Loop 图本身编码进 XState。完整设计见 `control-flow-orchestration.md`。

## 1. 职责边界

State Machine 模块只负责定义 run 和 node 的合法状态、事件、迁移和副作用声明。

它不负责：

- 不读取或写入数据库。
- 不启动 workflow run。
- 不调度节点。
- 不执行 CLI。
- 不操作 Git。
- 不推送 UI 事件。

它提供纯粹、可测试、可复用的状态约束。Run Service 是状态机的使用方和持久化方。

状态机只描述编排生命周期，不描述任务质量。比如 Agent Node 的 `succeeded` 表示该节点执行器完成了它被要求做的动作，不保证 agent 修改的代码通过测试。任务质量由 Run Service 结合 `processStatus`、Runtime MCP structured result 和验证节点结果另行记录。

## 2. 实现选择

当前阶段使用无依赖的纯 transition table；如果未来状态层级、actor supervision 或可视化需求显著增加，可以在不改变 `StateMachinePort` 的前提下替换为 XState v5。

保留抽象边界的原因：

- transition table 已能明确表达 `waiting`、`canceling`、`retrying` 等生命周期。
- 纯函数容易测试，不引入 scheduler 副作用。
- Run Service/Orchestration Engine 只依赖 transition contract，不依赖具体库。
- Flow Token、Join barrier、Parallel branch 和 Loop iteration 属于编排数据，不属于单个实体状态机。

## 3. 状态机层次

分三层：

1. Run Machine：管理整个 workflow run 状态。
2. Execution Machine：管理一次 node activation 和其 retry attempts。
3. Control Scope Machine：管理 Parallel/Loop scope 的关闭、失败和取消。

Run Service/Orchestration Engine 为每个 run 使用一个 Run Machine，为每次节点激活使用 Execution Machine，并为 Parallel/Loop 实例使用 Control Scope Machine。`RunNodeRecord` 只是 node 级投影。

## 4. Run Machine

状态：

```ts
type RunState =
  | "created"
  | "preparing"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "canceling"
  | "canceled";
```

事件：

```ts
type RunMachineEvent =
  | { type: "PREPARE" }
  | { type: "START" }
  | { type: "WAIT" }
  | { type: "UNWAIT" }
  | { type: "COMPLETE" }
  | { type: "FAIL"; error: unknown }
  | { type: "CANCEL"; reason?: string }
  | { type: "CANCELED" };
```

迁移规则：

| 当前状态 | 事件 | 目标状态 |
|---|---|---|
| created | PREPARE | preparing |
| created | CANCEL | canceling |
| preparing | START | running |
| preparing | FAIL | failed |
| preparing | CANCEL | canceling |
| running | WAIT | waiting |
| running | COMPLETE | succeeded |
| running | FAIL | failed |
| running | CANCEL | canceling |
| waiting | UNWAIT | running |
| waiting | FAIL | failed |
| waiting | CANCEL | canceling |
| canceling | CANCELED | canceled |

终态：

- `succeeded`
- `failed`
- `canceled`

## 5. Execution Machine

状态：

```ts
type ExecutionState =
  | "pending"
  | "ready"
  | "running"
  | "waiting"
  | "retrying"
  | "succeeded"
  | "failed"
  | "skipped"
  | "canceling"
  | "canceled";
```

ExecutionState 与结果维度的关系：

- `ExecutionState`：一次 node activation 的调度状态，例如 pending、running、succeeded、failed。
- `AgentProcessStatus`：agent runtime session 事实，例如 completed、failed、timed_out。
- `AgentReportedOutcome`：agent 通过 execution-scoped Runtime MCP `submit_result` 自报，例如 success、partial、blocked。
- `VerificationStatus`：测试/审查/审批等外部证据，例如 passed、failed。

State Machine 只处理第一类。

事件：

```ts
type ExecutionMachineEvent =
  | { type: "ACTIVATE" }
  | { type: "START" }
  | { type: "WAIT"; kind: "approval" | "barrier" | "resource" }
  | { type: "WAKE" }
  | { type: "SUCCEED"; output?: unknown }
  | { type: "FAIL"; error: unknown }
  | { type: "RETRY" }
  | { type: "RETRY_READY" }
  | { type: "SKIP"; reason?: string }
  | { type: "CANCEL"; reason?: string }
  | { type: "CANCELED" };
```

迁移规则：

| 当前状态 | 事件 | 目标状态 |
|---|---|---|
| pending | ACTIVATE | ready |
| pending | SKIP | skipped |
| ready | START | running |
| ready | CANCEL | canceled |
| running | WAIT | waiting |
| running | SUCCEED | succeeded |
| running | RETRY | retrying |
| running | FAIL | failed |
| running | CANCEL | canceling |
| waiting | WAKE | ready |
| waiting | CANCEL | canceling |
| retrying | RETRY_READY | ready |
| canceling | CANCELED | canceled |

`SUCCEED` 的含义是“节点执行器认为该节点动作完成”。对 Agent Node 来说，通常对应 agent 进程 `processStatus = completed`。它不等同于业务任务验证通过。

Runtime MCP `submit_result` 不是 Execution Machine event。它只写 candidate result；只有 provider terminal event 到达、AgentNodeExecutor 完成 result policy 校验并返回 typed outcome 后，Scheduler 才向状态机发送 `SUCCEED/FAIL/CANCELED`。

终态：

- `succeeded`
- `failed`
- `skipped`
- `canceled`

## 6. Control Scope Machine

状态：

```ts
type ScopeState = "open" | "closing" | "completed" | "failed" | "canceled";

type ScopeMachineEvent =
  | { type: "CLOSE" }
  | { type: "COMPLETE" }
  | { type: "FAIL"; error: unknown }
  | { type: "CANCEL" };
```

迁移规则：

| 当前状态 | 事件 | 目标状态 |
|---|---|---|
| open | CLOSE | closing |
| open | FAIL | failed |
| open | CANCEL | canceled |
| closing | COMPLETE | completed |
| closing | FAIL | failed |
| closing | CANCEL | canceled |

Parallel scope 从 fork 到 Join release 之间保持 open；Loop scope 从首次条件判断到 done/fail 之间保持 open。

## 7. Retry Guard

Execution Machine 不直接 sleep，也不调度下一次执行，只判断是否允许 retry。

```ts
interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  backoffMultiplier?: number;
  retryOnExitCodes?: number[];
  retryOnErrorCodes?: string[];
}

interface ExecutionMachineContext {
  attempt: number;
  retryPolicy?: RetryPolicy;
  lastError?: unknown;
}
```

Guard：

```ts
function canRetry(ctx: ExecutionMachineContext): boolean {
  return Boolean(ctx.retryPolicy && ctx.attempt < ctx.retryPolicy.maxAttempts);
}
```

Orchestration Engine 负责 backoff；时间到后发送 `RETRY_READY`，scheduler 再发送 `START`。

## 8. Approval Waiting

Approval Node 使用 Execution Machine 的 `waiting` 状态。

流程：

1. Node 进入 `running`。
2. Approval executor 发出 `WAIT`。
3. Run Machine 收到 `WAIT`，进入 `waiting`。
4. UI 调用 Run Service resolve approval。
5. Orchestration Engine 记录 decision，并向 Execution Machine 发送 `WAKE`。
6. Execution 回到 ready，由 scheduler 重新执行完成步骤。
7. 如果 run 处于 waiting，Run Machine 收到 `UNWAIT` 回到 running。

State Machine 不保存 approval decision，只规定状态迁移。

Join 的 `waiting(barrier)` 是内部等待，不应单独让 Run 进入 waiting；只有 scheduler 无 active work 且存在 approval/resource 等外部等待时，Run 才进入 waiting。

## 9. Cancel 语义

取消必须是两阶段：

- `CANCEL`：进入 `canceling`，表示正在终止外部资源。
- `CANCELED`：外部资源确认释放后进入 `canceled`。

这样可以避免 UI 误以为 run 已经结束，但底层 agent runtime session 仍在写文件。

## 10. Transition Contract 草案

```ts
interface StateMachinePort {
  transitionRun(state: RunState, event: RunMachineEvent): TransitionResult<RunState>;
  transitionExecution(
    state: ExecutionState,
    context: ExecutionMachineContext,
    event: ExecutionMachineEvent
  ): TransitionResult<ExecutionState>;
  transitionScope(state: ScopeState, event: ScopeMachineEvent): TransitionResult<ScopeState>;
}

interface TransitionResult<TState> {
  ok: boolean;
  state: TState;
  reason?: string;
}
```

非法迁移不能静默忽略。Orchestration Engine 必须记录 `orchestration.transition.rejected`，并使当前 scheduler command 失败。

## 11. 目录结构建议

```txt
src/main/state-machines/
  run-machine.ts
  execution-machine.ts
  scope-machine.ts
  transition.ts
  types.ts
  __tests__/
    run-machine.test.ts
    execution-machine.test.ts
    scope-machine.test.ts
```

## 12. 与其他模块的契约

对 Run Service 暴露：

```ts
interface StateMachineService {
  transitionRun(state: RunState, event: RunMachineEvent): TransitionResult<RunState>;
  transitionExecution(state: ExecutionState, context: ExecutionMachineContext, event: ExecutionMachineEvent): TransitionResult<ExecutionState>;
  transitionScope(state: ScopeState, event: ScopeMachineEvent): TransitionResult<ScopeState>;
}

interface TransitionResult<TState> {
  ok: boolean;
  state: TState;
  reason?: string;
}
```

State Machine 不返回或执行数据库、事件、retry timer 等副作用。所有副作用都由 Orchestration Engine 根据成功迁移执行。

## 13. 测试策略

单元测试覆盖：

- 所有合法迁移。
- 非法迁移拒绝。
- retry guard。
- canceling 两阶段。
- waiting/approval 流程。
- scope close/complete/fail/cancel。
- 终态不可再迁移。

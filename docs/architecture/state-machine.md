# State Machine 技术实现与代码设计

日期：2026-07-12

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

状态机只描述编排生命周期，不描述任务质量。比如 Agent Node 的 `succeeded` 表示该节点执行器完成了它被要求做的动作，不保证 agent 修改的代码通过测试。任务质量由 Run Service 结合 `processStatus`、Agent Report CLI 自报和验证节点结果另行记录。

## 2. 推荐实现

使用 XState v5。

原因：

- 状态机和 actor 模型适合 run/node 生命周期。
- 可以明确表达 `waiting`、`canceling`、`retrying` 等状态。
- 测试状态迁移容易。
- 后续可以把长任务 actor、approval actor、agent process actor 独立出来。

## 3. 状态机层次

建议分两层：

1. Run Machine：管理整个 workflow run 状态。
2. Node Machine：管理单个 node attempt 状态。

Run Service 为每个 run 创建一个 Run Machine，并为每个节点 attempt 创建 Node Machine。

## 4. Run Machine

状态：

```ts
type RunState =
  | "created"
  | "preparing"
  | "running"
  | "paused"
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
  | { type: "PAUSE" }
  | { type: "RESUME" }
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
| preparing | START | running |
| preparing | FAIL | failed |
| running | PAUSE | paused |
| running | WAIT | waiting |
| running | COMPLETE | succeeded |
| running | FAIL | failed |
| running | CANCEL | canceling |
| paused | RESUME | running |
| paused | CANCEL | canceling |
| waiting | UNWAIT | running |
| waiting | CANCEL | canceling |
| canceling | CANCELED | canceled |

终态：

- `succeeded`
- `failed`
- `canceled`

## 5. Node Machine

状态：

```ts
type NodeState =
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

NodeState 与结果维度的关系：

- `NodeState`：调度状态，例如 pending、running、succeeded、failed。
- `AgentProcessStatus`：agent runtime session 事实，例如 completed、failed、timed_out。
- `AgentReportedOutcome`：agent 通过 Agent Report CLI 自报，例如 success、partial、blocked。
- `VerificationStatus`：测试/审查/审批等外部证据，例如 passed、failed。

State Machine 只处理第一类。

事件：

```ts
type NodeMachineEvent =
  | { type: "READY" }
  | { type: "START" }
  | { type: "WAIT" }
  | { type: "RESOLVE_WAIT" }
  | { type: "SUCCEED"; output?: unknown }
  | { type: "FAIL"; error: unknown }
  | { type: "RETRY" }
  | { type: "SKIP"; reason?: string }
  | { type: "CANCEL"; reason?: string }
  | { type: "CANCELED" };
```

迁移规则：

| 当前状态 | 事件 | 目标状态 |
|---|---|---|
| pending | READY | ready |
| pending | SKIP | skipped |
| ready | START | running |
| ready | CANCEL | canceled |
| running | WAIT | waiting |
| running | SUCCEED | succeeded |
| running | FAIL | failed 或 retrying |
| running | CANCEL | canceling |
| waiting | RESOLVE_WAIT | running |
| waiting | CANCEL | canceling |
| retrying | START | running |
| canceling | CANCELED | canceled |

`SUCCEED` 的含义是“节点执行器认为该节点动作完成”。对 Agent Node 来说，通常对应 agent 进程 `processStatus = completed`。它不等同于业务任务验证通过。

终态：

- `succeeded`
- `failed`
- `skipped`
- `canceled`

## 6. Retry Guard

Node Machine 不直接 sleep，也不调度下一次执行，只判断是否允许 retry。

```ts
interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  backoffMultiplier?: number;
  retryOnExitCodes?: number[];
  retryOnErrorCodes?: string[];
}

interface NodeMachineContext {
  attempt: number;
  retryPolicy?: RetryPolicy;
  lastError?: unknown;
}
```

Guard：

```ts
function canRetry(ctx: NodeMachineContext): boolean {
  return Boolean(ctx.retryPolicy && ctx.attempt < ctx.retryPolicy.maxAttempts);
}
```

Run Service 负责根据 retrying 状态安排下一次 START。

## 7. Approval Waiting

Approval Node 使用 Node Machine 的 `waiting` 状态。

流程：

1. Node 进入 `running`。
2. Approval executor 发出 `WAIT`。
3. Run Machine 收到 `WAIT`，进入 `waiting`。
4. UI 调用 Run Service resolve approval。
5. Node Machine 收到 `RESOLVE_WAIT`。
6. Run Machine 收到 `UNWAIT`，回到 `running`。

State Machine 不保存 approval decision，只规定状态迁移。

## 8. Cancel 语义

取消必须是两阶段：

- `CANCEL`：进入 `canceling`，表示正在终止外部资源。
- `CANCELED`：外部资源确认释放后进入 `canceled`。

这样可以避免 UI 误以为 run 已经结束，但底层 agent runtime session 仍在写文件。

## 9. XState 代码草案

```ts
import { setup } from "xstate";

export const runMachine = setup({
  types: {} as {
    context: { runId: string };
    events: RunMachineEvent;
  }
}).createMachine({
  id: "run",
  initial: "created",
  states: {
    created: { on: { PREPARE: "preparing" } },
    preparing: {
      on: {
        START: "running",
        FAIL: "failed",
        CANCEL: "canceling"
      }
    },
    running: {
      on: {
        PAUSE: "paused",
        WAIT: "waiting",
        COMPLETE: "succeeded",
        FAIL: "failed",
        CANCEL: "canceling"
      }
    },
    paused: { on: { RESUME: "running", CANCEL: "canceling" } },
    waiting: { on: { UNWAIT: "running", CANCEL: "canceling" } },
    canceling: { on: { CANCELED: "canceled" } },
    succeeded: { type: "final" },
    failed: { type: "final" },
    canceled: { type: "final" }
  }
});
```

## 10. 目录结构建议

```txt
src/main/state-machines/
  run-machine.ts
  node-machine.ts
  transition.ts
  types.ts
  __tests__/
    run-machine.test.ts
    node-machine.test.ts
```

## 11. 与其他模块的契约

对 Run Service 暴露：

```ts
interface StateMachineService {
  transitionRun(state: RunState, event: RunMachineEvent): TransitionResult<RunState>;
  transitionNode(state: NodeState, context: NodeMachineContext, event: NodeMachineEvent): TransitionResult<NodeState>;
}

interface TransitionResult<TState> {
  ok: boolean;
  state?: TState;
  reason?: string;
  actions?: StateMachineAction[];
}
```

State Machine 可以返回 action 声明，例如：

- `emitRunEvent`
- `scheduleRetry`
- `markTerminal`

但 action 的实际执行由 Run Service 完成。

## 12. 测试策略

单元测试覆盖：

- 所有合法迁移。
- 非法迁移拒绝。
- retry guard。
- canceling 两阶段。
- waiting/approval 流程。
- 终态不可再迁移。

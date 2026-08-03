# `@any-harness/execution-engine` 包设计

日期：2026-08-03

状态：已完成 OSS 基线；Pro 控制流与后续项见 [`todo.md`](./todo.md)。

## 1. 定位

`execution-engine` 是平台无关、存储无关、Provider 无关的 Headless Workflow 执行内核。它消费 `CompiledWorkflow`，通过确定性的 Command/Planner/TransitionPlan 模型推进 ExecutionRun。

当前 `RunService` 中的调度和状态逻辑将迁入本包；Shell、Agent、SQLite、Timer 和 Event Transport 作为 Ports/Effects 注入。

## 2. 依赖

```text
execution-engine → workflow
execution-engine → node-schema
execution-engine → core
```

禁止依赖 SDK、platform-node、Electron、React、SQLite、Codex、Node `fs/child_process` 和 Pro。

## 3. 公共职责

- Execution Domain Model。
- Execution Command/Event。
- Pure Execution Planner。
- 状态机和不变量。
- Token、Scope、Packet、State Snapshot。
- 基础调度、Retry、Timeout、Cancel、Wait。
- NodeExecutor 和 ControlNodeHandler SPI。
- ExecutionStore Port。
- TransitionPlan 和 Effect。
- ExecutionCoordinator。
- ExecutionExtension SPI。

## 4. 禁止职责

- Workflow 编辑、文件写入和发布状态。
- 启动具体子进程。
- 解析 Codex/Agent Provider 消息。
- 执行 SQL。
- 直接 `setTimeout()`。
- 直接发布 Electron IPC。
- License/Entitlement 查询。

## 5. 目录设计

```text
packages/oss/execution-engine/
├── src/
│   ├── model/
│   │   ├── execution-run.ts
│   │   ├── node-attempt.ts
│   │   ├── node-run-summary.ts
│   │   ├── activation-token.ts
│   │   ├── execution-scope.ts
│   │   ├── data-packet.ts
│   │   └── state-snapshot.ts
│   ├── commands/
│   ├── events/
│   ├── projections/
│   │   └── node-run-projector.ts
│   ├── planner/
│   ├── transitions/
│   ├── coordinator/
│   ├── effects/
│   ├── executors/
│   ├── control-handlers/
│   ├── stores/
│   ├── extensions/
│   └── index.ts
└── test/
```

## 6. 命名

| 当前名称 | 目标名称 | 含义 |
|---|---|---|
| `RunRecord` | `ExecutionRun` | 整个运行实例 |
| `RunNodeRecord` | `NodeRunSummary` | 每个 Workflow Node 的 UI/Query read model |
| `NodeExecutionRecord` | `NodeAttempt` | 一次节点 attempt 的事实记录 |
| `FlowTokenRecord` | `ActivationToken` | 目标节点执行许可证 |
| `ControlScopeRecord` | `ExecutionScope` | Root/Parallel/Loop 边界 |
| `RunEvent` | `ExecutionEvent` | 持久化运行事件 |

`NodeAttempt` 是权威事实；`NodeRunSummary` 是由 Attempt/Event 投影得到的摘要，可以随时重建。

### 6.1 `NodeRunSummary` 是什么

`NodeRunSummary` 表示“一次 Workflow Run 中，某个静态 Workflow Node 当前整体看起来是什么状态”。它主要服务画布节点卡片、运行列表和 Query API，不参与调度决策。

```ts
export interface NodeRunSummary {
  runId: ExecutionRunId;
  workflowNodeId: NodeId;
  status: NodeRunStatus;
  attemptCount: number;
  activeAttemptCount: number;
  latestAttemptId?: NodeAttemptId;
  latestOutcome?: NodeOutcomeSummary;
  startedAt?: Instant;
  endedAt?: Instant;
}
```

它与 `NodeAttempt` 的关系是：

```text
一个 Workflow Node
  → 可能因 retry、loop、parallel activation 产生多个 NodeAttempt
  → Projector 按 ExecutionEvent/NodeAttempt 汇总
  → 得到一个 NodeRunSummary 供 UI/Query 使用
```

约束：

- 主键语义是 `(runId, workflowNodeId)`；具体 iteration、branch 和 attempt 仍查询 `NodeAttempt`。
- Summary 可以物化存储以提升查询性能，但不是 source of truth。
- Scheduler、Retry、Join 和 Recovery 禁止根据 Summary 做决定，必须读取 `NodeAttempt`、`ActivationToken` 和 `ExecutionScope`。
- 投影更新失败可以从 Event/Attempt 重建，因此不可把只存在于 Summary 的字段作为业务事实。

`Projection` 是它的实现模式，不作为公开 DTO 名称；内部负责构建它的组件命名为 `NodeRunProjector`，对外模型使用更直接的 `NodeRunSummary`。

## 7. Command

所有外部意图和异步结果转换为 typed command：

```ts
type ExecutionCommand =
  | StartRunCommand
  | ClaimReadyWorkCommand
  | CompleteAttemptCommand
  | ResolveWaitCommand
  | RetryNodeCommand
  | ResumeFromNodeCommand
  | CancelRunCommand
  | RecoverRunCommand
  | WakeScheduledWorkCommand;
```

每个 Command 包含：

- `commandId` 或 idempotency key。
- `runId`，Start 除外。
- `issuedAt`，由 Clock 注入。
- 必要的 expected revision/version。
- 可序列化 payload。

## 8. Planner 与 TransitionPlan

```ts
interface ExecutionPlanner {
  plan(
    snapshot: ExecutionSnapshot,
    command: ExecutionCommand,
    context: PlanningContext
  ): TransitionPlan;
}

interface TransitionPlan {
  runId: RunId;
  expectedRevision: number;
  events: readonly ExecutionEvent[];
  mutations: readonly ExecutionMutation[];
  effects: readonly ExecutionEffect[];
  nextWakeAt?: string;
}
```

Planner 必须纯：

- 不读写数据库。
- 不执行 Promise/I/O。
- 不调用系统时间和随机数。
- 不调用 NodeExecutor。
- 不发布事件。

## 9. Coordinator

```text
receive Command
→ load snapshot
→ planner.plan
→ store.commit(expectedRevision)
→ run effects after successful commit
→ convert async outcome to next Command
```

Coordinator 负责副作用边界，不包含节点 kind 分支和状态变更细节。

并发冲突时：

- `ExecutionStore.commit` 返回 `REVISION_CONFLICT`。
- Coordinator 重新加载并重算有限次数。
- Command 幂等确保不会重复创建 Attempt/Token。

## 10. Effects

```ts
type ExecutionEffect =
  | { type: "executor.invoke"; effectId: string; attemptId: AttemptId }
  | { type: "executor.cancel"; effectId: string; attemptId: AttemptId }
  | { type: "run.cancel-executors"; effectId: string; runId: RunId }
  | { type: "wakeup.schedule"; effectId: string; runId: RunId; at: string }
  | { type: "events.publish"; effectId: string; eventIds: string[] };
```

Effects 只在 Commit 成功后执行。所有 Effect 必须有稳定幂等 ID。

## 11. NodeExecutor

```ts
interface NodeExecutor {
  readonly nodeKinds: readonly NodeKind[];
  execute(context: NodeExecutionContext): Promise<NodeOutcome>;
  cancelAttempt?(attemptId: AttemptId, reason?: string): Promise<void>;
  cancelRun?(runId: RunId, reason?: string): Promise<void>;
}

type NodeOutcome =
  | { status: "succeeded"; output: JsonValue; outlets: string[] }
  | { status: "failed"; error: ExecutionError; retryable: boolean; output?: JsonValue }
  | { status: "waiting"; reason: string; details?: JsonValue; output?: JsonValue }
  | { status: "canceled"; error?: ExecutionError; output?: JsonValue };
```

Executor：

- 只收到解析并校验后的 Input。
- 不写 Store。
- 不创建 Token。
- 不改变 Run 状态。
- 通过 Event Sink 发送观察事件，不把事件作为完成信号。

## 12. ControlNodeHandler

If、Parallel、Join、Loop、Approval 等控制节点不能继续硬编码在 Coordinator：

```ts
interface ControlNodeHandler {
  readonly nodeKinds: readonly NodeKind[];
  plan(context: ControlNodeContext): ControlNodePlan;
}
```

Control Handler 仍是纯函数，其输出合并进 TransitionPlan。

哪些 Handler 属于 OSS、哪些由 `execution-engine-pro` 注册，在首次开源发布前确认。

## 13. ExecutionStore

```ts
interface ExecutionStore {
  create(initial: InitialExecutionAggregate): Promise<void>;
  load(runId: RunId): Promise<ExecutionSnapshot>;
  commit(plan: TransitionPlan): Promise<CommitResult>;
  list(query?: ExecutionQuery): Promise<readonly ExecutionRun[]>;
}
```

Store 实现必须保证一个 TransitionPlan 内：

- Attempt 状态迁移。
- Input/Output Packet。
- Token 消费和创建。
- State Snapshot/Update。
- Execution Event。
- Aggregate revision。

原子提交。

## 14. Recovery

OSS 基础 Recovery 至少保证：

- 识别未完成 Attempt。
- 不重复消费 Token。
- 不重复应用同一 Command。
- 可配置将无法恢复的运行标记 canceled/failed。

高级 Durable Resume、外部进程重新连接、Checkpoint、分布式 Lease 可由 Pro RecoveryStrategy 提供。

## 15. ExecutionExtension

```ts
interface ExecutionExtension {
  manifest: ExtensionManifest;
  controlHandlers?: readonly ControlNodeHandler[];
  schedulingPolicies?: readonly SchedulingPolicy[];
  recoveryStrategies?: readonly RecoveryStrategy[];
  stateReducers?: readonly StateReducer[];
}
```

安装扩展后，Engine 启动 Run 前比较 `CompiledWorkflow.requiredCapabilities` 和 Registry 提供能力。

## 16. 当前代码迁移

迁入：

- `src/main/runs/run-service.ts` 的调度、Token、Packet、State、Retry、Cancel、Reconcile。
- `src/main/state-machines/transition.ts`。
- `src/main/nodes/core/node-executor.ts`。
- `src/main/nodes/core/node-executor-registry.ts`。
- `src/main/nodes/core/evaluator.ts` 中运行表达式求值能力；纯 Workflow 校验部分留在 workflow。

不迁入：

- Agent/Shell Executor 实现，目标 platform-node。
- Store SQL 和文件，目标 platform-node。
- IPC/Event transport，目标 SDK/Desktop。
- Agent runtime records，目标 platform-node。

## 17. 测试

- Planner Table Tests。
- 状态迁移非法路径。
- Command 幂等。
- Expected Revision 并发冲突。
- Retry/backoff/wakeup。
- Token 唯一消费。
- Packet/State 原子完成。
- Parallel/Join/Loop golden trace（按最终 OSS/Pro 边界放置）。
- Crash point simulation：commit 前、commit 后、effect 前、effect 后。
- ExecutionStore Conformance。
- NodeExecutor Conformance。
- Recorded Command/Event replay。

## 18. 验收标准

- Engine 可在 Memory Store 中运行，无 Node.js API。
- Planner 为同步纯函数。
- 所有状态修改由 TransitionPlan 表达。
- 所有异步结果回流为 Command。
- Coordinator 中没有硬编码节点 kind。
- SQLite、Agent、Shell 不出现在 production dependencies。
- 当前关键 Integration Tests 可以通过新 SDK facade 复现。

## 19. 重构顺序

1. 先为当前 RunService 建立 Golden Command/Event/Snapshot fixtures。
2. 引入新命名与兼容映射，不改变 Store。
3. 把现有状态迁移统一到 transition reducer。
4. 抽出 Command 和纯 `finish`/`reconcile` Planner。
5. 抽出 TransitionPlan，旧 Store 先实现 Commit Adapter。
6. 把控制节点迁入 Handler Registry。
7. 抽出 Effect Runner 和 Executor outcome command。
8. 替换全量 StorePort 为 ExecutionStore。
9. SDK 切换新 Engine 后删除旧 RunService。

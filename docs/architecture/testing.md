# `@any-harness/testing`

> 状态：确定性测试工具与 Memory Adapter 已实现；公开 conformance/golden/replay kit 尚未完成，见 [engineering-backlog.md](../engineering-backlog.md)。

## 1. 定位

`testing` 提供 OSS、Pro、Platform Adapter 与第三方扩展可复用的测试构件。它不是生产 Runtime，生产包不得把它放入 runtime dependency 或用 Fake 替代未实现能力。

## 2. 依赖

```text
testing → core
testing → node-schema
testing → workflow
testing → execution-engine
testing → sdk
```

禁止依赖 Pro、Electron、真实 Codex、真实 Shell 和生产 SQLite Adapter。消费者通常只在 `devDependencies` 中安装。

## 3. 当前导出

```text
FakeClock
DeterministicIdGenerator
MemoryWorkflowRepository
MemoryExecutionStore
ControllableExecutor
DeterministicExecutor
WorkflowBuilder / workflowBuilder
workflowGraph fixture helper
fakeProfile
BUILTIN_NODE_KINDS re-export
```

尚未导出：Repository/Store/Executor conformance suite、golden fixture loader、trace recorder、replay、crash point harness、Fake Agent event source。

## 4. Deterministic Time 与 ID

```ts
class FakeClock implements Clock {
  now(): string; // ISO timestamp
  set(instant: string | Date): void;
  advanceBy(milliseconds: number): void;
}

class DeterministicIdGenerator implements IdGenerator {
  next(prefix: string): string;
  reset(): void;
}
```

测试不得依赖随机 ID 或不受控系统时间。Retry/wake 测试应推进 Fake Clock 或受控 Scheduler；不能用长时间 `sleep` 猜测异步完成。

## 5. Memory Adapters

### MemoryWorkflowRepository

当前遵守：

- clone on read/write；
- `expectedRevision` conflict；
- revision regression 拒绝；
- WorkflowVersion 独立存储与排序；
- 删除 Workflow 同时删除其 versions。

### MemoryExecutionStore

当前遵守：

- Run ID 唯一。
- `TransitionPlan.expectedRevision` 检查。
- replacement snapshot 必须是 next revision。
- 整个 Snapshot 原子替换。
- clone on read/write。
- 保存 commit 记录供测试断言。

Memory 实现必须与 SQLite 跑同一 conformance suite；当前 suite 尚未提取，不能默认二者语义已被完整证明一致。

## 6. Executors

```ts
const executor = new ControllableExecutor(["test:node"]);
const invocationPromise = executor.nextInvocation();

const executionPromise = executor.execute(context);
const invocation = await invocationPromise;
invocation.complete({
  status: "succeeded",
  output: { value: 1 },
  outlets: ["success"],
});
await executionPromise;
```

- `ControllableExecutor` 捕获 invocation，由测试决定 complete/fail 时机，适合并发、取消竞态和单写队列测试。
- `DeterministicExecutor` 为固定 outcome 或 outcome callback，适合线性黑盒 fixture。
- 两者都实现真实 `NodeExecutor` Port，不绕开 `NodeExecutionContext`。

当前 helper 没有内置 cancel 行为；测试 cancel contract 时应使用专属 Fake 或扩展该工具，而不是假设 cancel 已记录。

## 7. Workflow Fixtures

### WorkflowBuilder

当前 fluent API：

```ts
const graph = workflowBuilder()
  .named("Example")
  .node("first", "test:node")
  .node("second", "test:node")
  .connect("first", "success", "second")
  .build();
```

Builder 输出 `EditableWorkflowGraph`，不是 `WorkflowDocument`。它通过 Node Definition Registry normalize 节点；只支持已注册 Kind。

### `workflowGraph()`

用 declarative nodes/edges 快速生成当前内置 Definition 的合法 graph，可设置 retry、timeout、state 与 maxConcurrency。`fakeProfile` 提供 Fake Agent profile。

Fixture helper 只能减少样板，不能绕过 Schema/Validation 或直接构造私有 Aggregate。

## 8. 当前全仓测试分布

| 层次 | 位置 |
| --- | --- |
| Core/Node Schema/Workflow | 对应 `packages/oss/*/src/**/*.test.ts` |
| SDK application | `packages/oss/sdk/src/application/*.test.ts` |
| Engine coordinator/reliability | `packages/oss/execution-engine/src/**/*.test.ts` |
| Agent/Shell/SQLite/Runtime MCP | `packages/oss/platform-node/src/**/*.test.ts` |
| Desktop Main/Renderer pure logic | `apps/desktop/src/**/*.test.ts(x)` |
| 真实 Codex opt-in | `packages/oss/platform-node/src/agent/*.e2e.test.ts` |

默认 `npm test` 只运行 `vitest.config.ts` 中的可重复测试。真实 Codex 通过 `npm run test:e2e:codex` 单独运行；Electron package smoke 属于打包验证，不应伪装成 unit test。

## 9. 目标 Conformance Kit

未来由 `@any-harness/testing` 导出工厂式 contract：

```ts
runWorkflowRepositoryContract(() => createRepository());
runExecutionStoreContract(() => createStore());
runNodeExecutorContract(() => createExecutor());
runWorkflowExtensionContract(() => createExtension());
runExecutionExtensionContract(() => createExtension());
```

测试实现通过公开 Port 创建，suite 不 import 具体 Adapter internals。

### WorkflowRepository Contract

- create/get/list/delete 与 clone semantics。
- expected revision、revision regression。
- immutable publication、version uniqueness/order。
- concurrent save/publish。

### ExecutionStore Contract

- initial aggregate、atomic commit、revision conflict。
- invalid replacement plan。
- Event/Packet/Token/State 同一 snapshot。
- active run/list/find attempt/delete by workflow。

### NodeExecutor Contract

- NodeKind registration 与 duplicate handling。
- Outcome union、event ordering、cancel idempotency。
- 不直接修改 Store/Aggregate。

### Extension Contract

- manifest/API version、provides/requires。
- duplicate registration、determinism、missing capability。

## 10. Golden、Replay 与 Crash（目标设计）

目标 fixture 结构：

```text
fixtures/
  workflows/v1/
  compiled-workflows/v1/
  execution-traces/v1/
  compatibility/
```

一个 golden scenario 应固定：Workflow Document、Command/Clock/ID、Executor Outcomes、Event Trace 和 Final Snapshot。Golden 更新必须显式审查 diff，测试不能自动覆盖。

Replay 需要记录 Command、clock advance、deterministic IDs、Executor Outcome、commit revision 和 events。Crash matrix 至少覆盖 commit 前后、effect 前后、duplicate completion、retry/cancel race 和多 Coordinator revision conflict。

当前 Engine 还没有完整 Effect/Outbox，因此相应 crash replay 只能作为目标，不能写成已具备保证。

## 11. Pro 与第三方测试

- `testing` 不 import Pro。
- Pro 在私有 CI 中调用 OSS 公开 contract。
- OSS N/N+1 与 Pro N 的 compatibility matrix 由私有发布流程维护。
- 第三方 Adapter/Executor 不需要 deep import OSS internals。
- Fake entitlement/license data 留在 Pro tests，不进入公开 fixture。

## 12. 代码位置

```text
packages/oss/testing/src/
  builders/workflow-builder.ts
  clocks/fake-clock.ts
  executors/controllable-executor.ts
  ids/deterministic-id-generator.ts
  repositories/memory-workflow-repository.ts
  stores/memory-execution-store.ts
  runtime-fixtures.ts
  index.ts
```

## 13. 验收标准

- 测试工具只使用公开 contract，不要求源码 deep import。
- Memory Adapter 不比 SQLite 语义更宽松。
- 时间、ID 和异步完成可确定控制。
- 默认测试不访问网络、真实 Codex 或用户凭据。
- 当前导出与未来 conformance/golden 目标明确区分。

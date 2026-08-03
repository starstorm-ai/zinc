# `@any-harness/testing` 包设计

日期：2026-08-03

状态：已完成基础测试工具和首批回归；测试矩阵见 [`todo.md`](./todo.md)。

## 1. 定位

`testing` 是公开测试工具和 Conformance Kit，为 OSS、Pro、平台 Adapter 和第三方扩展提供统一回归标准。

它不是生产 Runtime，不应被生产代码依赖。

## 2. 依赖

```text
testing → sdk
testing → execution-engine
testing → workflow
testing → node-schema
testing → core
```

禁止依赖 Pro、Electron、真实 Codex、真实 Shell 和生产数据库实现。

其他包只能在 `devDependencies` 中依赖 testing。

## 3. 公共职责

- Fake Clock。
- Deterministic IdGenerator。
- Memory WorkflowRepository。
- Memory ExecutionStore。
- Deterministic/Fake NodeExecutor。
- Fake Agent-style Event Source。
- Workflow Builder。
- Versioned Fixtures loader。
- Repository/Store/Executor/Extension Conformance Suites。
- Command/Event Trace recorder 和 replay helper。
- Crash point 和并发冲突测试工具。

## 4. 禁止职责

- 生产默认实现。
- 真实环境变量、文件路径或网络。
- 为测试方便修改领域不变量。
- 依赖私有 Pro 类型。
- 通过 sleep 等待异步状态。
- 共享进程全局 mutable fixture。

## 5. 目录设计

```text
packages/oss/testing/
├── src/
│   ├── clocks/
│   │   └── fake-clock.ts
│   ├── ids/
│   │   └── deterministic-id-generator.ts
│   ├── repositories/
│   │   └── memory-workflow-repository.ts
│   ├── stores/
│   │   └── memory-execution-store.ts
│   ├── executors/
│   │   ├── deterministic-executor.ts
│   │   └── controllable-executor.ts
│   ├── builders/
│   │   ├── workflow-builder.ts
│   │   └── execution-builder.ts
│   ├── fixtures/
│   ├── traces/
│   │   ├── trace-recorder.ts
│   │   └── replay.ts
│   ├── crash/
│   ├── conformance/
│   │   ├── workflow-repository.ts
│   │   ├── execution-store.ts
│   │   ├── node-executor.ts
│   │   ├── workflow-extension.ts
│   │   └── execution-extension.ts
│   └── index.ts
└── test/
```

## 6. Fake Clock 和 ID

```ts
class FakeClock implements Clock {
  now(): Date;
  advanceBy(milliseconds: number): void;
  set(instant: Date): void;
}

class DeterministicIdGenerator implements IdGenerator {
  next(namespace: string): string;
}
```

测试不得依赖真实时间、随机 ID 或阻塞 sleep。Retry/backoff 通过推进 Fake Clock 测试。

## 7. Memory Repositories

Memory 实现必须遵守与 SQLite 相同的事务和并发语义：

- Expected Revision。
- Command idempotency。
- TransitionPlan 原子 commit。
- 读取返回 clone/immutable snapshot。
- 可配置 crash point。
- 可记录所有 commit 以供断言。

Memory Store 不能成为“更宽松”的实现，否则 Conformance 无意义。

## 8. Deterministic Executor

```ts
const executor = new ControllableExecutor();

const invocation = await executor.nextInvocation();
invocation.complete({
  status: "succeeded",
  output: { value: 1 },
  outlets: ["success"]
});
```

支持：

- 同步完成。
- 受控异步完成。
- 失败/重试。
- Waiting。
- Cancel。
- Event stream。
- 并发 invocation 顺序断言。

## 9. Workflow Builder

Builder 只用于提高测试可读性，输出必须是合法公开 `WorkflowDocument`：

```ts
const workflow = workflowBuilder()
  .agent("research")
  .shell("verify")
  .connect("research", "success", "verify")
  .build();
```

Builder 不绕过 Schema/Validation，不直接构造内部 Compiled 类型。

## 10. Conformance Suites

### WorkflowRepository

验证：

- Create/Get/List。
- Revision 单调递增。
- Expected Revision conflict。
- Idempotency replay/conflict。
- Publish immutable revision。
- 并发 apply。

### ExecutionStore

验证：

- Initial aggregate。
- Atomic TransitionPlan commit。
- Revision conflict。
- Token/Packet/Event 同事务。
- 重复 command/effect 不重复写。
- Crash 后可恢复快照。

### NodeExecutor

验证：

- 合法 NodeKind 声明。
- Outcome union。
- Cancel 幂等。
- 不直接修改 Store。
- Event 完成顺序。

### Extension

验证：

- Manifest/API Version。
- Provides/Requires Capability。
- 重复注册。
- Compiler/Handler 确定性。
- 缺少 Capability 时的稳定失败。

## 11. Golden Fixtures

根目录统一保存跨包 fixtures：

```text
fixtures/
├── workflows/v1/
├── compiled-workflows/v1/
├── commands/
├── execution-traces/
└── compatibility/
```

关键测试形式：

```text
WorkflowDocument
+ Command Sequence
→ Compiled Workflow Snapshot
→ Execution Event Trace
→ Final Execution Snapshot
→ Result
```

Golden 更新必须在 PR 中显式展示 diff，不能由测试自动覆盖。

## 12. Replay

Trace Recorder 记录：

- Command。
- Clock advance。
- Generated IDs 或 deterministic seed。
- Executor Outcome。
- Commit revision。
- Emitted events。

Replay 在新 Engine 版本中重新执行并比较：

- Event type/order/payload。
- Token/Attempt/State invariants。
- Final result。
- Capability diagnostics。

允许通过显式 upgrade 更新 fixture version，禁止静默忽略字段。

## 13. Crash/Concurrency Matrix

至少覆盖：

- Commit 前崩溃。
- Commit 后 Effect 前崩溃。
- Executor 已执行但 Outcome Command 未提交。
- Outcome 已提交但事件未发布。
- 两个 Coordinator 同时 claim。
- Retry wakeup 与 cancel 竞态。
- Join release 与 branch completion 竞态。

## 14. Pro 测试方式

`testing` 不 import Pro。Pro 包在自己的 test 中调用公开 Conformance：

```ts
runExecutionExtensionContract(() => createExecutionEngineProExtension(...));
```

Compatibility Matrix 在私有 CI 中组合 OSS N/N+1 和 Pro N。

## 15. 当前测试迁移

| 当前测试 | 目标 |
|---|---|
| `workflow-service.test.ts` | workflow unit + repository contract |
| `run-service.integration.test.ts` | SDK/Engine golden integration |
| `run-service.reliability.test.ts` | crash/concurrency/replay |
| `node-executor-registry.test.ts` | execution-engine unit |
| Agent/Shell executor tests | platform-node + NodeExecutor contract |
| Runtime MCP tests | platform-node agent result-channel |
| Renderer model tests | apps/desktop renderer |
| Codex E2E | platform-node opt-in E2E |

## 16. 测试分层

```text
Unit
  → 当前包纯逻辑

Contract
  → Port/SPI 实现一致性

Integration
  → SDK + Memory/SQLite + Fake/Real Executor

Golden/Replay
  → 跨版本行为回归

E2E
  → CLI/MCP/Desktop/Codex 真实入口
```

## 17. 验收标准

- OSS 第三方可安装 testing 并验证自定义 Adapter/Executor。
- 所有 Retry/Timeout 测试无真实 sleep。
- Memory 和 SQLite 运行同一 Store Contract。
- Engine 关键路径有 Golden Trace。
- Pro 使用公开测试 API，不需要 OSS 内部 deep import。
- 当前 97 个通过测试有明确的新归属，无测试静默删除。

## 18. 重构顺序

1. 先迁移 Fake Clock/ID 和 Memory Store。
2. 将现有 runtime fixtures 转为公开 Workflow Builder。
3. 为当前 RunService 记录 Golden Traces。
4. 建立 WorkflowRepository/ExecutionStore Contract。
5. 新 Engine 开发同时运行旧/新 trace 比较。
6. platform-node 接入 Conformance。
7. Pro 包接入相同 Extension Contract。
8. CLI/MCP/Desktop 增加黑盒 E2E。

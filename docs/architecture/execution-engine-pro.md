# `@any-harness/execution-engine-pro` 包设计

日期：2026-08-03

状态：目标设计，尚未实现。闭源商业包。

## 1. 定位

`execution-engine-pro` 基于公开 `ExecutionExtension` SPI 提供高级控制流、恢复、隔离、调度和企业运行能力。

它不能修改 OSS Engine 内部状态，也不能直接依赖 `workflow-pro`。双方只通过公开 `CompiledWorkflow` 和 Capability 对接。

## 2. 依赖

```text
execution-engine-pro → execution-engine
execution-engine-pro → workflow
execution-engine-pro → node-schema
execution-engine-pro → core
execution-engine-pro → entitlements
```

OSS 包通过 `peerDependencies` 对齐主版本。禁止依赖 workflow-pro、Electron、React 和具体 SQLite 实现。

## 3. 推荐商业能力

- Parallel/Join 高级控制区。
- Loop 高级控制和并发迭代。
- 企业 Approval/Human-in-the-loop。
- Durable Resume。
- Recovery Strategy。
- Checkpoint。
- Workspace/Branch 隔离。
- 配额和公平调度。
- 分布式 Worker/Lease。
- 高级 Audit/Execution Policy。

最终 OSS/Pro 边界在首次公开发布前确认。

## 4. 禁止职责

- 修改 Workflow Document。
- 提供 authoring UI。
- 直接读取 License 文件或用户账号。
- 绕过 TransitionPlan 直接修改 Store。
- 直接 import SQLite Store 实现。
- 在纯 Handler/Policy 中执行 I/O。
- 依赖 workflow-pro 内部数据。

## 5. 目录设计

```text
packages/pro/execution-engine-pro/
├── src/
│   ├── extension/
│   │   └── create-execution-engine-pro-extension.ts
│   ├── control-handlers/
│   │   ├── parallel/
│   │   ├── join/
│   │   ├── loop/
│   │   └── approval/
│   ├── recovery/
│   ├── checkpoints/
│   ├── scheduling/
│   ├── workspace-isolation/
│   ├── quotas/
│   ├── audit/
│   └── index.ts
└── test/
```

## 6. 公开入口

```ts
export interface ExecutionEngineProOptions {
  entitlements: EntitlementProvider;
  workspaceProvider?: WorkspaceProvider;
  checkpointStore?: CheckpointStore;
  workerProvider?: WorkerProvider;
  policies?: readonly ExecutionPolicy[];
}

export function createExecutionEngineProExtension(
  options: ExecutionEngineProOptions
): ExecutionExtension;
```

平台资源通过 Port 注入，Pro 包不硬编码 platform-node。

## 7. Capability

示例：

```text
execution.parallel@1
execution.loop@1
execution.approval@1
execution.durable-resume@1
execution.checkpoint@1
execution.workspace-isolation@1
execution.distributed-workers@1
execution.quotas@1
```

Engine Start 前比较：

```text
CompiledWorkflow.requiredCapabilities
⊆ EngineRegistry.providedCapabilities
```

缺少能力返回 `CAPABILITY_NOT_AVAILABLE`，不能降级为不同运行语义。

## 8. Control Handler

Pro Control Handler 必须通过公开纯接口产生计划：

```ts
interface ControlNodeHandler {
  readonly nodeKinds: readonly NodeKind[];
  plan(context: ControlNodeContext): ControlNodePlan;
}
```

Handler 不读写 DB、不调用 Executor、不检查 License。授权已在 Extension 注册时完成。

## 9. Parallel/Join

Parallel/Join 设计需要保留：

- ExecutionScope。
- Branch ID。
- JoinArrival。
- State Snapshot branch isolation。
- `all/any` release policy。
- Branch failure policy。
- Cancel losing branches。
- Exactly-once Join release。

所有状态变化通过 TransitionPlan 提交。JoinArrival 的唯一性由 ExecutionStore Contract 保证。

## 10. Loop

Loop Handler 负责：

- 明确 loop scope。
- Iteration counter/max limit。
- Body/Done outlet。
- State snapshot 进入和合并。
- Retry 与 iteration 的独立编号。
- 防止无界循环。

未来并发 map/foreach 不复用普通 Loop 的隐式字段，应作为独立 Capability/Handler。

## 11. Approval

企业 Approval 建议建模为通用 Wait：

```ts
interface WaitRequest {
  kind: string;
  schema: JsonSchema;
  expiresAt?: string;
  allowedResolvers?: string[];
}
```

Approval Adapter/UI/MCP 提交 `ResolveWaitCommand`。Handler 不直接弹窗、发邮件或访问用户系统。

## 12. Durable Recovery

RecoveryStrategy 输入持久化快照和 Effect 状态，输出 Recovery Command/Plan：

```text
restart
→ load active runs
→ inspect committed attempts/effects/leases
→ strategy.planRecovery
→ commit recovery plan
→ resume/cancel/retry effects
```

要求：

- 不重复消费 Token。
- 不重复提交外部副作用，或要求 Executor 提供幂等键。
- 明确区分“可重新连接”“可重试”“必须人工确认”。
- 恢复行为进入 Event Trace。

## 13. Checkpoint

Checkpoint 是 Execution Aggregate 的显式版本锚点，可关联 Workspace artifact：

```ts
interface CheckpointStore {
  create(input: CreateCheckpointInput): Promise<CheckpointRef>;
  restore(input: RestoreCheckpointInput): Promise<void>;
}
```

Engine 只保存 `CheckpointRef`，文件/Git/对象存储由 Adapter 实现。

## 14. Workspace Isolation

通过公开 `WorkspaceProvider` 注入：

```ts
interface WorkspaceProvider {
  prepareRun(input: PrepareRunWorkspaceInput): Promise<RunWorkspace>;
  prepareBranch(input: PrepareBranchWorkspaceInput): Promise<BranchWorkspace>;
  checkpoint(input: WorkspaceCheckpointInput): Promise<CheckpointRef>;
  close(input: CloseWorkspaceInput): Promise<void>;
}
```

旧 GitService 已删除，不再作为迁移来源。Port 稳定后，可由 `platform-node`
提供新的 Git worktree/checkpoint Adapter；Pro 只依赖公开 `WorkspaceProvider` 接口。

## 15. Scheduling 和 Quota

SchedulingPolicy 必须基于显式输入：

- Run/tenant/project identity。
- Ready work。
- Current leases/concurrency。
- Quota snapshot。
- Clock。

输出 claim/deny/defer decision，不直接修改 Store。

分布式调度需要 Lease ID、expiresAt、heartbeat 和 fencing token，避免两个 Worker 完成同一 Attempt。

## 16. Entitlement 生命周期

- Extension 创建时验证产品 entitlement。
- Start Run 时记录所需 Capability snapshot。
- 长运行过程中 License 过期不应在任意状态迁移点突然破坏一致性。
- 新 Run/Resume/Pro Command 是否允许由产品策略决定。
- Entitlement 变化以公共 capability change 事件通知 SDK。

## 17. 当前实现

`packages/pro/execution-engine-pro` 当前只导出 `implemented: false` Placeholder。旧高级控制流实现已经删除，不作为可迁移代码来源；Parallel/Join、Loop、Approval、WorkspaceProvider 和 durable recovery 必须基于公开 SPI 重新实现。

基础 Token/Packet/Scope 模型和通用 Handler SPI 必须留在 OSS Engine。

## 18. 测试

- `runExecutionExtensionContract()`。
- Parallel/Join all/any/failure/cancel trace。
- Loop limit/retry/state trace。
- Approval resolve/expire/unauthorized resolver。
- Crash recovery matrix。
- Checkpoint create/restore failure。
- Workspace Provider conformance。
- Distributed lease/fencing simulation。
- Quota fairness deterministic tests。
- Entitlement activation/expiry matrix。
- OSS N/N+1 与 Pro N compatibility。

## 19. 安全与发布

- 私有 Registry 发布。
- 不发布 source map 或私有测试算法 fixture。
- Tarball 白名单。
- 不持久化 License Secret 到 Execution Event。
- Pro diagnostics 不泄漏签名材料和内部策略实现。
- CI 检查 OSS 包不包含 Pro import 或 capability handler 实现。

## 20. 验收标准

- OSS Engine 不 import Pro。
- Pro 不 import Workflow Pro。
- 所有状态变化仍通过公开 TransitionPlan。
- 没有授权时 Extension 不注册，缺 Capability 在 Start 前失败。
- Pro Control Handler 可用 Memory Store 完整测试。
- 平台资源都通过 Ports 注入。
- Pro 版本不兼容时 Harness 构建阶段失败。

## 21. 实现顺序

1. 稳定 OSS ExecutionExtension/Handler/Recovery SPI。
2. 建立私有包和 peer compatibility CI。
3. 迁移一个控制节点 Vertical Slice，建议 Parallel/Join 成对迁移。
4. 接入 Entitlement activation。
5. 迁移 Loop/Approval。
6. 定义 WorkspaceProvider，迁移高级 Git 能力。
7. 增加 Durable Recovery/Checkpoint。
8. 首次公开发布前完成源码隔离审计。

# Workflow 与 Execution 数据流

日期：2026-08-03

状态：描述当前 schemaVersion `1` 和 OSS Execution 基线。Pro 控制流的目标语义见 [`execution-engine-pro.md`](execution-engine-pro.md)。

## 1. 核心模型

运行时把控制流与业务数据分开：

- Edge/Outlet/Activation Token 决定“哪个节点可以执行”。
- Input/Output Data Packet 保存“这次执行消费和产生了什么”。
- State Snapshot 保存跨节点共享状态的确定版本。
- Node Attempt 是一次真实执行；Node Run Summary 是给 API/UI 的聚合投影。

```mermaid
flowchart LR
    PAYLOAD["start payload"] --> INPUT["Input Packet"]
    INPUT --> ATTEMPT["Node Attempt"]
    ATTEMPT --> OUTPUT["Output Packet"]
    OUTPUT --> OUTLET["selected outlet"]
    OUTLET --> EDGE["matching edge"]
    EDGE --> TOKEN["Activation Token"]
    TOKEN --> BINDING["target bindings"]
    STATE["State Snapshot"] --> BINDING
    OUTPUT --> BINDING
    BINDING --> NEXT["next Input Packet"]
```

## 2. Workflow Document

可移植文件使用 `WorkflowDocument`，当前只接受前向演进起点 `schemaVersion: 1`：

```ts
interface WorkflowDocument {
  schemaVersion: 1;
  definition: {
    id: string;
    revision: number;
    name: string;
    description?: string;
    nodes: WorkflowNodeSpec[];
    edges: WorkflowEdgeSpec[];
    state?: WorkflowStateSpec;
    settings: WorkflowSettings;
  };
  layout?: WorkflowLayout;
  metadata?: WorkflowMetadata;
}
```

`layout` 不进入 `CompiledWorkflow`，因此移动画布节点不会改变执行语义。当前未来版本会被明确拒绝；完整 Document upgrade registry 尚在路线图。

## 3. Node Contract

```ts
interface WorkflowNodeSpec {
  id: string;
  kind: `${string}:${string}`;
  kindVersion: number;
  name: string;
  config: Record<string, unknown>;
  io: {
    inputSchema: JsonSchema;
    bindings: FieldBinding[];
    outputSchema: JsonSchema;
    stateWrites?: StateWriteBinding[];
  };
  timeout?: { durationMs: number };
  retry?: RetryPolicy;
}
```

内置 Kind：

```text
any-harness:agent
any-harness:shell
any-harness:if
any-harness:parallel
any-harness:join
any-harness:loop
any-harness:approval
```

Schema 是公开契约，不等于 OSS 中包含全部执行实现。当前 Agent、Shell、If 可执行；Parallel/Join、Loop、Approval 需要未安装的商业 Capability，因此在创建 Run 前失败。

## 4. 编辑、校验与发布

```mermaid
sequenceDiagram
    participant Host
    participant SDK
    participant WorkflowApplication
    participant Repository

    Host->>SDK: workflows.apply(expectedRevision, operations)
    SDK->>WorkflowApplication: applyOperations
    WorkflowApplication->>Repository: save(next, expectedRevision)
    Host->>SDK: workflows.validate / publish
    WorkflowApplication->>WorkflowApplication: normalize → compile → validate
    WorkflowApplication->>Repository: save immutable WorkflowVersion
```

规则：

- 一批 Operations 只增加一个 Workflow revision。
- revision 不匹配返回 `WORKFLOW_REVISION_CONFLICT`。
- Compiler 移除 layout，收集 `requiredCapabilities` 并计算稳定 `contentHash`。
- 相同 `contentHash` 复用已有版本。
- 运行当前 draft 时也会生成/复用不可变版本，不直接执行可变对象。

## 5. Run 入口

Run 必须显式选择 Agent 或 Shell 节点：

```ts
executions.start({
  workflowId,
  startNodeId,
  payload,
});
```

首次 Input 的构造顺序：

1. 克隆调用方 `payload`。
2. 对 payload 中缺失的字段应用 literal bindings。
3. Agent 缺少 `cwd` 时使用 Harness 的 `workspaceRoot`。
4. 按目标节点 `inputSchema` 校验。
5. 保存不可变 Input Packet 和首次 ready Attempt。

从中间 Agent/Shell 启动时不会执行其上游节点。

## 6. Binding

Binding 属于目标节点，Edge 不映射业务字段：

```ts
type BindingValue =
  | { kind: "literal"; value: JsonValue }
  | { kind: "path"; source: string }
  | { kind: "expression"; language: "javascript"; source: string }
  | { kind: "template"; source: string }
  | { kind: "default" };

interface FieldBinding {
  target: string; // RFC 6901 JSON Pointer
  value: BindingValue;
  optional?: boolean;
}
```

数据来源包括：

- `source.output`：直接上游 Attempt 的业务 Output。
- `steps["node-id"].output`：当前可见范围内某节点的最近 Output。
- `state.run` / `state.scope`：确定版本的共享状态。
- `runtime.*`：run/node/attempt/workspace 元数据。
- `branch` / `loop`：高级控制 Scope 上下文。

完整语法见 [`../guides/expressions.md`](../guides/expressions.md)。

## 7. Execution Aggregate

一个 `ExecutionSnapshot` 原子包含：

- `ExecutionRun`；
- `NodeRunSummary[]`；
- `NodeAttempt[]`；
- `ActivationToken[]`；
- Input/Output `DataPacket[]`；
- `StateSnapshot[]` 和 `StateUpdate[]`；
- `ExecutionScope[]`、`JoinArrival[]`；
- 顺序化 `ExecutionEvent[]`；
- 对应的不可变 `CompiledWorkflow`。

当前 SQLite Adapter 将整个 Aggregate 编码为 JSON 并用 revision compare-and-swap 提交。Memory Store 实现相同 Port。

## 8. 调度与单写者

Execution Coordinator 的基本循环：

```text
create run
  → mark running
  → claim ready attempts / available tokens
  → call NodeExecutor
  → persist events
  → apply NodeOutcome atomically
  → route selected outlets
  → reconcile run
```

同一个 Run 的所有 mutation 通过 Coordinator 内的 keyed queue 串行执行。Store revision 仍用于检测跨 Coordinator 或异常写入；发生 `EXECUTION_REVISION_CONFLICT` 时按错误码重新读取和重试。

这条规则也覆盖 Agent 高频 protocol/message/tool 事件，事件写入不能与 finish/reconcile 互相覆盖。

## 9. NodeExecutor 边界

Executor 输入已经完成 Binding 和 Schema 校验：

```ts
interface NodeExecutionContext {
  runId: string;
  attemptId: string;
  node: WorkflowNodeSpec;
  input: JsonValue;
  snapshot: ExecutionSnapshot;
  emit(type: string, payload: JsonValue): Promise<void>;
}
```

Executor 只返回 typed `NodeOutcome`：succeeded、failed、waiting 或 canceled。它不得：

- 直接写 ExecutionStore；
- 修改 Run 或 Attempt；
- 创建下游 Token；
- 绕过 Output Schema；
- 根据 UI 状态决定执行语义。

## 10. Agent Output

Agent 有三种结果模式：

- `textOnly`：Output 是最终 assistant 文本。
- `structuredOptional`：存在合法 Runtime MCP result 时使用其 `result`；否则允许无结构化业务 Output。
- `structuredRequired`：必须存在合法 `submit_result`，否则节点失败。

`submit_result.result` 是业务 Output。`status`、`summary`、process status 和 evidence 是执行元数据，不重新包进下游 Output。详细协议见 [`runtime-mcp.md`](runtime-mcp.md)。

## 11. Output、State 与路由原子性

一个成功/失败完成 Transition 在同一 Aggregate commit 中：

1. 保存 Output Packet。
2. 消费 Input Token（若存在）。
3. 应用匹配 `applyOn` 的 State Writes 并生成新 Snapshot。
4. 更新 Attempt 和 NodeRunSummary。
5. 为匹配 `edge.from + selectedOutlet` 的边创建 Token。
6. 追加完成/失败事件。

因此下游不能观察到“Output 已保存但 Token 尚未创建”的半完成状态。

## 12. 失败与重试

- Agent/Shell 使用固定 `success` / `failure` outlet。
- `failure` 有连线时创建下游 Token，当前 Attempt 仍保持 failed，Run 可以继续。
- 未处理失败会终止 Run，并取消其他 active executor。
- `retry.maxAttempts` 控制最多 Attempt 数。
- 当前自动 retry 是立即重试；backoff/jitter/wake 持久化仍在路线图。
- 用户可以从已有节点 retry/resume；Approval resolve 在 Pro 未安装时显式失败。

## 13. 取消与恢复

- Cancel 先把 Run/Attempt 标为 canceling，再调用 Executor cancel，最后原子落为 canceled。
- Harness 关闭会取消 active Run，并关闭 Agent、Shell、Runtime MCP 和数据库资源。
- 当前启动恢复策略是取消上次进程遗留的 active Run，避免把未知外部副作用误判为可继续。
- Durable resume、lease、checkpoint 和 effect outbox 尚未实现。

## 14. 当前代码位置

| 语义 | 代码 |
|---|---|
| Workflow 类型 | `packages/oss/workflow/src/model/workflow.ts` |
| Node 类型与 Definition | `packages/oss/node-schema/src/model.ts`、`builtins/node-definitions.ts` |
| Workflow 编译 | `packages/oss/workflow/src/compiler/workflow-document.ts` |
| Workflow 校验 | `packages/oss/workflow/src/validation/workflow-validator.ts` |
| Binding/Template | `packages/oss/execution-engine/src/evaluation/evaluator.ts` |
| Execution Aggregate/Coordinator | `packages/oss/execution-engine/src/model.ts`、`coordinator/` |
| Agent/Shell Executor | `packages/oss/platform-node/src/executors/` |
| SQLite Store | `packages/oss/platform-node/src/persistence/sqlite/` |
| SDK Application | `packages/oss/sdk/src/application/` |

## 15. 必须保持的不变量

- 编译版本不可变，Run 不读取正在编辑的 draft。
- Token 不携带业务 payload。
- 每个 Packet 保存生成时的 Schema hash。
- Node Attempt 与 Node Run Summary 不能混用。
- Agent 文本、Trace、process status 和业务 Output 分离。
- 同一 Run 的 mutation 串行且 revision 单调递增。
- 高级 Capability 缺失时在执行前失败。

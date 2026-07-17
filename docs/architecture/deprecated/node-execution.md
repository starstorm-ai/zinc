# Node Execution 架构

> **Deprecated for target design:** 本文描述当前 DSL `0.2` Executor 代码组织。依赖倒置原则继续保留，但 `0.3` 的 Node Definition、通用 Input/Output Schema 和 typed outcome 以 `../workflow-dataflow.md` 为准。

日期：2026-07-15

控制流扩展：Agent/Shell/Verify 使用本文的 `NodeExecutor`；`if / parallel / join / loop` 不启动外部进程，已使用独立 `ControlNodeHandler` 返回 route/fork/wait/release/iterate outcome。完整契约见 `control-flow-orchestration.md`。

Agent 结果说明：Agent Report CLI 和 Harness 读取已删除；当前使用 `turn/completed + typed executor outcome + Runtime MCP structured result`，详见 `../runtime-mcp-result.md`。

## 目标

节点执行采用插件式注册和依赖倒置。Run Service 只负责 workflow 调度、状态迁移和事件持久化，不持有 Agent Runtime、Shell Runner 或未来节点服务的具体依赖。

## 代码组织

```txt
src/main/nodes/
  core/
    node-executor.ts
    node-executor-registry.ts
    template-renderer.ts
  agent/
    agent-node-executor.ts
  shell/
    shell-node-executor.ts
  control/
    control-node-handler.ts
    expression.ts
```

`src/main/main.ts` 是 composition root：它创建具体服务、executor 和 registry，再把 registry 注入 Run Service。

## 核心契约

```ts
interface NodeExecutor {
  readonly nodeTypes: readonly WorkflowNodeType[];
  execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome>;
  cancelExecution?(executionId: string, reason?: string): Promise<void>;
  cancelRun?(runId: string, reason?: string): Promise<void>;
}

interface NodeExecutorPort {
  has(nodeType: WorkflowNodeType): boolean;
  execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome>;
  cancelExecution(executionId: string, reason?: string): Promise<void>;
  cancelRun(runId: string, reason?: string): Promise<void>;
}

type NodeExecutionOutcome<TOutput = unknown> =
  | { status: "succeeded"; output: TOutput }
  | { status: "failed"; error: ExecutionError; retryable: boolean; partialOutput?: TOutput }
  | { status: "canceled"; reason?: string; partialOutput?: TOutput }
  | { status: "waiting"; reason: WaitingReason; details?: unknown };
```

约束：

- executor 不直接修改 run/node 状态。
- executor 通过 `context.emit()` 产生结构化事件。
- Scheduler 将 typed outcome 映射为 Execution Machine 事件，executor 不直接触发迁移。
- 可预期的进程失败、timeout、取消和结果契约失败必须结构化返回；Registry boundary 只把不可预期异常规范化为 `ExecutionError`。
- run 取消由 Registry 向所有唯一 executor 广播一次。

## Agent Node

`AgentNodeExecutor` 负责：

1. 通过 `AgentServicePort.listProfiles()` 解析 profile，并校验 execution mode。
2. 渲染 `inputs.*`、`nodes.*`、`system.*` 模板变量。
3. 按 Agent result contract 请求 Agent Runtime 创建 execution-scoped Runtime MCP binding。
4. 调用 `AgentServicePort.runTurn()`，等待 provider terminal event；Codex 对应 `turn/completed`。
5. 串行转发 `agent.*`、Runtime MCP 与 `agent.protocol.*` 事件，保证写入顺序。
6. 组合 `processStatus`、finalized structured result 和 result policy，返回 typed outcome。

Agent Runtime Service 继续独立负责 connector 选择、Codex App Server 协议、session/message/tool/MCP 持久化和 server request。

Runtime MCP 的 `submit_result` 只能保存 candidate result。AgentNodeExecutor 在 `runTurn()` resolve 后才返回，Scheduler 再以单事务保存 execution output、消费输入 token并创建下游 token。

## Shell Node

`ShellNodeExecutor` 支持：

- `argv`：命令与参数分离，通过 `spawn(..., { shell: false })` 执行。
- `script`：根据 bash/zsh/sh/pwsh/powershell/cmd/wsl/custom 生成显式 shell invocation。
- workflow 输入和上游节点输出模板。
- workspace 内 cwd 约束、env allowlist 扩展、stdin、超时和输出上限。
- success exit codes、ANSI 清理和可选 JSON 解析。
- destructive/script 审批，未审批时返回 `waiting`，不启动进程。

每次执行拥有独立 `sessionId`，Run Event 顺序为：

```txt
command.prepared
shell.session.started
node.stdout / node.stderr
shell.session.exited
node.completed
```

Renderer 根据 `node.stdout` 和 `node.stderr` 实时展示节点内命令窗口。

## 扩展新节点

新增执行型节点时：

1. 实现 `NodeExecutor`。
2. 仅依赖该节点需要的抽象 Port。
3. 在 `main.ts` 的 `NodeExecutorRegistry` 注册。
4. 增加 executor 单测和一条 Run Service 集成测试。

无需修改 Run Service 构造函数、取消逻辑或调度器分发代码。

## 控制节点扩展边界

控制节点与执行节点分开注册：

```ts
interface ControlNodeHandler {
  readonly nodeTypes: readonly WorkflowNodeType[];
  evaluate(context: ControlNodeContext): Promise<ControlOutcome>;
}
```

- Handler 是纯计算，不访问 Store，不执行 Agent/Shell/Git。
- Orchestration Engine 在事务内应用 outcome、更新 execution、消费/创建 token。
- If 返回单 outlet route。
- Parallel 返回 branch fork plan。
- Join 返回 barrier wait/release。
- Loop 返回 iterate/exit。
- 不把控制节点重新塞进 `NodeExecutorRegistry`，避免 executor 获得修改编排状态的权限。

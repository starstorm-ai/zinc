# Node Execution 架构

日期：2026-07-15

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
```

`src/main/main.ts` 是 composition root：它创建具体服务、executor 和 registry，再把 registry 注入 Run Service。

## 核心契约

```ts
interface NodeExecutor {
  readonly nodeTypes: readonly WorkflowNodeType[];
  execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome>;
  cancelRun?(runId: string, reason?: string): Promise<void>;
}

interface NodeExecutorPort {
  has(nodeType: WorkflowNodeType): boolean;
  execute(context: NodeExecutionContext): Promise<NodeExecutionOutcome>;
  cancelRun(runId: string, reason?: string): Promise<void>;
}

type NodeExecutionOutcome =
  | { status: "completed"; output: unknown }
  | { status: "waiting"; reason: string; details?: unknown };
```

约束：

- executor 不直接修改 run/node 状态。
- executor 通过 `context.emit()` 产生结构化事件。
- Run Service 将 `completed` 映射为节点成功，将 `waiting` 映射为等待。
- 执行错误使用异常返回，由 Run Service 统一执行 retry/fail 策略。
- run 取消由 Registry 向所有唯一 executor 广播一次。

## Agent Node

`AgentNodeExecutor` 负责：

1. 通过 `AgentServicePort.listProfiles()` 解析 profile，并校验 execution mode。
2. 渲染 `inputs.*`、`nodes.*`、`system.*` 模板变量。
3. 按 Harness 配置准备 report session 和环境变量。
4. 调用 `AgentServicePort.runTurn()`。
5. 串行转发 `agent.*` 与 `agent.protocol.*` 事件，保证写入顺序。
6. 读取 Harness events，组合 `processStatus` 和 `agentReportedOutcome`。

Agent Runtime Service 继续独立负责 connector 选择、Codex App Server 协议、session/message/tool/MCP 持久化和 server request。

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

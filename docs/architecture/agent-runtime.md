# Agent Runtime

> 状态：当前实现说明。Agent Runtime 是 `@any-harness/platform-node` 的 Node.js 基础设施能力，不是独立发布包。Workflow 数据流见 [dataflow.md](./dataflow.md)，结构化结果协议见 [runtime-mcp.md](./runtime-mcp.md)。

## 1. 定位

Agent Runtime 把不同 Agent Provider 的会话协议收敛为稳定的本地运行时接口。它负责 Provider 会话、事件、审批请求与 Runtime MCP，但不负责 Workflow 调度。

```mermaid
flowchart TD
  EC["Execution Coordinator"] -->|NodeExecutorPort| ANE["AgentNodeExecutor"]
  ANE -->|runTurn| AR["Agent Runtime"]
  AR --> RMCP["Runtime MCP"]
  AR --> STORE["AgentStateStore"]
  AR --> CC["Codex App Server Connector"]
  AR --> FC["Fake Connector"]
  CC --> CT["stdio JSONL Transport"]
```

边界规则：

- `execution-engine` 只认识 `NodeExecutorPort` 和 `NodeOutcome`，不认识 Agent profile、thread、turn 或 JSON-RPC。
- `AgentNodeExecutor` 负责节点配置校验、Input 转换、result policy 和 `NodeOutcome` 映射。
- Agent Runtime 负责 connector 选择、超时、取消、活动 session、事件持久化和 server request 路由。
- Connector 负责 Provider 协议及其 canonical event 映射。
- Transport 只负责子进程、JSONL framing、stdin/stdout/stderr 和退出。

## 2. Connector Contract

稳定扩展点是 `AgentServerConnector`：

```ts
interface AgentServerConnector {
  readonly kind: string;
  readonly label: string;
  healthCheck(profile: AgentProfile): Promise<AgentServerHealth>;
  capabilities(profile: AgentProfile): Promise<AgentRuntimeCapabilities>;
  startSession(input: AgentSessionInput, signal: AbortSignal): Promise<AgentServerSession>;
}

interface AgentServerSession {
  sessionId: string;
  events: AsyncIterable<AgentRuntimeEvent>;
  result: Promise<AgentRuntimeResult>;
  sendInput(content: string): Promise<void>;
  cancel(reason?: string): Promise<void>;
  resolveRequest(requestId: string, response: unknown): Promise<void>;
  close(): Promise<void>;
}
```

`AgentSessionInput` 携带调度器分配的 `executionId` 和可选 `RuntimeMcpBinding`。Connector 只把 binding 转换为 Provider 支持的 MCP 配置，不解释业务结果，也不推进执行状态机。

当前实现：

- `codex-app-server`：生产 Connector，启动本机 `codex app-server --listen stdio://`。
- `fake`：确定性测试 Connector；它不是生产环境的降级路径。

新增 Provider 时应增加 Connector，不应在 `execution-engine` 或 `AgentNodeExecutor` 中增加 Provider 分支。

## 3. Codex App Server 流程

### 3.1 协议顺序

每个 Runtime session 启动独立 App Server 子进程，stdio 使用一行一个 JSON-RPC message 的 JSONL。连接顺序为：

1. `initialize` request。
2. `initialized` notification。
3. `thread/start` request，设置 model、cwd、approval policy、sandbox 和 execution-scoped config。
4. `turn/start` request，发送业务输入。
5. 消费 `item/*`、`turn/*`、`error` 和 server-initiated request。
6. 以 `turn/completed` 的状态结束会话。

stderr 只作为 diagnostic，不能参与协议解析或业务结果判断。Codex CLI 升级时必须重新生成 wire schema、审查协议差异并运行 Connector 与真实 E2E 测试；文档不固定某个本机安装版本。

### 3.2 配置隔离

- model 来自 Agent Profile，不依赖用户全局默认值。
- Agent 的 `systemPrompt`、`skills`、业务 `mcp` 都只作用于当前 execution thread。
- Runtime MCP 使用保留名称 `any-harness-runtime`，节点业务 MCP 不得覆盖。
- Connector 会关闭当前 thread 未声明且可能触发外部认证的继承插件；不会修改用户的全局 Codex 配置。
- MCP 凭据应引用环境变量或外部凭据系统，不应把长期密钥写进 Workflow 文档。

### 3.3 取消、Steering 与审批

- `sendInput` 使用 `turn/steer`，并带当前 turn identity。
- 取消使用 `turn/interrupt`；随后关闭本地 transport。
- timeout 由 Runtime 的 `AbortController` 触发，最终状态为 `timed_out`。
- 命令执行、文件修改、权限、用户输入和 MCP elicitation 等 server request 会落入 Agent 状态并交由上层解析。
- 仅当前 execution 的 `any-harness-runtime` elicitation 可按受控规则自动接受；其他请求仍进入人工审批路径。

## 4. Runtime MCP 集成

Agent Runtime 为每个 Agent execution 创建独立 binding：

```text
binding scope = sessionId + executionId + attempt
```

关键约束：

- Agent 不在工具参数中提供可信的 run/node/execution identity；这些 identity 来自 binding。
- `submit_result` 只提交候选结果，不能直接完成节点。
- `turn/completed` 后 Runtime 才关闭 binding、选取最后一个 accepted revision，并产生 `AgentRuntimeResult`。
- required structured result 缺失时，Connector 在同一 thread 最多追加一次 recovery turn；仍缺失则由 Executor 返回 `AGENT_RESULT_MISSING`。
- 不支持 Runtime MCP binding 的 Connector 在 required 模式下启动前失败。
- final assistant text 不能替代 required `submit_result`。

完整工具契约、幂等和状态映射见 [runtime-mcp.md](./runtime-mcp.md)。

## 5. Canonical Events

`AgentRuntimeEvent` 是 Connector 与 Runtime 的稳定边界：

| 类型 | 含义 |
| --- | --- |
| `protocol` | 原始双向协议消息，用于审计和排障 |
| `message` | user、agent、system 或 tool 消息 |
| `tool_call` | 命令、文件、协作等非 MCP 工具调用 |
| `mcp_call` | MCP server/tool 调用 |
| `server_request` | 等待 client 响应的 Provider 请求 |
| `diagnostic` | stderr 或可恢复诊断 |
| `error` | session/turn 错误 |

Runtime 在创建 session 时先记录渲染后的 Agent Input，再记录 Provider 事件，因此 UI 可以按 sequence 完整回放，无需从 Workflow 文档反推当次 prompt。

Provider 原始 payload 可以保留，但上层只依赖 canonical event；这允许替换 Provider，而不改变 Execution 和 UI 的核心模型。

## 6. 当前持久化模型

Agent Runtime 面向 `AgentStateStore` 编程。状态包含：

- profiles、sessions、messages；
- tool calls、MCP calls、protocol events；
- server requests；
- Runtime MCP bindings、result submissions、metrics、issues、artifacts。

当前 SQLite Adapter 使用 `platform_agent_state` 单行 JSON 文档持久化整个 `AgentState`，并通过 Store 的串行 `mutate()` 保证同进程读改写不丢更新。这是当前可运行基线，不应在文档中描述为已拆分的规范化表。

后续若容量、查询或并发需求增长，可以在不改变 Runtime 用例的前提下，把 Adapter 演进为规范化表或其他存储；该工作记录在 [engineering-backlog.md](../engineering-backlog.md)。

敏感环境变量和 binding secret 不进入持久化状态；子进程环境由 allowlist 与 Profile env 共同构成。

## 7. Result 到节点状态的映射

Runtime 返回 `AgentRuntimeResult`，`AgentNodeExecutor` 再生成统一 `NodeOutcome`：

| Agent reported status | NodeOutcome |
| --- | --- |
| `pass` | `succeeded` |
| `blocked` | `waiting` |
| `failure` | `failed` |
| `partial` | `failed` |

structured result 是否 required/optional/disabled，以及最终 Output Packet 如何生成，由 Agent 节点的输出策略决定。Execution Coordinator 只消费 `NodeOutcome`，不解析 Agent 文本或 Runtime MCP payload。

## 8. 测试边界

必须覆盖：

- Fake Connector 的 session、event 和 structured result 路径。
- Codex handshake、thread config、item 聚合、turn complete 和错误映射。
- server request 的持久化、response schema 校验和回包。
- binding scope、result schema、幂等 revision、finalization 和 recovery turn。
- cancel、timeout、transport exit。
- `AgentNodeExecutor -> Agent Runtime -> Runtime MCP -> NodeOutcome` 集成路径。
- 真实 Codex App Server opt-in E2E；默认测试不得依赖本机认证或网络。

Mock 应位于 transport/connector 边界，模拟真实 wire message，不虚构 HTTP/SSE API。

## 9. 代码位置

```text
packages/oss/platform-node/src/
  agent/
    agent-runtime-service.ts       # public facade
    types.ts
    core/
      connector.ts
      events.ts
      runtime-repository.ts
      runtime-service.ts
    runtime-mcp/
      runtime-mcp-service.ts
      result-repository.ts
      schemas.ts
    connectors/
      codex/
      fake/
    testing/
  executors/agent/
    agent-node-executor.ts
  persistence/sqlite/
    agent-state-store.ts
```

依赖方向固定为：facade/composition → Runtime core → ports；Codex/Fake 与 SQLite 是外层 Adapter，Provider 之间不能互相依赖。

## 10. 扩展规则

接入新 Agent Provider 时：

1. 实现 `AgentServerConnector`，不要修改 Execution Coordinator。
2. 保存原始协议事件，并映射 canonical events。
3. 在 Connector 内校验 Provider request/response schema。
4. 为 transport、协议映射和失败路径提供确定性测试。
5. 若声明 structured-result capability，必须实现 Runtime MCP binding，不能退回解析 final text。
6. Profile seed、类型、文档和测试应在同一变更中更新。

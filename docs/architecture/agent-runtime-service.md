# Agent Runtime Service

Runtime MCP 说明：`turn/completed + typed executor outcome + Runtime MCP structured result` 的目标契约见 `runtime-mcp-result.md`。当前 Codex App Server connector 已实现 `turn/completed`，Runtime MCP binding 和 structured result 尚未落地。

## 1. 状态与依据

当前实现提供两个 connector：

- `codex-app-server`：生产 connector，启动本机 `codex app-server --listen stdio://`。
- `fake`：确定性的测试 connector，不作为生产 fallback。

Codex 对接以官方 [Codex App Server 文档](https://learn.chatgpt.com/docs/app-server) 为协议依据。当前开发机验证版本为 `codex-cli 0.134.0`，并通过以下官方命令核对该版本的 wire schema：

```bash
codex app-server generate-ts --out /tmp/any-harness-codex-schema
codex app-server generate-json-schema --out /tmp/any-harness-codex-json-schema
```

生成结果与 Codex 版本绑定。升级 Codex CLI 时，必须重新生成 schema、对比协议差异并运行 runtime 测试。

## 2. 设计边界

```text
Run Service
    |
    | NodeExecutorPort
    v
AgentNodeExecutor
    |
    | runTurn(AgentTurnInput)
    v
Agent Runtime Service
    |
    +-- RuntimeMcpBindingPort (target)
    +-- AgentResultRepositoryPort (target)
    |
    | AgentServerConnector
    +-- CodexAppServerConnector
    |       +-- CodexAppServerClient
    |       +-- StdioCodexAppServerTransport
    |
    +-- FakeAgentServerConnector
```

职责划分：

- Run Service 负责 workflow/node 生命周期，只依赖 NodeExecutorPort，不理解 agent profile、Codex thread、turn 或 JSON-RPC。
- AgentNodeExecutor 负责节点配置、result policy、typed outcome 和 runtime event 到 RunEvent 的映射。
- Agent Runtime Service 负责 connector 选择、超时、取消、活动 session、Runtime MCP binding、结构化事件/结果持久化和服务端请求路由。
- Connector 负责 provider 协议、会话生命周期和 provider 事件到 canonical runtime event 的映射。
- Transport 只负责进程、JSONL framing、stdin/stdout/stderr 和退出处理。

旧 `AgentAdapterService`、`MockAgentRuntime`、`AgentRuntimePort`、直接 CLI process fallback 和 stdout 文本桥接已经删除。

## 3. Connector Contract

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

目标 `AgentSessionInput` 携带 orchestration 分配的 `executionId` 和可选 `RuntimeMcpBinding`。Connector 只把 binding 转换成 provider 支持的 MCP 配置，不解释 result payload，也不推进状态机。

新增其他 CLI server 时实现新的 connector，并注册到 `AgentRuntimeService`。不得让 Run Service 拼接 provider 命令或解析 provider 原始消息。

## 4. Codex App Server Protocol

### 4.1 Transport

生产实现每个 runtime session 启动一个 App Server 子进程：

```bash
codex app-server --listen stdio://
```

stdio 使用一行一个 JSON-RPC message 的 JSONL。wire message 省略 `"jsonrpc":"2.0"`：

- request：`{ method, id, params }`
- response：`{ id, result }` 或 `{ id, error }`
- notification：`{ method, params }`

stderr 只作为 transport diagnostic，绝不参与 JSONL 解析。

### 4.2 Handshake And Turn

连接严格按以下顺序执行：

1. `initialize` request，发送 `clientInfo`。
2. `initialized` notification。
3. `thread/start` request，设置 `model`、`cwd`、`approvalPolicy`、`sandbox` 和 `serviceName`。
4. `turn/start` request，发送 text input 与完整 `sandboxPolicy`。
5. 持续消费 `item/*`、`turn/*`、`error` 和 server-initiated requests。
6. 以 `turn/completed` 的 `turn.status` 作为最终状态。

当前不启用 `experimentalApi`。稳定路径之外的方法必须显式设计和测试后才能开启。

### 4.3 Cancellation And Steering

- `sendInput` 使用 `turn/steer`，并发送当前 `expectedTurnId`。
- 取消使用 `turn/interrupt`；无论 RPC 是否成功，随后都会关闭本地 transport。
- timeout 由 Runtime Service 的 `AbortController` 触发，并最终记录为 `timed_out`。

### 4.4 Server Requests

App Server 可以反向请求 client：

- `item/commandExecution/requestApproval`
- `item/fileChange/requestApproval`
- `item/permissions/requestApproval`
- `item/tool/requestUserInput`
- `mcpServer/elicitation/request`

Connector 为请求生成本地 `requestId`，Runtime Service 写入 `agent_server_requests`，并通过结构化事件交给上层。调用 `agents:resolveRequest` 后，response 按 method 对应的 Zod schema 校验，再用原始 JSON-RPC `id` 回包。

### 4.5 Runtime MCP Binding

目标实现为每个 Agent execution 创建独立的 `any-harness-runtime` MCP binding，并通过 Codex connector 注入当前 turn。系统 MCP 与用户配置的业务 MCP 分离：

- binding 由 `sessionId + executionId + attempt` 限定。
- Agent 不在工具参数中传入可信的 run/node/execution identity。
- `submit_result` 只保存 candidate structured result。
- `turn/completed` 后 Runtime Service 关闭 binding，读取最后一个 accepted revision，并随 `AgentRuntimeResult` 返回。
- Connector 不支持动态 Runtime MCP binding 时，required result 节点在启动前 fail fast。

`codex-cli 0.134.0` 的生成 schema提供 `thread/start.config`、`thread/start.developerInstructions` 和 `turn/start.outputSchema`。Codex connector 应通过 thread-scoped `config` 注入 Runtime MCP，不写全局 config；`outputSchema` 只可作为 final message 约束，不能替代 Runtime MCP submission 或 typed outcome。

详细 tool schema、幂等、安全和恢复语义见 `runtime-mcp-result.md`。

## 5. Canonical Runtime Events

`AgentRuntimeEvent` 是 connector 与 Runtime Service 之间的稳定边界：

- `protocol`：原始双向协议消息，包含 direction、kind、method 和 payload。
- `message`：user/agent/system/tool message。
- `tool_call`：命令、文件修改、dynamic/collab tool、web search、image view 等。
- `mcp_call`：MCP server/tool 调用。
- `server_request`：需要 client 回答的 provider request。
- `diagnostic`：transport stderr 或可恢复问题。
- `error`：session/turn 错误。

Codex 映射规则：

- `item/started` 创建或更新 item 状态。
- `item/completed` 是 message/tool/MCP 的 authoritative final state。
- `agentMessage` 映射为 message，并保留 `phase`。
- `commandExecution`、`fileChange` 和其他非 MCP 工具映射为 tool call。
- `mcpToolCall` 单独映射为 MCP call。
- 所有 wire message 同时保留在 protocol event 表，便于回放与协议排障。

## 6. Local Persistence

SQLite 表：

- `agent_sessions`：run/node/profile/runtimeKind、provider session、thread、turn 和生命周期。
- `agent_messages`：规范化消息；同一 `sessionId + itemId` 更新为最终内容。
- `agent_tool_calls`：非 MCP item 的输入、输出、错误和状态。
- `agent_mcp_calls`：MCP server/tool、arguments、result、error 和状态。
- `agent_protocol_events`：双向原始协议事件，按 session sequence 排序。
- `agent_server_requests`：反向请求及 pending/resolved/rejected/canceled 状态。
- `agent_runtime_bindings`：目标表，保存 session/execution binding 生命周期，不保存明文 secret。
- `agent_result_submissions`：目标表，保存结构化结果 revision、payload hash 和 finalized/orphaned 状态。
- `agent_result_metrics`、`agent_result_issues`、`agent_result_artifacts`：目标表，保存 Runtime MCP 结构化证据引用。

所有 session/message/tool/MCP/result 目标记录都必须关联 `executionId`，确保 Loop iteration 和 Parallel branch 不串写。原始 payload 使用 JSON 字段保存，索引字段保持列式存储。敏感环境变量和 binding secret 不会写入这些记录；Runtime Service 只向子进程传递 allowlist 环境变量和 profile env。

## 7. Tests

测试覆盖：

- fake connector 的 canonical message/tool/MCP 持久化。
- Codex `initialize -> initialized -> thread/start -> turn/start` 顺序和参数。
- `item/started` 到 `item/completed` 的同 item 聚合。
- agent message、command execution、MCP tool call 和 `turn/completed`。
- server-initiated approval request 的落库、schema 校验和 JSON-RPC 回包。
- Runtime MCP binding scope、structured result schema、幂等 revision 和 terminal finalization。
- `submit_result` 不能提前完成 execution，必须等待 `turn/completed`。
- 全项目 TypeScript typecheck 与 Vitest。

Mock 位于 transport 层，模拟真实 App Server wire message；测试不依赖 HTTP、SSE 或虚构 `/sessions` API。

## 8. Source Layout

```text
src/main/agents/
  agent-runtime-service.ts
  schemas.ts
  agent-runtime-service.test.ts
  core/
    async-event-queue.ts
    connector.ts
    events.ts
    runtime-repository.ts
    runtime-service.ts
    runtime-mcp-binding.ts       # target
    result-repository.ts         # target
  runtime-mcp/                   # target
    server.ts
    schemas.ts
    tools/
  connectors/
    codex/
      client.ts
      connector.ts
      event-mapper.ts
      schema.ts
      transport.ts
    fake/
      connector.ts
  testing/
    mock-codex-transport.ts
```

根目录的 `agent-runtime-service.ts` 和 `schemas.ts` 是稳定 public facade。`core` 不依赖具体 provider；具体 connector 可以依赖 core，但 provider 之间不能互相依赖。

## 9. Extension Rules

接入下一种 CLI server 时：

1. 新增 connector，不修改 Run Service 的 provider 分支。
2. 保留 provider 原始协议到 `protocol` event。
3. 将 message、tool、MCP、server request 映射为 canonical events。
4. provider response schema 在 connector 内校验。
5. 使用 transport/mock 做确定性协议测试。
6. 文档、profile seed、schema 与测试在同一变更中更新。
7. 支持 structured result 的 connector 必须实现 Runtime MCP binding capability，不得回退到解析 final message。

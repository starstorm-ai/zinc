# Agent Runtime Service 技术设计

日期：2026-07-15

> 历史命名：`Agent Adapter Service`。新设计建议改名为 `Agent Runtime Service`，因为它不再主要负责“拼 CLI 命令并启动进程”，而是通过统一端口连接不同 agent server，管理 agent 会话、事件流、取消和结果归一化。

## 1. 一句话定位

Agent Runtime Service 是 Run Service 与具体 agent runtime 之间的依赖倒置层。

Run Service 只依赖一个通用接口，不关心底层是 Codex App Server、OpenCode server、mock server，还是未来其他 agent server。

## 2. 背景变化

旧设计里，Agent Adapter Service 直接检测本地 agent CLI、构建命令、启动进程、读取 stdout/stderr 或 PTY。

新设计改为：

- Codex 通过 Codex App Server 交互。
- OpenCode 通过 OpenCode-compatible agent server 交互。
- 暂不支持其他 agent，未来通过 connector 扩展。
- agent CLI 安装、探测、升级交给 Setup Service。
- agent 完成任务后的结构化结果通过独立 Agent Report CLI 上报。
- Agent Runtime Service 与 Agent Report CLI 互相独立，不直接 import 或调用对方。

## 3. 职责边界

Agent Runtime Service 负责：

- 根据 `AgentProfile` 选择对应 `AgentServerConnector`。
- 建立 agent session。
- 发送 prompt、workspace、权限和上下文。
- 订阅 agent server 事件流。
- 将不同 server 的事件归一化为统一事件。
- 取消、超时、中断 agent session。
- 返回进程/会话级事实：completed、failed、canceled、timed_out。
- 提供 fake/mock connector，方便 Run Service 测试。

明确不做：

- 不安装 agent CLI 或 agent server。
- 不发现系统缺失依赖；只消费 Setup Service 或 profile 提供的 runtime 信息。
- 不推进 run/node 状态机。
- 不判断 workflow 调度。
- 不判断任务业务质量。
- 不读取 Agent Report CLI 的 report 文件。
- 不把 agent 自报结果直接写入 run/node。
- 不操作 Git worktree。

Run Service 是 Agent Runtime Service 的编排调用方。Setup Service 是本地 agent 安装和探测的所有者。

## 4. 依赖倒置

核心原则：

- Run Service 依赖 `AgentRuntimePort`。
- `AgentRuntimePort` 不暴露 Codex/OpenCode 特有概念。
- Codex、OpenCode 的差异被封装在 connector 内。
- 测试时可以用 `FakeAgentRuntime` 替代真实 server。
- Agent Report CLI 是单独工具，只通过文件/event sink 与 Run Service/Harness Runtime 通信。

```ts
interface AgentRuntimePort {
  listProfiles(): Promise<AgentProfile[]>;
  getCapabilities(profileId: string): Promise<AgentRuntimeCapabilities>;
  startSession(input: AgentSessionInput): Promise<AgentSessionHandle>;
  sendInput(sessionId: string, input: AgentUserInput): Promise<void>;
  cancelSession(sessionId: string, reason?: string): Promise<void>;
}
```

## 5. Agent Server Connector

每一种 agent server 对应一个 connector：

```ts
interface AgentServerConnector {
  kind: AgentRuntimeKind;
  label: string;

  healthCheck(profile: AgentProfile): Promise<AgentServerHealth>;
  capabilities(profile: AgentProfile): Promise<AgentRuntimeCapabilities>;
  startSession(input: AgentSessionInput): Promise<AgentServerSession>;
  sendInput(sessionId: string, input: AgentUserInput): Promise<void>;
  cancelSession(sessionId: string, reason?: string): Promise<void>;
}

type AgentRuntimeKind = "codex-app-server" | "opencode-server" | "fake";
```

Connector 只适配 server API，不把 server 的私有协议泄露给 Run Service。

## 6. 输入输出模型

```ts
interface AgentSessionInput {
  runId: string;
  nodeId: string;
  profile: AgentProfile;
  prompt: string;
  workspaceRoot: string;
  timeoutSec: number;
  env: Record<string, string>;
  permissions: AgentPermissionPolicy;
  reportInstructions: string;
  metadata?: Record<string, unknown>;
}

interface AgentSessionHandle {
  sessionId: string;
  runId: string;
  nodeId: string;
  events: AsyncIterable<AgentRuntimeEvent>;
  result: Promise<AgentRuntimeResult>;
}

type AgentRuntimeEvent =
  | { type: "message"; role: "agent" | "tool" | "system"; content: string; ts: string }
  | { type: "stdout"; chunk: string; ts: string }
  | { type: "stderr"; chunk: string; ts: string }
  | { type: "tool_call"; name: string; input?: unknown; ts: string }
  | { type: "permission_request"; request: AgentPermissionRequest; ts: string }
  | { type: "artifact_hint"; path?: string; label?: string; ts: string }
  | { type: "error"; error: string; ts: string };

interface AgentRuntimeResult {
  processStatus: "completed" | "failed" | "canceled" | "timed_out";
  exitCode?: number | null;
  serverStatus?: string;
  outputText?: string;
  errorText?: string;
  metadata?: Record<string, unknown>;
}
```

`processStatus: "completed"` 只表示 agent server session 正常完成，不表示任务质量已经通过验证。

## 7. Agent Profile

Profile 不再只描述 CLI 命令。它描述一个可连接的 agent runtime。

```ts
interface AgentProfile {
  id: string;
  type: "codex" | "opencode" | "fake";
  runtimeKind: "codex-app-server" | "opencode-server" | "fake";
  name: string;
  serverUrl?: string;
  commandPath?: string;
  defaultModel?: string;
  defaultEnv: Record<string, string>;
  supportedModes: Array<"oneshot" | "interactive">;
  permissionPreset: AgentPermissionPolicy;
  maxConcurrentSessions?: number;
}
```

说明：

- `serverUrl` 指向本地 agent server。
- `commandPath` 只作为 Setup Service 启动/探测 server 的配置，不由 Run Service 使用。
- `type` 是产品层概念，`runtimeKind` 是连接方式。
- Codex MVP 使用 `codex-app-server`。
- OpenCode MVP 使用 `opencode-server`。

## 8. 当前支持范围

MVP 支持：

- Codex：通过 Codex App Server。
- OpenCode：通过类似 Codex App Server 的 server 能力接入。
- Fake：用于单元测试和集成测试。

暂不支持：

- Claude Code。
- Generic shell agent。
- 直接 PTY/TUI 驱动。

如果未来需要支持直接 CLI，可以新增 `cli-process-server` connector，而不是让 Run Service 回到拼命令模型。

## 9. Agent Report CLI 的关系

Agent Runtime Service 不依赖 Agent Report CLI。

运行时由 Run Service/Harness Runtime 准备：

- report dir。
- session token。
- event sink。
- CLI 路径。
- prompt instructions。
- 环境变量。

Agent Runtime Service 只把这些信息作为 `env` 和 `reportInstructions` 传给 agent server。agent 是否调用 CLI、调用结果是什么，由 Run Service/Harness Runtime 消费。

这样做的好处：

- agent server 可以独立 mock。
- Agent Report CLI 可以独立测试。
- Run Service 可以在 agent session 结束后统一读取 report events。
- 不会让 agent 连接层变成结果裁决层。

## 10. Codex Connector

Codex Connector 负责和 Codex App Server 通信：

```ts
class CodexAppServerConnector implements AgentServerConnector {
  kind = "codex-app-server" as const;

  async healthCheck(profile: AgentProfile) {
    // GET /health or equivalent
  }

  async startSession(input: AgentSessionInput) {
    // create session, submit prompt, subscribe events
  }
}
```

设计要求：

- 使用 Codex App Server 的结构化 session/event API。
- 不解析 TUI 文本作为主路径。
- permission request 通过统一 `permission_request` event 返回给 Run Service。
- Codex server 的私有 event payload 放入 `metadata`，不污染公共接口。

## 11. OpenCode Connector

OpenCode Connector 目标是提供和 Codex Connector 类似的能力：

- session create。
- prompt submit。
- event streaming。
- cancellation。
- health check。
- capability discovery。

如果 OpenCode 当前缺少完全一致的 server 能力，MVP 可以做一个本地 thin server 包装 OpenCode CLI，但包装层仍然实现 `AgentServerConnector`，Run Service 不感知差异。

## 12. 错误与结果归一化

归一化规则：

| 底层事实 | `processStatus` |
|---|---|
| Run Service 主动取消 | `canceled` |
| session 超过 timeout | `timed_out` |
| server/session 正常结束 | `completed` |
| server error、agent error、非零进程退出 | `failed` |

禁止行为：

- 禁止根据 agent 输出中的“done”“success”文本把 failed 升级为 completed。
- 禁止把 Agent Report CLI 的 `success` 自报直接当作节点成功。
- 禁止 connector 自行 retry workflow node。

## 13. 安全策略

- server URL 默认只允许 localhost。
- profile 中的 secret 不写入日志或 run events。
- env 使用 allowlist 合并。
- 权限审批由 Run Service/UI 决定，connector 只转发 permission request。
- timeout 和 cancel 必须收敛到底层 server session。
- event stream 需要 backpressure 或输出大小上限。
- connector 不允许访问非当前 workspace 的文件，除非 server 协议明确允许且权限已批准。

## 14. 目录结构建议

```txt
src/main/agents/
  agent-runtime-service.ts
  agent-profile-repository.ts
  connectors/
    agent-server-connector.ts
    codex-app-server-connector.ts
    opencode-server-connector.ts
    fake-agent-server-connector.ts
  events/
    normalize-agent-event.ts
    redact-agent-event.ts
  permissions/
    agent-permission-policy.ts
```

旧文件迁移：

- `agent-adapter-service.ts` -> `agent-runtime-service.ts`
- `mock-agent-runtime.ts` -> `connectors/fake-agent-server-connector.ts`

## 15. 测试策略

单元测试：

- connector event normalization。
- permission request normalization。
- timeout/cancel result mapping。
- env redaction。
- profile capability routing。

集成测试：

- Fake connector：agent completed。
- Fake connector：agent failed。
- Fake connector：permission request -> approval -> continue。
- Fake connector：cancel 收敛。
- Run Service 使用 fake `AgentRuntimePort` 完成 agent node。

不需要在 Run Service 测试里启动真实 Codex/OpenCode server。真实 server 只在 connector integration test 覆盖。

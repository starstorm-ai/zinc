# Agent Report CLI 技术设计

日期：2026-07-15

> 历史命名：`Harness CLI`。新设计建议把它定位为独立的 `Agent Report CLI`，命令名可以继续叫 `harness`，但概念上它不是 Agent Runtime Service 的子模块。

## 1. 一句话定位

Agent Report CLI 是提供给 agent 在节点任务结束前调用的本地工具。它让 Codex、OpenCode 等 agent 用统一协议上报 summary、outcome、产物、指标、风险和详细报告。

它不是 agent server，不启动 agent，不决定节点状态。它只是结构化结果上报工具。

## 2. 为什么需要独立 CLI

仅靠 agent server 的 session result，只能得到会话是否完成、是否取消、是否超时、输出文本等事实，不能稳定表达任务产物和 agent 对结果的结构化判断。

独立 CLI 解决的是：

- 不同 agent 输出格式不一致。
- 不依赖 Codex/OpenCode server 私有事件格式。
- agent 可以显式声明最终结果和产物。
- CLI 可以单独测试、单独打包、单独演进。
- Agent Runtime Service 可以保持纯粹，只负责 agent session。

最终判断仍由 Run Service 综合：

```txt
agent session processStatus
+ Agent Report CLI 自报 agentReportedOutcome
+ Verify/Shell/Review 节点 verificationStatus
= 节点质量裁决 qualityStatus
```

## 3. 职责边界

Agent Report CLI 负责：

- 读取当前 run/node 上下文。
- 校验 session token。
- 写入本地 report events。
- 可选发送到 localhost event sink。
- 登记 done outcome。
- 登记 summary、artifact、metric、issue、report。

明确不做：

- 不启动 agent。
- 不连接 Codex/OpenCode server。
- 不推进状态机。
- 不判断测试是否通过，除非作为 metric/report 上报。
- 不创建 Git worktree。
- 不自动合并代码。
- 不覆盖 agent server 的 processStatus。
- 不直接依赖 Agent Runtime Service。

## 4. 与 Agent Runtime Service 的关系

二者互相独立：

- Agent Runtime Service 不 import、不执行、不解析 Agent Report CLI。
- Agent Report CLI 不调用 Agent Runtime Service。
- Run Service/Harness Runtime 负责为每个 agent node 准备 report dir、token、event sink 和 instructions。
- Agent Runtime Service 只把这些 env/instructions 透传给 agent server。
- Run Service 在节点执行期间监听 event sink，或在节点结束后读取 report dir。

这个边界能让测试更简单：

- Agent Runtime Service 用 fake server 测 session 行为。
- Agent Report CLI 用 fake env/report dir 测上报。
- Run Service 用 fake runtime + fake report events 测编排。

## 5. 命令设计

命令名可以继续使用 `harness`：

### 5.1 context

```bash
harness context
```

输出：

```json
{
  "runId": "run_123",
  "nodeId": "impl_codex",
  "workspace": "/repo",
  "reportDir": "/repo/.harness/runs/run_123/reports/impl_codex"
}
```

### 5.2 done

声明 agent 对当前节点任务的最终自报结果。每个 agent node 期望至少调用一次，Run Service 读取最后一次作为最终自报。

```bash
harness done --outcome success --summary "Implemented retry logic and updated tests"
```

允许值：

```ts
type AgentReportedOutcome = "success" | "partial" | "blocked" | "failed";
```

语义：

- `success`：agent 认为任务完成。
- `partial`：agent 完成一部分，但仍有缺口。
- `blocked`：agent 无法继续，需要用户、权限、依赖或信息。
- `failed`：agent 判断自己没有完成任务。

### 5.3 report

写入详细报告。

```bash
harness report --file result.md
harness report --json result.json
harness report --summary "Changed auth retry policy"
```

### 5.4 artifact

登记产物。

```bash
harness artifact --type patch --path changes.patch
harness artifact --type markdown --path review.md
harness artifact --type json --path analysis.json
```

### 5.5 metric

写入量化指标。

```bash
harness metric --name tests_passed --value true
harness metric --name files_changed --value 4
harness metric --name confidence --value 0.72
```

### 5.6 issue

写入风险、阻塞点或警告。

```bash
harness issue --severity warning --message "E2E tests were not run"
harness issue --severity error --message "Could not access private package registry"
```

允许 severity：

```ts
type HarnessIssueSeverity = "info" | "warning" | "error";
```

### 5.7 ask-approval

请求人工确认。

```bash
harness ask-approval --message "Apply destructive migration?" --option approve --option reject
```

MVP 可以先只写 event，由 Run Service 决定是否把节点切到 waiting。

## 6. 运行上下文

Run Service/Harness Runtime 为每个 agent node 准备：

```txt
HARNESS_RUN_ID=run_123
HARNESS_NODE_ID=impl_codex
HARNESS_SESSION_TOKEN=secret_ephemeral_token
HARNESS_REPORT_DIR=/repo/.harness/runs/run_123/reports/impl_codex
HARNESS_EVENT_SINK=http://127.0.0.1:port/harness/events
HARNESS_WORKSPACE=/repo
HARNESS_CLI=/absolute/path/to/harness
```

Prompt instructions：

```txt
When finished, call:
  harness done --outcome success|partial|blocked|failed --summary "..."

If you create useful files, call:
  harness artifact --type markdown|json|patch|text|other --path "..."

If there are risks or blockers, call:
  harness issue --severity info|warning|error --message "..."
```

Agent Runtime Service 只负责把这些 env/instructions 传给 agent server，不拥有 token，也不消费上报结果。

## 7. 上报传输方式

MVP 推荐双写：

1. 本地文件：可靠、可恢复。
2. 本地 event sink：实时 UI。

```txt
{HARNESS_REPORT_DIR}/events.ndjson
{HARNESS_REPORT_DIR}/final-report.json
```

NDJSON 示例：

```json
{"type":"metric","name":"tests_passed","value":true,"ts":"2026-07-15T00:00:00.000Z"}
{"type":"issue","severity":"warning","message":"E2E tests skipped","ts":"2026-07-15T00:00:01.000Z"}
{"type":"artifact","artifactType":"patch","path":"changes.patch","ts":"2026-07-15T00:00:02.000Z"}
{"type":"done","outcome":"success","summary":"Implemented feature","ts":"2026-07-15T00:00:03.000Z"}
```

Event sink 失败时 CLI 仍写文件，并返回 0，避免因为 UI 通道临时失败打断 agent。

## 8. 数据模型

```ts
type AgentReportEvent =
  | AgentDoneEvent
  | AgentReportDetailEvent
  | AgentMetricEvent
  | AgentIssueEvent
  | AgentArtifactEvent
  | AgentApprovalRequestEvent;

interface AgentReportBaseEvent {
  id: string;
  runId: string;
  nodeId: string;
  ts: string;
  source: "agent";
}

interface AgentDoneEvent extends AgentReportBaseEvent {
  type: "done";
  outcome: "success" | "partial" | "blocked" | "failed";
  summary: string;
}

interface AgentReportDetailEvent extends AgentReportBaseEvent {
  type: "report";
  summary?: string;
  filePath?: string;
  jsonPath?: string;
}

interface AgentMetricEvent extends AgentReportBaseEvent {
  type: "metric";
  name: string;
  value: string | number | boolean;
}

interface AgentIssueEvent extends AgentReportBaseEvent {
  type: "issue";
  severity: "info" | "warning" | "error";
  message: string;
}

interface AgentArtifactEvent extends AgentReportBaseEvent {
  type: "artifact";
  artifactType: "patch" | "markdown" | "json" | "text" | "other";
  path: string;
}
```

## 9. Run Service 如何消费

Run Service 负责消费 Agent Report CLI 上报：

1. Agent Node 开始前调用 Harness Runtime 创建 token 和 report dir。
2. Run Service 生成 prompt instructions。
3. Run Service 调用 Agent Runtime Service，并传入 env/instructions。
4. Agent 在任务中或任务末尾调用 `harness ...`。
5. CLI 写入 report events，并尽量发送 event sink。
6. Run Service 写入 `agent.reported`、`agent.metric.created`、`agent.issue.created`、`artifact.created`。
7. Run Service 在节点结束时读取最新 `done`，写入 `run_nodes.agentReportedOutcome` 和 summary/output。

如果 agent 没调用 CLI：

- `agentReportedOutcome = "unknown"`。
- 节点不因此自动失败。
- 如果未来 workflow 配置 `requireAgentReport = "strict"`，Run Service 可以将节点标记 failed。

## 10. 最终状态组合

Agent Report CLI 不直接决定节点状态。建议组合规则：

| Agent session | Agent 自报 | 验证结果 | 质量裁决 |
|---|---|---|---|
| completed | success | passed | passed |
| completed | success | failed | failed |
| completed | partial | skipped | needs_review |
| completed | blocked | unknown | needs_review 或 failed |
| completed | unknown | passed | passed_with_warning |
| failed | 任意 | 任意 | failed |
| timed_out | 任意 | 任意 | failed |
| canceled | 任意 | 任意 | canceled |

## 11. 安全设计

- `HARNESS_SESSION_TOKEN` 只对单个 run/node 有效。
- token 过期时间应短于节点 timeout。
- CLI 只能写当前 node 的 report dir。
- artifact path 必须位于当前 workspace 或 report dir 内。
- CLI 不接受任意 shell command。
- event sink 只监听 localhost。
- report 文件默认脱敏，secret 不允许作为 metric/report value 写入。
- CLI 输出不应包含 token。

## 12. 实现方式

MVP 推荐用 Node.js/TypeScript 实现，随桌面 app 打包。

目录：

```txt
src/cli/harness/
  index.ts
  commands/
    context.ts
    done.ts
    report.ts
    metric.ts
    issue.ts
    artifact.ts
    ask-approval.ts
  runtime/
    env.ts
    token-validator.ts
    event-writer.ts
    event-sink-client.ts
    path-guard.ts
```

命令库：

- `commander` 或 `clipanion`：CLI 参数解析。
- `zod`：事件 schema 校验。
- Node `fs`：写 events.ndjson。
- `undici` 或 fetch：发送 localhost event sink。

## 13. 测试策略

单元测试：

- env 解析。
- token 校验。
- command 参数校验。
- artifact path guard。
- NDJSON event writer。
- event sink 失败时仍成功写文件。

集成测试：

- fake env 下执行 `harness done`。
- fake env 下登记 artifact/report/metric/issue。
- 非法 node token 被拒绝。
- artifact 越权路径被拒绝。
- Run Service 能从 report dir 恢复 events。

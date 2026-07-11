# Harness CLI 技术实现与代码设计

日期：2026-07-12

## 1. 一句话定位

Harness CLI 是注入给 agent 使用的本地工具协议。它让 Codex、Claude Code、OpenCode 等不同 agent 在执行节点时，用统一命令上报“我做了什么、我认为结果如何、有哪些指标/问题/产物”。

它不是状态机，也不是验证器。它只提供结构化自报通道。

## 2. 为什么需要 Harness CLI

仅靠 stdout/stderr/exit code，只能判断 agent CLI 进程是否正常结束，不能可靠判断任务是否完成。

Harness CLI 解决的是：

- 不同 agent 输出格式不一致。
- TUI/ANSI 文本难解析。
- agent 对任务完成情况的自我理解需要结构化表达。
- orchestrator 需要收集 summary、metrics、issues、artifacts，而不是猜文本。

但 Harness CLI 自报不等于最终成功。最终判断必须由 Run Service 综合：

```txt
进程事实 processStatus
+ agent 自报 agentReportedOutcome
+ 外部验证 verificationStatus
= 节点质量裁决 qualityStatus
```

## 3. 职责边界

Harness CLI 负责：

- 接收 agent 的结构化上报。
- 校验 run/node/session token。
- 写入本地 report 文件或发送到 Run Service event sink。
- 输出当前上下文。
- 登记 artifact、metric、issue、done outcome。

明确不做：

- 不启动 agent。
- 不推进状态机。
- 不判断测试是否通过，除非作为 metric 上报。
- 不创建 Git worktree。
- 不自动合并代码。
- 不覆盖进程 exit code。

## 4. 命令设计

### 4.1 context

查看当前 harness 上下文。

```bash
harness context
```

输出：

```json
{
  "runId": "run_123",
  "nodeId": "impl_codex",
  "workspace": "C:/repo/.harness/runs/run_123/branches/codex",
  "reportDir": "C:/repo/.harness/runs/run_123/reports/impl_codex"
}
```

### 4.2 done

声明 agent 对当前任务的最终自报结果。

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

### 4.3 report

写入详细报告。

```bash
harness report --file result.md
harness report --json result.json
harness report --summary "Changed auth retry policy"
```

### 4.4 metric

写入量化指标。

```bash
harness metric --name tests_passed --value true
harness metric --name files_changed --value 4
harness metric --name confidence --value 0.72
```

### 4.5 issue

写入风险、阻塞点或警告。

```bash
harness issue --severity warning --message "E2E tests were not run"
harness issue --severity error --message "Could not access private package registry"
```

允许 severity：

```ts
type HarnessIssueSeverity = "info" | "warning" | "error";
```

### 4.6 artifact

登记产物。

```bash
harness artifact --type patch --path changes.patch
harness artifact --type markdown --path review.md
harness artifact --type json --path analysis.json
```

### 4.7 ask-approval

请求人工确认。

```bash
harness ask-approval --message "Apply destructive migration?" --option approve --option reject
```

MVP 可以先不实现，或只把请求写入 event store，由 Run Service 把节点切到 waiting。

## 5. 运行上下文注入

Agent Adapter Service 启动 agent 前注入：

```txt
HARNESS_RUN_ID=run_123
HARNESS_NODE_ID=impl_codex
HARNESS_SESSION_TOKEN=secret_ephemeral_token
HARNESS_REPORT_DIR=C:/repo/.harness/runs/run_123/reports/impl_codex
HARNESS_EVENT_SINK=http://127.0.0.1:port/harness/events
```

Prompt 中也要明确协议：

```txt
When finished, call:
  harness done --outcome success|partial|blocked|failed --summary "..."

If you create useful files, call:
  harness artifact --type markdown|json|patch --path "..."
```

## 6. 上报传输方式

MVP 推荐双写：

1. 本地文件：可靠、可恢复。
2. 本地 event sink：实时 UI。

```txt
{HARNESS_REPORT_DIR}/events.ndjson
{HARNESS_REPORT_DIR}/final-report.json
```

NDJSON 示例：

```json
{"type":"metric","name":"tests_passed","value":true,"ts":"2026-07-12T00:00:00.000Z"}
{"type":"issue","severity":"warning","message":"E2E tests skipped","ts":"2026-07-12T00:00:01.000Z"}
{"type":"done","outcome":"success","summary":"Implemented feature","ts":"2026-07-12T00:00:02.000Z"}
```

Event sink 失败时 CLI 仍写文件，并返回 0，避免因为 UI 通道临时失败打断 agent。

## 7. 数据模型

```ts
type HarnessEvent =
  | HarnessDoneEvent
  | HarnessReportEvent
  | HarnessMetricEvent
  | HarnessIssueEvent
  | HarnessArtifactEvent
  | HarnessApprovalRequestEvent;

interface HarnessBaseEvent {
  id: string;
  runId: string;
  nodeId: string;
  ts: string;
  source: "agent";
}

interface HarnessDoneEvent extends HarnessBaseEvent {
  type: "done";
  outcome: "success" | "partial" | "blocked" | "failed";
  summary: string;
}

interface HarnessMetricEvent extends HarnessBaseEvent {
  type: "metric";
  name: string;
  value: string | number | boolean;
}

interface HarnessIssueEvent extends HarnessBaseEvent {
  type: "issue";
  severity: "info" | "warning" | "error";
  message: string;
}

interface HarnessArtifactEvent extends HarnessBaseEvent {
  type: "artifact";
  artifactType: "patch" | "markdown" | "json" | "text" | "other";
  path: string;
}
```

## 8. Run Service 如何消费

Run Service 负责消费 Harness CLI 上报：

1. Agent Node 开始前创建 token 和 report dir。
2. Agent Adapter 注入 env/prompt。
3. Harness CLI 写入 events。
4. Run Service 监听 event sink 或在节点结束时读取 report dir。
5. Run Service 写入 `agent.reported`、`agent.metric.created`、`agent.issue.created`、`artifact.created`。
6. Run Service 更新 `run_nodes.agentReportedOutcome`。

如果 agent 没调用 Harness CLI：

- `agentReportedOutcome = "unknown"`。
- 节点不因此自动失败。
- 如果 workflow 配置 `requireHarnessReport = "strict"`，Run Service 可将节点标记 failed。

## 9. 最终状态组合

Harness CLI 不直接决定节点状态。建议组合规则：

| 进程事实 | Agent 自报 | 验证结果 | 质量裁决 |
|---|---|---|---|
| completed | success | passed | passed |
| completed | success | failed | failed |
| completed | partial | skipped | needs_review |
| completed | blocked | unknown | needs_review 或 failed |
| completed | unknown | passed | passed_with_warning |
| failed | 任意 | 任意 | failed |
| timed_out | 任意 | 任意 | failed |
| canceled | 任意 | 任意 | canceled |

## 10. 安全设计

- `HARNESS_SESSION_TOKEN` 只对单个 run/node 有效。
- token 过期时间应短于节点 timeout。
- CLI 只能写当前 node 的 report dir。
- artifact path 必须位于当前 workspace 或 report dir 内。
- CLI 不接受任意 shell command。
- event sink 只监听 localhost。
- report 文件默认脱敏，secret 不允许作为 metric/report value 写入。

## 11. 实现方式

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

## 12. 测试策略

单元测试：

- env 解析。
- token 校验。
- command 参数校验。
- artifact path guard。
- NDJSON event writer。

集成测试：

- fake env 下执行 `harness done`。
- event sink 不可用时仍写文件。
- 非法 node token 被拒绝。
- artifact 越权路径被拒绝。
- Run Service 能从 report dir 恢复 events。

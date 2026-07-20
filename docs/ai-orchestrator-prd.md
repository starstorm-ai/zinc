# AI Orchestrator 编排 App 产品与技术方案

> 架构版本说明：本文的产品目标继续有效，但节点字段和编排运行时细节是早期方案。Workflow DSL `0.3` 的运行时目标见 [Workflow 编排与运行时完整设计](architecture/workflow-dataflow.md)，对应 UI 与 Inspector 目标见 [Workflow UI 与 Inspector 设计](architecture/workflow-ui-design.md)。

日期：2026-07-12

## 0. 一句话定位

做一个面向开发者的本地 AI Agent 编排桌面应用：用户可以在 PC 上接入 Codex CLI、Claude Code、OpenCode 等不同 coding agent CLI，通过可视化流程画布把它们编排成可复用、可观测、可中断恢复的工作流，支持 `if`、`while`、`parallel`、`loop/retry`、人工审批、Git 检查点、终端流式输出和结果聚合。

这不是 n8n/Dify 的泛自动化替代品，而是“本地开发工作流的多 Agent 控制台”。核心差异是：直接调度本机 CLI、工作区、Git、Shell、IDE 相关上下文，并把多 agent 执行变成可审计流程。

## 1. 市场与竞品情况

### 1.1 市场结论

当前已经存在大量“可视化工作流 + AI Agent”产品，但大多数服务于 SaaS/API 自动化、聊天机器人、RAG 或企业业务流程。真正专注“PC 本地多个 coding agent CLI 编排”的产品仍少，尤其缺少以下组合能力：

- 本地接入多个 agent CLI：Codex、Claude Code、OpenCode、Gemini CLI、Qwen CLI 等。
- 可视化编排 coding agent：把 agent 当作节点，支持分支、循环、并行、审查、合并。
- 过程级观测：终端输出、工具调用、文件变更、Git diff、成本、token、失败原因。
- 人机协作控制：每一步可暂停、审批、重跑、切换 agent、接管终端。
- 面向开发任务的内置模式：plan-implement-review-test-fix-commit、multi-agent review、并行方案探索、自动回归修复。

因此机会点不是“再做一个低代码自动化平台”，而是做一个 AI coding agents 的本地编排层。

### 1.2 竞品/参照产品

| 产品 | 类型 | UI 编排能力 | 优势 | 不足/空白 |
|---|---|---:|---|---|
| n8n | 低代码自动化平台 | 强 | 节点画布成熟，支持条件、循环、等待、子流程、错误处理；AI Agent 节点可连接工具/API | 偏 SaaS/API 自动化，不是本地 coding agent CLI 调度；本机仓库、PTY、Git diff、多 CLI 会话治理不是核心 |
| Make | 可视化自动化平台 | 强 | 官方强调 visual-first AI agents，可在 Make canvas 内构建、运行、调试 agent，覆盖 3000+ apps | 云端/业务系统自动化导向；对本地 CLI、代码仓库、终端交互支持弱 |
| Zapier | 无代码自动化 + AI | 中 | Zap、Canvas、Copilot、海量集成生态 | 更适合业务用户和应用连接；复杂 agent 控制流、代码执行环境、本机 CLI 编排不是主场 |
| Dify | LLM 应用/工作流平台 | 强 | Workflow/Chatflow 节点齐全，支持 If-Else、Iteration、Loop、Agent、Tool、Human Input 等 | 主要面向 LLM app/RAG/API；不以本机多 coding CLI 编排为目标 |
| Flowise Agentflow V2 | 低代码 LLM/多 Agent 编排 | 强 | 原生多 agent 工作流、Flow State、Condition、Loop、Human Input、MCP Tools、SSE streaming | 更偏 LLM 应用服务端；对 PC 本地 CLI、多终端、文件变更审查、Git checkpoint 需自建 |
| LangGraph + LangSmith Studio | Agent 框架 + 调试 IDE | 中/强调试 | 状态图、可持久化、调试、time travel、Graph mode 观测能力强 | Studio 更偏可视化调试，不是低代码画布式编排产品；需要开发者写图代码 |
| AutoGen Studio | 多 Agent 实验 UI | 中 | 适合快速搭建/测试多 agent 对话和任务 | 产品化工作流、桌面本地 CLI、代码仓库执行控制有限 |
| CrewAI / CrewAI Enterprise | 多 Agent 框架/平台 | 中 | Role/Task/Crew 抽象直观，适合多角色协作 | UI 和本地 coding CLI 调度不是核心；更偏 Python 框架/业务 agent |
| Claude Code / Codex CLI / OpenCode | Coding agent CLI | 非编排画布 | 真实开发能力强，能读写文件、跑命令、审查代码；Claude Code 与 Codex 已支持 CLI、IDE/桌面/云等多 surface | 单个 agent 体验强，但跨不同 agent 的可视化流程编排、统一 run log、统一权限策略仍缺 |
| GitHub Agent HQ / Coding Agent 平台方向 | 多 coding agent 入口 | 发展中 | 趋势上会聚合多个 agent 到开发平台 | 更偏 GitHub 生态和云端任务；本机 PC 侧自定义编排空间仍存在 |

### 1.3 直接可借鉴能力

从 n8n/Dify/Flowise 借鉴：

- 节点画布、变量引用、运行历史、节点级输出、失败重试、分支和循环。
- 可视化调试：当前运行到哪一步、每个节点输入/输出、耗时、错误。
- Agent 自报与外部验证分离：进程成功、agent 声称成功、测试通过是三个不同信号。
- Human-in-the-loop：审批、补充输入、选择分支。

从 LangGraph/LangSmith 借鉴：

- Agent state graph、checkpoint、thread/run 概念。
- Time travel / replay / resume。
- 节点遍历、状态快照、调试中间态。

从 coding agent CLI 借鉴：

- 本地仓库上下文、权限模型、终端流式输出、Git 检查点、差异审查、长任务。
- 使用 CLI 自身能力，而不是重写 agent。

### 1.4 产品机会

最有价值的切入点：

1. **多 CLI Agent Adapter 层**：把 Codex、Claude Code、OpenCode 等统一成 `AgentNode`。
2. **开发流程模板**：PR review、bug fix、并行方案探索、测试失败修复、文档生成、迁移重构。
3. **本地可控执行**：所有 agent 在本机工作区跑，用户能看到终端、diff、命令、权限请求。
4. **可视化可靠性控制**：失败分支、重试、超时、人工审批、预算限制、工作树隔离。
5. **结果合成和仲裁**：多个 agent 并行做方案，由 reviewer/critic 节点比较、投票、合并。

## 2. PRD

### 2.1 产品名称（暂定）

Agent Harness Desktop / Any Harness / AI Orchestrator

### 2.2 目标用户

- 高频使用 Codex、Claude Code、OpenCode 等 CLI 的开发者。
- 需要把 AI 开发任务沉淀为团队流程的技术负责人。
- 希望并行运行多个 agent、比较方案、自动审查和修复的研发团队。
- 关注安全、可控、可审计的本地 AI coding workflow 用户。

### 2.3 用户痛点

- 多个 agent CLI 能力不同，但没有统一编排、日志、权限、结果对比。
- 复杂任务需要固定流程：计划、实现、测试、审查、修复、提交，每次手工驱动成本高。
- 并行探索方案时，终端窗口混乱，结果难比较，文件变更容易互相覆盖。
- Agent 出错后缺少可靠的 retry、resume、fallback、人工插入机制。
- 团队难以复用“某类任务怎么让 AI 做”的最佳实践。

### 2.4 核心场景

1. **多 Agent 并行方案探索**
   - 输入一个 feature/bug。
   - 并行启动 Codex、Claude Code、OpenCode，各自在隔离 worktree 中实现。
   - Reviewer 节点比较 diff、测试结果、风险。
   - 用户选择一个方案合并。

2. **自动修复测试失败**
   - Run tests 节点失败。
   - If 节点判断失败类型。
   - Agent 节点修复。
   - While/Loop 节点最多重试 N 次。
   - Human Approval 节点在最终 patch 前确认。

3. **PR 审查工作流**
   - 获取 diff。
   - 并行运行安全审查、性能审查、测试覆盖审查。
   - 聚合成 review report。
   - 可选择让 agent 自动修复部分问题。

4. **重构迁移**
   - Planner 节点拆分任务。
   - Iteration 节点逐模块执行。
   - 每个模块后跑测试。
   - 失败进入修复循环。
   - 最后生成迁移报告和提交。

### 2.5 MVP 范围

MVP 应优先做“真实可用的本地编排”，而不是一开始追求平台化。

必须有：

- 桌面 App：Windows 优先，后续 macOS/Linux。
- Agent 管理：通过 Setup Service 配置和检查 Codex App Server、OpenCode server 等本地 agent runtime。
- Runtime MCP structured result：为每个 Agent execution 注入系统 MCP，让 agent 通过固定的 `status/summary/result` 协议提交结果；其中 `result` 由 Agent `io.outputSchema` 校验并作为业务 Output 传给下游，其余字段进入 Execution/Trace。
- 工作流画布：创建节点、连线、保存、运行、停止。
- 节点类型：
  - Start
  - Agent CLI
  - Shell Command
  - If/Else
  - Parallel
  - Loop/Retry
  - Human Approval
  - Merge/Join
  - Report/Markdown Output
  - Verify/Test
- 运行中心：
  - run 列表
  - 节点状态：pending/running/succeeded/failed/canceled/waiting
  - 终端输出流
  - 节点输入/输出
  - 文件 diff
  - 重跑节点/从失败处继续
- 本地存储：workflows、runs、node logs、artifacts、settings。
- 安全控制：
  - 每个 run 可选新建 Git worktree。
  - 命令超时、并发上限。
  - destructive command 审批。
  - secret/env 隔离。

暂不做：

- 多租户 SaaS。
- 云端队列。
- 复杂权限组织管理。
- 自研大模型 agent。
- 海量第三方 app connectors。

### 2.6 V1/V2 规划

V1：

- 工作流模板市场/本地模板库。
- Agent 结果比较器：diff、测试、lint、复杂度、风险摘要。
- 自动 Git checkpoint/branch/worktree 管理。
- 变量系统：`{{ inputs.task }}`、`{{ nodes.plan.output }}`。
- 条件表达式编辑器。
- Run replay 和 export。

V2：

- ACP/MCP/SDK 原生接入，而不只靠 PTY/CLI。
- 分布式 worker：多台机器跑 agent。
- 团队共享 workflow 和 run report。
- 基于历史 run 的成功率、成本、耗时分析。
- 可视化 prompt/version 管理。
- Agent policy：工具权限、文件访问范围、预算、模型偏好。

### 2.7 功能模块

#### 2.7.1 Workflow Builder

- 左侧节点库，中央画布，右侧配置面板。
- 节点配置 schema 化，不同节点渲染不同表单。
- 支持复制、粘贴、撤销、重做、自动布局、折叠子流程。
- 节点连线需要做合法性校验：例如 `If` 必须有 true/false 出口，`Parallel` 必须接 `Join` 或声明聚合策略。

#### 2.7.2 Agent CLI Adapter

统一抽象：

```ts
interface AgentAdapter {
  id: string;
  label: string;
  detect(): Promise<AgentInstallStatus>;
  buildCommand(input: AgentRunInput): AgentCommand;
  parseEvent?(chunk: string): AgentEvent[];
  stop(sessionId: string): Promise<void>;
}
```

首批 adapter：

- `codex`: 支持交互模式和 `codex exec` 非交互模式。
- `claude`: 支持 `claude -p` 或交互 PTY。
- `opencode`: 支持 TUI/CLI 模式，优先寻找非交互或 server/SDK 能力。
- `shell`: 通用命令节点。

#### 2.7.3 Execution Engine

执行引擎负责把画布图编译成可执行计划：

- 校验图结构。
- 解析变量。
- 调度节点。
- 管理并发。
- 写入事件日志。
- 处理失败、重试、取消、暂停、恢复。

建议事件模型：

```ts
type RunEvent =
  | { type: "run.started"; runId: string; ts: string }
  | { type: "node.started"; nodeId: string; attempt: number; ts: string }
  | { type: "node.output"; nodeId: string; stream: "stdout" | "stderr"; chunk: string; ts: string }
  | { type: "node.artifact"; nodeId: string; artifactId: string; ts: string }
  | { type: "node.completed"; nodeId: string; output: unknown; ts: string }
  | { type: "node.failed"; nodeId: string; error: string; ts: string }
  | { type: "approval.requested"; nodeId: string; prompt: string; ts: string }
  | { type: "approval.resolved"; nodeId: string; decision: "approved" | "rejected"; ts: string };
```

#### 2.7.4 Run Observer

- 实时展示每个节点状态。
- 支持点击节点查看：
  - 输入参数
  - stdout/stderr
  - agent message
  - 文件变更
  - 产物
  - 重试次数
  - token/cost（如果 agent 可提供）
- 支持暂停、取消、重跑、从此处继续。

#### 2.7.5 Git/Workspace Manager

建议默认策略：

- 每个 workflow run 在独立 Git worktree 中执行。
- 每个 Agent 并行分支使用独立 worktree，避免文件互相覆盖。
- 关键节点前后自动创建 checkpoint commit 或 patch snapshot。
- Join/Merge 阶段展示 diff 对比，再由用户选择应用到主工作区。

#### 2.7.6 Security & Permission

需要把“能跑命令的 agent”当成高风险执行体：

- 每个节点声明权限：
  - read files
  - write files
  - run shell
  - network
  - git write
  - destructive command
- 支持 allowlist/denylist。
- 支持审批节点和命令审批。
- Secret 使用系统 keychain 或加密本地存储。
- 日志默认脱敏。
- 可选 sandbox：Windows Job Object / WSL / Docker / devcontainer。

## 3. 代码设计与实现方案

### 3.1 推荐技术栈

桌面壳：

- **优先推荐 Electron + React + TypeScript**。
- 原因：Node 生态对 PTY、子进程、文件监听、Git、终端流式输出支持成熟；MVP 更快。
- 若强追求体积和系统原生体验，可后续迁移 Tauri，但 Tauri 调度多个交互 CLI/PTY 会多一层工程复杂度。

前端：

- React + TypeScript
- React Flow / `@xyflow/react`：节点画布、拖拽、连线、viewport、minimap、custom node。
- Zustand：UI 状态。
- TanStack Query：run/workflow 数据获取和缓存。
- Monaco Editor：prompt、表达式、JSON schema 编辑。
- xterm.js：终端输出展示。
- shadcn/ui 或 Radix UI：基础组件。

后端/主进程：

- Node.js + TypeScript
- `node-pty`：交互式 CLI 会话。
- `execa`：非交互命令执行。
- `chokidar`：文件变更监听。
- `simple-git` 或直接 git CLI：worktree/checkpoint/diff。
- SQLite + Drizzle ORM：本地数据。
- `zod`：节点配置、workflow DSL 校验。
- `pino`：结构化日志。

编排/状态：

- **XState**：适合节点和 run lifecycle 状态机，比如 pending/running/waiting/succeeded/failed/canceled。
- 自研轻量 graph scheduler：MVP 更可控，支持 DAG + 控制节点。
- 后续如果需要长时间、分布式、强持久化工作流，可引入 **Temporal**。
- 如果只是本地异步任务队列，可用 **BullMQ + Redis**，但 MVP 不建议强依赖 Redis；本地 SQLite event log + 内存调度足够。

### 3.2 为什么不直接用 Temporal / LangGraph / n8n 作为核心？

Temporal：

- 优点：durable execution、retry、activity、长任务恢复非常强。
- 问题：概念重，开发体验更偏后端工作流；桌面本地 MVP 会被基础设施拖慢。
- 建议：V2 或服务端版再引入。

LangGraph：

- 优点：Agent 状态图、checkpoint、human-in-loop 很适合 agent 流程。
- 问题：主要在 Python/JS 代码层定义图；如果产品核心是“用户画布编排 CLI”，还需要自己做大量 UI/DSL/本地进程调度。
- 建议：可作为某些高级 agent 节点的内部 runtime，而不是整个桌面产品的唯一执行内核。

n8n/Flowise：

- 优点：现成画布、节点系统、执行日志。
- 问题：为了本地多 coding CLI、Git worktree、PTY、权限审批、diff 合并，二次改造会深。
- 建议：学习其产品形态，不建议直接 fork 当底座。

### 3.3 系统架构

```mermaid
flowchart TD
  UI[React Desktop UI] --> IPC[Electron IPC API]
  IPC --> WorkflowSvc[Workflow Service]
  IPC --> RunSvc[Run Service]
  IPC --> SetupSvc[Setup Service]
  IPC --> AgentSvc[Agent Runtime Service]
  IPC --> GitSvc[Git Workspace Service]
  IPC --> RuntimeMCP[Runtime MCP Result Service]
  RunSvc --> Scheduler[Graph Scheduler]
  Scheduler --> StateMachine[XState Run/Node Machines]
  Scheduler --> AgentSvc
  AgentSvc --> RuntimeMCP
  SetupSvc --> AgentServers[Codex App Server / OpenCode Server]
  AgentSvc --> AgentServers
  Scheduler --> Shell[Shell Runner]
  AgentServers --> RuntimeMCP
  RuntimeMCP --> EventStore
  RunSvc --> EventStore[(SQLite Event Store)]
  WorkflowSvc --> DB[(SQLite)]
  GitSvc --> Repo[Local Git Worktrees]
  EventStore --> UI
```

### 3.4 数据模型

核心表：

- `workflows`
  - `id`
  - `name`
  - `version`
  - `graph_json`
  - `created_at`
  - `updated_at`

- `runs`
  - `id`
  - `workflow_id`
  - `status`
  - `input_json`
  - `workspace_path`
  - `started_at`
  - `ended_at`

- `run_nodes`
  - `id`
  - `run_id`
  - `node_id`
  - `status`
  - `attempt`
  - `input_json`
  - `output_json`
  - `error`
  - `started_at`
  - `ended_at`

- `run_events`
  - `id`
  - `run_id`
  - `node_id`
  - `type`
  - `payload_json`
  - `created_at`

- `artifacts`
  - `id`
  - `run_id`
  - `node_id`
  - `type`
  - `path`
  - `metadata_json`

- `agent_profiles`
  - `id`
  - `type`
  - `name`
  - `command`
  - `default_args_json`
  - `env_json`
  - `permissions_json`

### 3.5 Workflow DSL

建议内部 DSL 与 React Flow UI 解耦，UI 图只是编辑形态，执行前编译为 DSL。

```json
{
  "version": "0.1",
  "inputs": {
    "task": { "type": "string", "required": true },
    "folder": { "type": "string", "required": true }
  },
  "nodes": [
    {
      "id": "plan",
      "type": "agent",
      "agent": "codex",
      "prompt": "Create an implementation plan for: {{ inputs.task }}",
      "mode": "readOnly",
      "timeoutSec": 1800
    },
    {
      "id": "parallel_impl",
      "type": "parallel",
      "branches": ["impl_codex", "impl_claude", "impl_opencode"],
      "maxConcurrency": 3
    }
  ],
  "edges": [
    { "from": "start", "to": "plan" },
    { "from": "plan", "to": "parallel_impl" }
  ]
}
```

### 3.6 节点类型设计

#### Agent Node

用途：调用某个 coding agent CLI。

关键字段：

- `agentProfileId`
- `executionMode`: `interactive` / `oneshot`
- `prompt`: template、system prompt、attachments、变量引用
- `context`: repo summary、git diff、上游节点输出、artifacts、上下文大小限制
- `mcp`: MCP servers、allowedTools、deniedTools、approval policy
- `skills`: builtin/workspace/user skills，支持 prompt/filesystem/agentNative 注入
- `result`: `submission`、JSON Schema、maxBytes、revision policy；由 Runtime MCP 收集 structured result/metrics/artifacts
- `workspace`: shared / isolatedPerRun / isolatedPerBranch
- `permissions`
- `budget`: timeout、maxTurns、maxToolCalls、maxOutputBytes、best-effort cost
- `output`: stdout/stderr、ANSI 清理、expected artifacts

当前 `0.3` schema 见 [Workflow 编排与运行时完整设计](architecture/workflow-dataflow.md)；Runtime MCP 实现见 [Runtime MCP Structured Result](architecture/runtime-mcp-result.md)。

#### Shell Node

用途：跑测试、lint、build、git diff 等确定性命令。

关键字段：

- `shell`: `powershell` / `pwsh` / `cmd` / `git-bash` / `bash` / `wsl` / `custom`
- `command`: `argv` 或 `script`
- `cwd`: workspaceRoot / nodeWorkspace / repoRoot / custom
- `env`
- `timeoutSec`
- `input`: stdin 或上游节点输出
- `output`: stdout/stderr、ANSI 清理、JSON/JUnit/regex parser、maxOutputBytes
- `success`: successExitCodes、passWhen、failWhen、verificationStatus
- `permissions`: network、writeFiles、gitWrite、destructiveCommands、requiresApproval
- `artifacts`: junit、coverage、json、patch 等

Shell Node 默认推荐 `argv` 模式；多行 `script` 模式需要更严格审批。Windows 优先 `pwsh`，简单兼容可用 `cmd`，Unix 风格命令可选 Git Bash 或 WSL。

#### If Node

用途：确定性分支。

关键字段：

- `expression`: 如 `nodes.test.exitCode == 0`
- `trueTarget`
- `falseTarget`

表达式库建议：

- `expr-eval`
- `jsonata`
- 或自研受限表达式，避免任意 JS 执行。

#### While / Loop Node

用途：循环重试。

关键字段：

- `condition`
- `maxIterations`
- `loopTarget`
- `breakOn`

必须有最大次数，禁止无限循环。

#### Parallel Node

用途：并行分支。

关键字段：

- `branches`
- `maxConcurrency`
- `failPolicy`: `failFast` / `waitAll` / `continueOnError`
- `joinStrategy`: `all` / `firstSuccess` / `bestByReviewer`

#### Human Approval Node

用途：暂停等待用户输入。

关键字段：

- `message`
- `options`
- `requireDiffReview`
- `timeoutPolicy`

#### Merge/Reviewer Node

用途：聚合多个 agent 输出。

关键字段：

- `inputs`
- `strategy`: `manual` / `llmJudge` / `testsFirst` / `scorecard`
- `scorecard`: correctness/test/security/maintainability

### 3.7 调度算法

MVP 可实现基于 token 的图调度：

1. `Start` 节点完成后，把 token 传给下游。
2. 普通节点收到所有必需输入后执行。
3. `If` 节点只激活一个分支。
4. `Parallel` 节点同时激活多个 branch。
5. `Join` 节点等待指定 branch 完成。
6. `Loop` 节点把 token 返回目标节点，但检查 `maxIterations`。
7. 每个节点执行前写 event log，执行中流式写 output，结束后写状态。

需要注意：

- 图里允许受控 cycle，但只能由 `Loop` 节点产生。
- 普通连线禁止形成任意环。
- 所有循环必须有最大次数或超时。
- 取消 run 时要杀掉进程树，而不是只杀父进程。

### 3.8 CLI 执行策略

优先级：

1. 如果 agent CLI 有非交互执行模式，用非交互模式，更稳定。
2. 如果只有 TUI/交互模式，用 `node-pty` 启动，模拟输入，捕获输出。
3. 如果 agent 提供 SDK/Server/ACP/MCP，封装成更结构化的 adapter。

对每个 agent adapter 保存：

- command path
- version
- supported modes
- auth status detection
- default model/config
- stream parser
- cancel strategy
- permission model

### 3.9 本地隔离方案

建议 MVP：

- 默认 `git worktree add .harness/runs/{runId}/{branchId}`。
- 每个并行 agent 一个 worktree。
- Shell/Test 节点在对应 worktree 执行。
- 最终 merge 节点输出 patch 或让用户选择某个 worktree 合并。

高级：

- Docker/devcontainer execution。
- Windows Sandbox/WSL。
- 文件系统 allowlist。
- 网络开关。

### 3.10 可观测性

每个 run 至少记录：

- workflow version
- input
- agent profile/version
- command line
- env keys，不记录 secret 值
- stdout/stderr
- exit code
- duration
- retry count
- changed files
- git diff
- artifacts

UI 展示：

- 画布节点颜色表示状态。
- 右侧 run inspector。
- 底部 terminal panel。
- diff tab。
- artifacts tab。
- timeline tab。

### 3.11 测试方案

单元测试：

- DSL validation。
- expression evaluator。
- graph compile。
- scheduler transitions。
- loop max guard。
- retry/fail policy。

集成测试：

- fake agent CLI：模拟 stdout、stderr、exit code、写文件。
- 并行分支隔离。
- cancel/timeout。
- resume from event log。

端到端测试：

- Playwright 测 UI 画布创建、保存、运行。
- 使用 fake CLI 验证终端流、节点状态、artifact。

### 3.12 里程碑

第 1 阶段：基础壳和执行闭环

- Electron + React + SQLite。
- Workflow CRUD。
- React Flow 画布。
- Shell Node + Agent Node(fake adapter)。
- Run log 和 terminal 输出。

第 2 阶段：真实 CLI adapter

- Codex adapter。
- Claude Code adapter。
- OpenCode adapter。
- Agent profile 配置和检测。
- Stop/timeout/exit code 处理。

第 3 阶段：控制流

- If。
- Parallel + Join。
- Loop/Retry。
- Human Approval。
- 节点重跑和从失败继续。

第 4 阶段：开发者工作流增强

- Git worktree isolation。
- Diff viewer。
- Test node templates。
- Reviewer/Merge node。
- 工作流模板。

第 5 阶段：可靠性和团队化

- Event log replay。
- Prompt/version 管理。
- Run report export。
- 权限策略。
- 可选远程 worker。

## 4. 推荐 MVP 工作流模板

### 4.1 Parallel Implementation Race

```mermaid
flowchart LR
  A[Start: task] --> B[Plan]
  B --> C[Parallel]
  C --> D[Codex implementation]
  C --> E[Claude implementation]
  C --> F[OpenCode implementation]
  D --> G[Run tests]
  E --> H[Run tests]
  F --> I[Run tests]
  G --> J[Reviewer compare]
  H --> J
  I --> J
  J --> K[Human choose]
  K --> L[Apply patch]
```

### 4.2 Test Fix Loop

```mermaid
flowchart LR
  A[Start] --> B[Run tests]
  B --> C{Passed?}
  C -->|yes| D[Report]
  C -->|no| E[Agent fix]
  E --> F{Loop count < 3?}
  F -->|yes| B
  F -->|no| G[Human review]
```

### 4.3 PR Review Swarm

```mermaid
flowchart LR
  A[Load diff] --> B[Parallel reviews]
  B --> C[Security reviewer]
  B --> D[Test reviewer]
  B --> E[Maintainability reviewer]
  C --> F[Aggregate report]
  D --> F
  E --> F
  F --> G[Optional auto-fix]
```

## 5. 关键风险

- **CLI 可控性风险**：不同 agent CLI 的交互协议、输出格式、权限模型不同。应先支持非交互模式，交互 PTY 作为 fallback。
- **文件冲突风险**：并行 agent 同时改同一仓库会冲突。必须默认 worktree 隔离。
- **安全风险**：agent 可执行命令和写文件。必须有权限策略、审批、日志和 kill process tree。
- **循环失控风险**：while/loop 必须有最大次数、超时、预算。
- **产品复杂度风险**：节点系统容易膨胀。MVP 聚焦 coding workflow，不做通用 SaaS connector。
- **结果评估风险**：LLM judge 不可靠。优先使用测试、lint、diff、静态检查，再让 LLM 辅助解释。

## 6. 资料来源

- n8n AI workflow / AI Agent node docs: https://docs.n8n.io/advanced-ai/intro-tutorial/ , https://docs.n8n.io/integrations/builtin/cluster-nodes/root-nodes/n8n-nodes-langchain.agent/
- Make AI Agents: https://www.make.com/en/ai-agents
- Dify Workflow nodes: https://docs.dify.ai/en/guides/workflow/node/ifelse , https://docs.dify.ai/en/guides/workflow/node/iteration
- Flowise Agentflow V2: https://docs.flowiseai.com/using-flowise/agentflowv2
- LangSmith Studio / LangGraph visualization and debugging: https://docs.langchain.com/langsmith/studio
- Claude Code overview: https://docs.anthropic.com/en/docs/claude-code/overview
- Codex CLI docs: https://developers.openai.com/codex/cli/
- OpenCode docs: https://opencode.ai/docs/
- React Flow: https://reactflow.dev/
- XState docs: https://stately.ai/docs/xstate
- Temporal workflows: https://docs.temporal.io/workflows
- BullMQ docs: https://docs.bullmq.io/

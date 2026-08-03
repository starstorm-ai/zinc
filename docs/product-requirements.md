# Any Harness 产品需求

日期：2026-08-03

状态：当前产品方向。技术实现以 [`architecture/overview.md`](architecture/overview.md) 为准。

## 1. 产品定位

Any Harness 是面向开发者的本地 AI Agent Workflow 平台。用户可以把 Agent、Shell 和控制节点组合成可复用、可观察、可取消的工作流，并通过 Desktop、SDK、未来 CLI 或 MCP Server 使用同一套能力。

它不是通用 SaaS 自动化平台，也不重写 Codex 等 Agent。它负责统一编排、输入输出契约、执行状态、权限边界和宿主集成。

## 2. 目标用户

- 希望把重复开发任务固化为 Workflow 的个人开发者。
- 需要统一管理 Agent、Shell、结果和失败路径的团队。
- 需要把开源执行内核嵌入自有 App 的开发者。
- 需要商业级控制流、恢复、隔离和治理能力的组织。

## 3. 核心问题

- Agent CLI 各自独立，缺少统一的 Workflow、状态和结果协议。
- 多步骤任务依赖人工串联，输入输出难以复用和验证。
- Agent 的自然语言回答、进程状态和业务结果容易混为一谈。
- 失败、取消、重试和并发执行缺少可回归的确定性语义。
- 产品宿主容易复制 Workflow/Execution 业务逻辑，导致 Desktop、CLI、MCP 行为漂移。

## 4. 核心场景

### 4.1 单 Agent 任务

用户选择 Agent 节点，输入任务和工作目录，查看 message、tool、MCP 和最终结果。最简单的指令不需要理解 Workflow 内部模型。

### 4.2 Agent 与 Shell 串联

Agent 产出结构化业务结果，下游 Shell 或 Agent 通过 Binding 消费；失败通过 `failure` outlet 路由，未处理失败终止 Run。

### 4.3 可复用开发流程

把分析、实现、测试、审查等步骤保存为 `.workflow.json`，在项目间导入或由其他宿主嵌入执行。

### 4.4 高级商业流程

Parallel/Join、Loop、Approval、durable recovery、workspace isolation 和企业调度通过闭源 Pro 扩展提供，不进入 OSS 实现。

### 4.5 Agent 创建 Workflow

未来外部 Agent 通过 Authoring MCP 发现 Node Schema，创建、修改、校验、发布和运行 Workflow。该 MCP 与执行期 Runtime MCP 是两个独立边界。

## 5. 产品边界

### 5.1 免费开源

- `core` 基础契约。
- Node Schema 与公开节点标识。
- Workflow 文档、编辑操作、验证和编译。
- 基础 Execution Engine。
- 可嵌入 SDK。
- Node.js 默认平台实现。
- 公共测试工具。

### 5.2 付费闭源

- Workflow 高级 authoring/compiler 扩展。
- 高级控制流、恢复、隔离和调度。
- License 与 entitlement 解析。
- 商业发行版中的对应 UI 和宿主装配。

### 5.3 不做

- OSS 包依赖 Pro 包。
- 用 `isPro` 条件分支污染开源领域逻辑。
- 把 SDK、CLI 和 API 做成三套不同业务实现。
- 用 Agent 最终文本猜测结构化执行结果。
- 为旧原型数据结构长期维护兼容层。

## 6. 当前可运行基线

- Electron Desktop 的 Workflow 创建、编辑、校验和运行。
- Agent、Shell 和 If 的 OSS 执行链路。
- Codex App Server connector 与 execution-scoped Runtime MCP。
- SQLite Workflow/Execution/Agent 持久化。
- Memory Store、Fake Executor 和真实 Codex opt-in E2E。
- npm workspaces Monorepo 与 macOS Electron 打包。

Pro、CLI 和 Authoring MCP 当前是 Placeholder；详细状态见 [`roadmap.md`](roadmap.md)。

## 7. 产品原则

1. **简单路径必须简单**：一个 Agent 节点输入一句指令即可运行。
2. **结果必须可验证**：业务 Output 通过 Schema；过程事件与业务结果分离。
3. **执行必须可解释**：能够查询每个 Attempt 的 Input、Output、事件和错误。
4. **内核必须可嵌入**：第三方宿主不依赖 Electron，也不绕过 SDK 修改 Store。
5. **商业边界必须清晰**：Schema 可公开，高级实现和授权闭源隔离。
6. **失败必须显式**：缺 Capability、缺 Profile、Schema 非法或未实现能力都返回稳定错误。

## 8. 成功标准

- Desktop、CLI、MCP 和嵌入宿主对同一 Fixture 得到一致结果。
- OSS 包可以独立构建、测试、打包和发布，不包含 Pro 源码或依赖。
- 基础 Workflow 可以通过 Memory 和 SQLite 两套 Adapter 回归。
- Agent connector 可以替换而无需修改 Workflow 或 Execution Engine。
- 公开文件、API、错误码和事件具备明确版本策略。
- 高级能力未安装时在 Publish/Start 前失败，不在执行中静默降级。

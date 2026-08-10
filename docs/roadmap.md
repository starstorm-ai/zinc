# Any Harness 功能路线图

日期：2026-08-10

状态：产品功能路线图。本文只描述用户可感知的能力和交付顺序；内部技术事项见 [`engineering-backlog.md`](engineering-backlog.md)。

## 1. 产品主线

Any Harness 近期只聚焦本地开发工作流，交付顺序为：

> 本地开发闭环 → 调试与 AI 编排 → 模板和插件生态 → 个人 Pro → 团队协作 → 企业治理 → 通用技能扩展

各阶段时间是规划窗口，不是对外承诺。进入下一阶段前应先满足上一阶段的完成标准。

## 2. 当前基线

### 已可使用

- Electron Desktop、项目工作区和 `.workflow.json` 文件。
- Canvas/Cards 两种 Workflow 编辑视图、自动保存和 revision 冲突保护。
- Workflow 创建、编辑、校验、发布、导入和导出基础能力。
- Agent、Shell、If 节点执行。
- Binding、表达式、结构化输入输出和失败路由。
- Run、Attempt、Event、Packet、State 和 SQLite 持久化。
- Agent 对话时间线、Shell 交互和 execution-scoped Runtime MCP。
- 基础 Retry、Cancel、Resume API 和运行状态投影。
- 可嵌入 SDK、Memory 测试适配器和 Node.js 默认平台。

### 部分可用

- Parallel、Join、Loop、Approval 已有 Schema 或 UI 入口，但高级执行能力未形成完整产品闭环。
- 运行事件和数据已持久化，但缺少独立 Run Center、完整 Trace、对比和回放体验。
- 恢复能力只覆盖基础场景，尚不能提供可靠的 durable resume。
- Pro、Entitlement、CLI 和 Authoring MCP 已有包边界，但当前仍是 Placeholder 或空实现。

### 尚未提供

- 本地模板库、内置开发 Workflow 和模板市场。
- Git、PR/MR、CI 等开发专用节点。
- 插件安装、权限、签名、隔离和市场。
- AI 生成及修改 Workflow 的完整入口。
- 注册、支付、订阅、License 和 Marketplace 后端。
- 多人协作、远程 Runner、团队统计和企业治理。

## 3. Phase 1：本地开发工作流闭环（Now，0–2 个月）

目标：个人开发者可以从模板开始，在本地完成一次真实开发任务，并清楚检查所有结果和副作用。

### 3.1 编排体验

- [ ] Undo/Redo。
- [ ] 节点复制、粘贴、批量选择、分组和自动布局。
- [ ] 节点搜索、快捷添加和最近使用。
- [ ] Workflow 输入、输出、变量和参数面板。
- [ ] 项目环境变量和本地 Secret Profile。
- [ ] Subworkflow 和可复用 Workflow 片段。
- [ ] Workflow 版本历史、基础 Diff 和恢复。
- [ ] 校验错误直接定位到节点、边和字段。

### 3.2 基础编排节点

- [ ] 完成 Parallel/Join、Loop 和 Approval 的可运行闭环。
- [ ] Subworkflow。
- [ ] Retry/Fallback。
- [ ] Wait 和 Human Input。
- [ ] Map/For Each。
- [ ] Script/Transform。
- [ ] MCP Tool Call。
- [ ] Artifact Output。

### 3.3 本地开发节点 v1

- [ ] Repository Info、Git Status 和 Git Diff。
- [ ] Branch 和 Worktree。
- [ ] Apply Patch。
- [ ] Build、Test、Lint 和静态检查。
- [ ] Code Review 和 Change Summary。
- [ ] Commit。
- [ ] Push（默认需要审批）。
- [ ] PR/MR Draft 和 PR/MR Submit。
- [ ] CI Status 和 CI Failure Summary。

GitHub/GitLab 差异通过 Provider 处理；Workflow 使用统一的 Pull/Merge Request 契约。

### 3.4 内置 Workflow v1

- [ ] Feature Development。
- [ ] Bug Fix。
- [ ] Code Review。
- [ ] Generate Tests / Fix Failing Tests。
- [ ] Fix CI。
- [ ] Refactor。
- [ ] Dependency Upgrade。
- [ ] Prepare PR/MR。
- [ ] Documentation Sync。
- [ ] Changelog / Release Preparation。

### 完成标准

新用户能选择模板，完成“分析需求 → 修改代码 → 测试 → Review → 人工确认 → 创建 Commit 或 PR/MR Draft”，并能查看每个节点的输入、输出和错误。

## 4. Phase 2：调试、Trace 与 AI 编排（Next，2–4 个月）

目标：Workflow 可理解、可诊断、可恢复，并能由 AI 安全生成和修改。

### 4.1 Run Center 与 Trace

- [ ] 按项目、Workflow、状态和时间查询运行记录。
- [ ] 节点级 Timeline 和实时执行高亮。
- [ ] 统一展示 Agent Message、Tool Call、Shell Log、Artifact 和错误。
- [ ] 节点输入输出、Binding 和状态变化查看器。
- [ ] Pause、Resume、Cancel 和 Retry 操作。
- [ ] 从失败节点继续。
- [ ] 两次 Run 或两个 Workflow 版本对比。
- [ ] Trace 导出和问题诊断包。

### 4.2 回放语义

- [ ] Playback：只读播放历史事件。
- [ ] Rerun：使用冻结 Workflow 和输入重新执行。
- [ ] Fork：修改节点输入后创建新的执行分支。
- [ ] 对 Commit、Push、PR/MR 和发布等副作用重新请求审批。
- [ ] 清晰标记模拟、跳过和真实执行的节点。

### 4.3 拦截与人工控制

- [ ] Workflow 启动前策略检查。
- [ ] 高风险节点执行前审批。
- [ ] Agent Tool Call 拦截。
- [ ] Shell 危险命令拦截。
- [ ] Commit、Push、PR/MR 和发布审批。
- [ ] 执行中 Pause、Steer 和 Cancel。
- [ ] 输入输出脱敏和策略事件。

### 4.4 CLI

- [ ] `workflow list/validate/run/watch/export`。
- [ ] `template list/install`。
- [ ] `generate` 自然语言生成 Workflow。
- [ ] TTY 与稳定 JSON 输出。
- [ ] 配置、Profile、退出码和 CI 使用方式。

### 4.5 Authoring MCP

- [ ] 查询 Node Schema、Capabilities 和模板。
- [ ] 创建、修改、校验、发布 Workflow。
- [ ] 使用结构化 Operations 修改编排并展示 Diff。
- [ ] 启动 Run，查询 Trace 和 Artifact。
- [ ] 权限变更和高风险操作请求用户确认。

### 完成标准

用户可以用自然语言生成 Workflow，在 Desktop 检查结构化 Diff，完成校验后通过 Desktop、CLI 或 MCP 运行；失败时能定位问题并安全重试或 Fork。

## 5. Phase 3：模板和插件生态（Next，4–7 个月）

目标：开发流程可以被发现、安装、扩展和发布，而不需要修改 Any Harness 核心代码。

### 5.1 本地模板系统

- [ ] 模板元数据、分类、标签、作者和 License。
- [ ] 示例输入、预期输出、README 和运行示例。
- [ ] 所需节点、插件、Capabilities、Secret 和环境声明。
- [ ] 模板实例化、参数化、升级和兼容性检查。
- [ ] 本地模板库、收藏和最近使用。

### 5.2 公共模板市场

- [ ] 搜索、分类、标签和筛选。
- [ ] 一键安装、更新和依赖提示。
- [ ] 官方、认证和社区内容标识。
- [ ] 作者主页、评分、收藏和安装量。
- [ ] 举报、审核、下架和兼容性状态。
- [ ] 免费模板和官方 Workflow Pack。

初期以免费模板拉新；不把售卖 Workflow JSON 作为核心商业模式。

### 5.3 插件系统

- [ ] Node、Agent Connector、Git Provider、Trigger、Artifact Renderer、Secret Provider 和 Policy Plugin。
- [ ] Manifest、API version、依赖和兼容性解析。
- [ ] 权限声明、安装确认和运行时隔离。
- [ ] 签名、完整性校验、禁用、更新和回滚。
- [ ] Marketplace、Git Repository、本地文件三种安装方式。
- [ ] 插件开发 CLI、测试工具和发布检查。
- [ ] 官方 GitHub、GitLab 和常用 Agent Connector。

### 完成标准

第三方可以开发、测试并发布节点或 Workflow Pack；用户能够判断权限和兼容性并安全安装。

## 6. Phase 4：个人 Pro 与商业后端（4–8 个月）

目标：在保持 Community 本地可用的前提下推出第一个可持续收费版本。

### 6.1 Pro 产品能力

- [ ] 高级 Parallel、Loop、Subworkflow 和调度策略。
- [ ] 高级 Replay、Fork 和多 Run 对比。
- [ ] Git Worktree 隔离和安全恢复。
- [ ] Environment Overlay 和高级 Secret Profile。
- [ ] Workflow 性能、质量、Token 和模型成本统计。
- [ ] 高级 Policy Gate 和副作用审批规则。
- [ ] 官方高级开发 Workflow Pack。
- [ ] 本地 Schedule 和 Git Trigger。

### 6.2 账号、授权和支付

- [ ] 邮箱/OAuth 登录、用户 Profile 和设备管理。
- [ ] License、Entitlement、试用期和离线宽限。
- [ ] 订阅、套餐变更、取消、退款、优惠和发票。
- [ ] Desktop Release Channel 和升级策略。
- [ ] Marketplace Catalog、下载、Publisher 和版本签名。
- [ ] 用户授权的产品 Telemetry。

### 完成标准

Community 用户无需登录即可继续本地运行；Pro 用户能够完成注册、试用、购买、离线授权和续费，并获得明确的高价值本地开发能力。

## 7. Phase 5：团队协作与远程运行（Later，7–12 个月）

目标：团队能够共同维护 Workflow，并让开发流程在受控 Runner 上持续运行。

- [ ] Organization、Team Workspace、邀请、成员和角色。
- [ ] Workflow 云同步、版本历史、评论和 Review。
- [ ] 基于版本、锁和 Diff/Merge 的多人协作。
- [ ] 共享 Secret、环境和 Provider 配置。
- [ ] 团队模板库和插件白名单。
- [ ] 共享运行记录、Trace 和 Artifact。
- [ ] 远程 Runner、队列、并发和配额。
- [ ] Schedule、Webhook 和 Git Event Trigger。
- [ ] 运行通知、预算和用量管理。
- [ ] 成功率、失败率、耗时、Retry、人工干预和成本统计。

第一版不追求复杂的实时多人光标协同，优先保证版本、权限和可审计性。

### 完成标准

团队可以共享、Review、发布和运行 Workflow，并通过权限、Secret 和 Runner 边界控制成员及 Agent 行为。

## 8. Phase 6：企业治理和企业市场（Later，12 个月以后）

目标：大型组织可以安全部署、审计和规模化管理 Agent Workflow。

### 8.1 企业治理

- [ ] SSO/SAML、SCIM 和细粒度 RBAC。
- [ ] 审计日志和数据保留策略。
- [ ] DLP、敏感信息脱敏和输出策略。
- [ ] Agent、模型、MCP、插件和 Shell 命令白名单。
- [ ] Git Push、PR/MR、发布和网络访问策略。
- [ ] 多级审批链。
- [ ] KMS 和企业 Secret Provider。
- [ ] Self-hosted Control Plane、私有 Runner 和备份恢复。
- [ ] 高可用、SLA 和企业支持。

### 8.2 企业市场

- [ ] 私有模板和插件市场。
- [ ] 组织级内容审核、签名和白名单。
- [ ] 强制版本、升级窗口和下架策略。
- [ ] 企业内部 Workflow Pack。
- [ ] Marketplace 安装、运行和使用审计。
- [ ] 官方认证 Partner 内容。

### 完成标准

企业管理员能够控制谁可以安装、创建和运行什么，并完整审计 Workflow、Agent、Tool 和外部副作用。

## 9. 长期通用技能

以下能力通过 Skill 或 Plugin 扩展，不改变近期本地开发主线：

- 文件浏览、语义搜索和代码导航。
- Git Diff 阅读和 IDE 当前文件上下文。
- Browser 页面读取、操作和自动化。
- Design/Figma 上下文和视觉检查。
- 图片、PDF、数据库、API、Log 和监控平台查询。
- Issue、文档和知识库搜索。
- 通用 Agent Skill 安装、发现和授权。

## 10. 商业版本映射

| 能力 | Community | Pro | Team | Enterprise |
|---|---:|---:|---:|---:|
| 本地编排和基础节点 | ✓ | ✓ | ✓ | ✓ |
| 基础 Trace、CLI、MCP | ✓ | ✓ | ✓ | ✓ |
| 本地模板和社区插件 | ✓ | ✓ | ✓ | ✓ |
| 高级控制流、Replay/Fork |  | ✓ | ✓ | ✓ |
| Worktree、环境和高级统计 |  | ✓ | ✓ | ✓ |
| 云同步、共享 Secret、远程 Runner |  |  | ✓ | ✓ |
| 团队权限、协作和用量管理 |  |  | ✓ | ✓ |
| SSO、审计、企业策略、私有市场 |  |  |  | ✓ |

## 11. 路线图衡量指标

- 首个成功 Workflow 所需时间。
- 模板安装到成功运行的转化率。
- 每周活跃项目、Workflow 和 Run。
- Workflow 成功率、恢复率和重复使用次数。
- AI 生成 Workflow 的校验通过率。
- 模板、插件安装量和活跃 Publisher。
- Community 到 Pro 的转化率。
- Team Workspace 活跃成员和远程 Run 数。

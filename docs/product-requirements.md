# Any Harness 产品需求（PRD）

日期：2026-08-10

状态：当前产品方向。已实现事实以 [`architecture/`](architecture/) 和代码为准；交付顺序见 [`roadmap.md`](roadmap.md)，内部实现事项见 [`engineering-backlog.md`](engineering-backlog.md)。

## 1. 产品定位

Any Harness 是一个 **Local-first 的 AI 开发工作流编排平台**。它把 Agent、Shell、Git、MCP 和人工审批组合成可复用、可调试、可回放、可分享的开发流程。

Any Harness 不重写 Codex 等 Agent，也不替代 IDE。它负责：

- 将重复开发任务固化为有版本的 Workflow。
- 统一节点输入输出、执行状态、错误和 Artifact。
- 让人能够观察、拦截、恢复和审计 Agent 行为。
- 让 Desktop、CLI、MCP 和嵌入宿主使用同一套能力。
- 通过模板、节点和插件生态沉淀个人与团队最佳实践。

近期聚焦本地软件开发工作流。Design、Browser、文档、数据库等通用技能属于长期扩展方向，不进入近期产品主线。

## 2. 目标用户

### 2.1 个人开发者

- 重复执行需求分析、编码、测试、Review、提交等任务。
- 同时使用 Agent CLI、Shell、Git 和多个工具，希望有统一的运行记录。
- 希望把自己的开发方法保存为可复用模板。

### 2.2 高级开发者与工作流作者

- 需要精确控制节点输入输出、失败路径、并行、循环和审批。
- 希望通过 CLI 或 MCP 让 AI 创建和修改 Workflow。
- 希望发布节点、插件或 Workflow Pack。

### 2.3 研发团队

- 希望统一 Bug Fix、Code Review、CI 修复和发布流程。
- 需要共享 Workflow、Secret、运行记录和团队模板。
- 需要可回放、可追踪、可统计的 Agent 执行过程。

### 2.4 企业组织

- 需要权限、审计、策略拦截、私有市场和数据治理。
- 需要自托管、私有 Runner、企业 Secret Provider 和 SLA。

## 3. 核心问题

- Agent CLI 相互独立，开发过程缺少统一状态、结果和失败协议。
- 多步骤任务依赖人工串联，难以稳定复用和回归。
- Agent 消息、工具调用、Shell 输出和业务结果容易混为一谈。
- Commit、Push、PR/MR 和发布等副作用缺少明确审批边界。
- 失败后通常只能从头重跑，不能可靠定位、回放或从节点继续。
- 团队最佳实践散落在提示词、脚本、Wiki 和个人经验中。
- AI 可以生成代码，但缺少安全生成、校验和修改编排的标准入口。

## 4. 产品核心对象

| 对象 | 定义 |
|---|---|
| Workflow | 可版本化的节点编排，描述开发任务的步骤、路由和输入输出 |
| Node | 可独立运行、观察、重试和授权的执行单元 |
| Run | 某个冻结 Workflow 版本的一次执行 |
| Trace | Run 内 Agent、Tool、Shell、状态、Artifact 和错误的统一时间线 |
| Template | 可实例化的 Workflow，包含说明、依赖、示例和兼容性信息 |
| Skill | Agent 在节点内部使用的通用能力，例如文件浏览和 Git Diff 阅读 |
| Plugin | 向系统贡献 Node、Skill、Connector、Trigger 或 Renderer 的安装包 |
| Workflow Pack | 面向一个开发场景组织的模板、节点、技能和文档集合 |

## 5. 核心用户旅程

### 5.1 从模板完成一次开发任务

1. 用户打开本地代码项目。
2. 从内置模板选择 Bug Fix、Feature Development 或 Prepare PR/MR。
3. 填写需求、目标分支和执行权限。
4. Workflow 调用 Agent、Shell、Git 和测试节点。
5. 用户在高风险节点前审批。
6. 用户检查 Diff、测试结果和 Review 结论。
7. Workflow 创建 Commit 或 PR/MR Draft。

### 5.2 手动编排开发流程

用户在 Canvas 或 Cards 视图添加节点，配置 Binding、条件、并行、循环、重试、审批和 Subworkflow，校验后保存为项目 Workflow 或模板。

### 5.3 AI 生成编排

用户通过 Desktop、CLI 或 MCP 描述目标。AI 查询节点 Schema 和模板，生成 Workflow Operations，展示 Diff，经过校验和权限确认后应用并试运行。

### 5.4 调试和恢复失败运行

用户在 Run Center 查看节点级 Trace、输入输出、Agent 工具调用、Shell 日志和 Artifact；随后选择重试节点、修改输入后 Fork，或从安全检查点继续。

### 5.5 团队复用最佳实践

团队将验证过的 Workflow 发布到组织模板库，绑定允许的插件、模型、Secret 和策略。成员安装模板后仍可以在权限边界内参数化使用。

## 6. 功能需求

### 6.1 Workflow 编排

- Canvas、Cards 和可搜索的节点库。
- 节点创建、连接、复制、批量操作、分组和自动布局。
- Undo/Redo、版本历史、Diff 和恢复。
- Workflow 输入、输出、变量、Secret 和环境配置。
- 条件、并行、循环、审批、重试、等待、Map 和 Subworkflow。
- Schema 驱动的配置、Binding、校验和错误定位。
- 导入、导出、复制、发布和兼容性升级。

### 6.2 本地开发节点

第一方节点优先覆盖：

- Agent、Shell、Script/Transform 和 MCP Tool。
- Repository Info、Git Status、Git Diff、Branch 和 Worktree。
- Apply Patch、Build、Test、Lint 和静态检查。
- Code Review、Change Summary、Changelog 和 Artifact Output。
- Commit、Push、PR/MR Draft、PR/MR Submit 和 CI Status。
- Approval、Human Input、Policy Gate 和 Notification。

GitHub、GitLab 等差异由 Provider/Connector 处理，Workflow 尽量使用统一的 Pull/Merge Request 契约。

### 6.3 内置 Workflow

首批内置模板：

- Feature Development。
- Bug Fix。
- Code Review。
- Generate Tests / Fix Failing Tests。
- Fix CI。
- Refactor。
- Dependency Upgrade。
- Prepare PR/MR / Review PR/MR。
- Documentation Sync。
- Generate Changelog / Release Preparation。

### 6.4 执行、Trace 和回放

- Run Center、实时状态、节点时间线和运行筛选。
- 节点输入、输出、错误、日志、Agent 消息、Tool Call 和 Artifact。
- Pause、Resume、Cancel、Retry 和从失败节点继续。
- 比较不同 Workflow 版本或不同 Run。
- 三类回放语义必须明确区分：
  - **Playback**：只读播放已持久化的历史事件。
  - **Rerun**：使用冻结的 Workflow 和输入重新执行。
  - **Fork**：修改某个节点输入后创建新的执行分支。
- Commit、Push、PR/MR、发布等外部副作用在 Rerun/Fork 时必须重新确认。

### 6.5 拦截和人工控制

- Workflow 启动前策略检查。
- 高风险节点执行前审批。
- Agent Tool Call 和 Shell 危险命令拦截。
- Commit、Push、PR/MR 和发布审批。
- 执行中 Pause、Steer、Cancel。
- 输入输出脱敏、策略检查和审计事件。

### 6.6 CLI 与 Authoring MCP

CLI 至少支持 workflow list/validate/run/watch/export、template list/install 和 generate。

Authoring MCP 至少支持：

- 查询节点 Schema、Capabilities 和模板。
- 创建、修改、校验和发布 Workflow。
- 以结构化 Operations 修改编排并返回 Diff。
- 运行 Workflow 并读取 Run、Trace 和 Artifact。
- 在修改权限或执行高风险节点前请求确认。

### 6.7 模板与插件生态

模板包含元数据、Workflow Document、示例输入、预期输出、依赖、Secret 声明、兼容版本、License、说明和运行示例。

插件可贡献 Node、Agent Connector、Git Provider、Trigger、Artifact Renderer、Secret Provider、Policy 或 Workflow Pack。插件必须具备 Manifest、API version、权限声明、依赖、签名、校验、隔离、更新和回滚机制。

### 6.8 团队和企业

- Organization、Team Workspace、成员、角色和权限。
- Workflow 同步、版本协作、评论、Review、Diff 和 Merge。
- 共享 Secret、环境、Runner、运行记录和团队模板。
- Schedule、Webhook 和 Git Event Trigger。
- 成功率、失败率、耗时、Retry、人工干预、Token、模型成本和模板使用统计。
- SSO/SCIM、审计、DLP、策略、KMS、自托管和数据保留。
- 组织级私有模板市场、插件白名单和强制版本策略。

## 7. 产品版本与商业化

| 版本 | 主要能力 |
|---|---|
| Community | 本地编排器、基础节点、基础 Trace、SDK、CLI、MCP、本地模板和社区插件 |
| Pro | 高级控制流、Replay/Fork、Worktree、环境配置、高级统计、策略拦截和官方开发 Workflow Pack |
| Team | 云同步、共享 Workflow/Secret、远程 Runner、Schedule、协作、团队权限和用量管理 |
| Enterprise | SSO、审计、企业策略、私有市场、自托管、KMS、数据治理和企业支持 |

基础调试、基础 Trace、CLI/MCP 和社区市场不应完全放入付费版；它们负责建立开发者采用和生态。付费价值集中在高级执行、生产运行、团队协作、组织治理和官方高价值内容。

## 8. 商业后端需求

- 注册、登录、OAuth、用户 Profile 和设备管理。
- License 签发、Entitlement、试用期和离线宽限。
- 订阅、支付、套餐变更、退款、优惠和发票。
- Desktop Release Channel 和升级策略。
- Marketplace Catalog、搜索、下载、审核和下架。
- Publisher、版本、签名、安装量和收入结算。
- Organization、成员、邀请和 RBAC。
- 云同步、共享 Secret 和远程 Runner Control Plane。
- 用量、配额、账单、审计和用户授权的 Telemetry。

Local-first 是硬约束：Community 用户不登录也能创建和运行本地 Workflow；云端故障不能阻断已经授权的本地 Pro 能力。

## 9. 长期通用技能

插件架构需要为以下能力预留扩展点，但近期不作为主线交付：

- 文件浏览、语义搜索和代码导航。
- Git Diff 阅读和 IDE 当前文件上下文。
- Browser 页面读取、操作和自动化。
- Design/Figma 上下文和视觉检查。
- 图片、PDF、数据库、API、Log 和监控平台查询。
- Issue、文档和知识库搜索。
- 通用 Agent Skill 安装、发现和授权。

## 10. 产品原则

1. **Local-first**：本地开发和数据控制优先，云端提供增值而不是强制依赖。
2. **简单路径必须简单**：一个 Agent 节点输入一句指令即可运行。
3. **执行必须可解释**：每次节点运行都有输入、输出、事件、错误和版本上下文。
4. **副作用必须显式**：影响代码库和外部系统的操作可识别、可拦截、可审计。
5. **AI 可生成但不可绕过契约**：所有 AI 编排都经过 Schema、Capability 和权限校验。
6. **内容可移植**：Workflow、模板和插件具备明确版本与兼容策略。
7. **基础开放，高级商业化**：生态入口开放，团队运行和企业治理收费。

## 11. 非目标

- 近期不做 CRM、营销、表格等通用 iPaaS 场景。
- 不开发完整 IDE 或自研基础模型。
- 不把 Agent 最终文本当作结构化业务结果。
- 不在第一阶段实现复杂的实时多人光标协同。
- 不在扩展协议成熟前内置大量 SaaS 特例。
- 不要求 Community 用户注册后才能运行本地 Workflow。

## 12. 成功指标

- 新用户完成首个成功 Workflow 的时间。
- 模板安装到首次成功运行的转化率。
- 每周活跃项目、Workflow 和 Run 数。
- Workflow 成功率、失败定位率和恢复率。
- Workflow 被重复使用和分享的次数。
- AI 生成 Workflow 的校验通过率和人工修改量。
- 模板、插件安装量和活跃 Publisher 数。
- Community 到 Pro 的转化率。
- Team Workspace 的活跃成员、共享 Workflow 和远程 Run 数。

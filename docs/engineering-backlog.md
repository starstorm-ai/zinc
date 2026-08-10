# Any Harness 工程待办

日期：2026-08-10

状态：支撑产品路线图的内部实现清单。产品功能、阶段和商业版本以 [`roadmap.md`](roadmap.md) 为准。

## 1. 使用规则

- 本文只记录跨包工程能力、可靠性、兼容性和发布要求。
- 用户可感知的功能只在产品路线图中定义；本文链接回对应产品阶段。
- 架构文档描述当前事实和已确认边界，不把本文事项写成已实现行为。
- 开始实施后，应把可独立交付的事项迁移到 Issue，并在本文保留主题级状态。

## 2. 当前技术基线

- OSS `core`、`node-schema`、`workflow`、`execution-engine`、`sdk`、`platform-node`、`testing` 包已拆分。
- Desktop 通过 `HarnessClient`/`createNodeHarness` 使用应用 API。
- Workflow Operation、revision 原子保存、不可变发布版本和内容哈希去重已实现。
- Execution Aggregate、TransitionPlan、乐观 revision 和 Memory/SQLite Store 已实现。
- Agent、Shell、If、Codex App Server、Runtime MCP、表达式执行和 SQLite 持久化已形成基线。
- Pro、Entitlements、CLI 和 Authoring MCP 包仍为空实现或 Placeholder。

## 3. Extension 与 OSS/Pro 边界

- [ ] 在 OSS `workflow` 中实现稳定的 `WorkflowExtension`、Validation Rule、Compiler Pass 和排序/版本校验 SPI。
- [ ] 在 OSS `execution-engine` 中实现纯 `ControlNodeHandler`/`ExecutionExtension` SPI。
- [ ] Handler 只能生成计划，不能直接写 Store 或执行外部副作用。
- [ ] Capability 由已验证的 Extension manifest 提供，移除临时裸 capability 列表。
- [ ] 实现 requires/provides、重复注册、API version、拓扑排序和缺失能力 Contract Tests。
- [ ] 冻结 If、Retry、Parallel、Loop、Approval、Subworkflow、Workspace Isolation 的 OSS/Pro 边界。
- [ ] 建立 OSS Mirror/私有 Pro 发布流水线，防止 Pro 源码、fixture、source map 或历史泄漏。

## 4. Workflow 完整性

- [ ] 将 typed partial patch 收敛为版本化 JsonPatch。
- [ ] 增加 `binding.set`、`binding.remove` 一等操作。
- [ ] 为 Operation 增加 `idempotencyKey`、结构化 diagnostics 和批处理重放保护。
- [ ] 实现 Workflow Document upgrade registry 和逐版本 fixtures。
- [ ] 为未来 `schemaVersion` 提供 lossless 只读/导出通道。
- [ ] Compiler 输出完整 `requiredCapabilities`、扩展 IR 和确定性 Golden Snapshot。
- [ ] Repository 拆分 portable revision 与 project/file metadata。
- [ ] 增加 publish revision pinning、版本唯一约束和并发 publish contract tests。
- [ ] 为 Template 实例化、参数、依赖和升级定义稳定文档格式。

## 5. Execution Engine 可靠性

- [ ] 将剩余调度判断下沉为 Command → Planner → TransitionPlan。
- [ ] 实现 Effect/Outbox、Executor 幂等键和 crash window 测试。
- [ ] 实现 Retry backoff/jitter、timeout command 和可测试 WakeScheduler。
- [ ] 实现通用 WaitRequest/ResolveWait Handler。
- [ ] 增加 event schema/version、redaction、sequence 唯一约束和 replay trace。
- [ ] 从“取消遗留 active run”演进到确定性安全恢复。
- [ ] 为 durable resume、checkpoint、lease 和分布式 worker 定义 Pro 扩展边界。
- [ ] 为 SQLite 增加索引、约束、schema upgrade、备份和损坏恢复。
- [ ] 实现 shared/per-run/per-branch WorkspaceProvider。
- [ ] 明确 Playback、Rerun、Fork 的冻结输入、副作用和 Artifact 语义。

## 6. Node、Plugin 与安全模型

- [ ] 定义 Node/Connector/Trigger/Renderer/Secret Provider/Policy Plugin manifests。
- [ ] 实现插件 API version、依赖解析、capability 和宿主兼容性。
- [ ] 实现权限声明、用户授权、签名和完整性校验。
- [ ] 评估 worker process、permission broker 和资源限制等隔离方案。
- [ ] 定义安装、禁用、升级、回滚和卸载生命周期。
- [ ] 为 GitHub/GitLab Provider 定义统一 PR/MR DTO 和错误模型。
- [ ] 为外部副作用节点定义 idempotency、dry-run、approval 和 replay policy。
- [ ] 建立第三方插件 conformance、security 和 packaging tests。

## 7. SDK 与公共 API

- [ ] API DTO 与 Domain/Database Record 完全解耦。
- [ ] 实现 `CallerContext`、权限策略、workspace scope、correlation ID 和脱敏。
- [ ] 实现 Extension Registry/HarnessBuilder 生命周期校验。
- [ ] 增加 workflow/template/plugin/capability 稳定公共事件。
- [ ] 为 list API 增加分页、过滤和稳定排序。
- [ ] 统一 `ApiError`，供 CLI、MCP、Desktop 和远程 Transport 使用。
- [ ] 评估独立 contracts 包和 Remote Transport Client。

## 8. Desktop 与本地平台

- [ ] Revision conflict 的 reload/diff/merge UI。
- [ ] 项目文件 watcher、content hash、外部修改冲突和 orphan recovery。
- [ ] 根据 Capability 动态启用节点、Inspector 和 Pro UI。
- [ ] Run Center、Trace projection 和大事件流虚拟化。
- [ ] 数据库 upgrade runner、备份、损坏恢复和多进程文件锁。
- [ ] Agent interactive session 的稳定 SDK API。
- [ ] 原子文件写入、Workspace 隔离和跨平台路径测试。
- [ ] Secret 不进入 Workflow Document、Event、日志和 Telemetry。

## 9. CLI、MCP 与 AI Authoring

- [ ] CLI workspace/profile/config 解析。
- [ ] validate/publish/run/watch/cancel/template/generate 命令。
- [ ] TTY/JSON 输出、稳定退出码、signal cancel 和 CI fixtures。
- [ ] Authoring MCP tools/resources、分页、expectedRevision 和 idempotency。
- [ ] MCP CallerContext、权限、结果大小限制和 capability discovery。
- [ ] AI 修改必须输出 Workflow Operations 和可审查 Diff。
- [ ] 为 Prompt Injection、危险节点和权限升级建立确认边界。
- [ ] Authoring MCP 与 execution-scoped Runtime MCP 保持独立。

## 10. 商业服务与 Control Plane

- [ ] Auth、OAuth、session、device 和 account recovery。
- [ ] License schema、签名、EntitlementProvider、缓存和离线宽限。
- [ ] Subscription、payment、invoice、refund 和 webhook 幂等。
- [ ] Marketplace catalog、search、publisher、review、moderation 和 download。
- [ ] 插件/模板签名、版本、兼容性和下架传播。
- [ ] Organization、invitation、RBAC 和 audit schema。
- [ ] Workflow sync、conflict、shared secret 和 encryption model。
- [ ] Remote Runner registration、lease、queue、heartbeat、quota 和 cancel。
- [ ] Usage metering、billing aggregation 和 opt-in product telemetry。
- [ ] Local Community 在无账号、断网和服务端故障时继续可用。

## 11. 测试与发布

- [ ] 导出 WorkflowRepository、ExecutionStore、NodeExecutor 和 Extension contract suites。
- [ ] 增加 compiler golden、event trace、restart/crash、cancel race 和 duplicate completion tests。
- [ ] 增加 SDK + Memory、SQLite/Shell、SQLite/Agent 的矩阵回归。
- [ ] 在 CI 可选运行真实 Codex E2E，默认测试不访问外部服务。
- [ ] 增加 package export、`npm pack`、license、依赖方向和 OSS/Pro 隔离检查。
- [ ] 验证 macOS/Windows package/make、签名、notarization 和资源裁剪。
- [ ] 确定 OSS License，并增加 LICENSE/NOTICE、provenance 和 SBOM。
- [ ] 为模板和插件增加 schema、malware、permission 和兼容性发布检查。

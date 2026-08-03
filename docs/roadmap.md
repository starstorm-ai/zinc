# Any Harness Roadmap

日期：2026-08-03

状态：当前唯一待办与目标能力清单。

## 1. 当前基线

本轮已经完成 Monorepo 物理拆分、旧 `src/` 移除和以下可运行链路：

- 开源 `core`、`node-schema`、`workflow`、`execution-engine`、`sdk`、`platform-node`、`testing` 包。
- Desktop 通过 `HarnessClient`/`createNodeHarness` 使用应用 API，不直接装配 Repository、Store 或 Executor。
- `any-harness:*` Node Kind、`kindVersion`、毫秒时间单位和只读 `NodeRunSummary`。
- Workflow 批量 Operation、`expectedRevision` 和单 revision 原子保存。
- 不可变 `CompiledWorkflow` 发布版本及内容哈希去重。
- Execution Aggregate、`TransitionPlan`、乐观 revision 和 Memory/SQLite Store。
- Agent、Shell、Codex App Server、Runtime MCP、Node VM 表达式执行和 SQLite 持久化。
- 新 `.workflow.json` 项目文件，不读取或迁移旧存储格式。
- 同一 Execution Run 的 mutation 单写队列与 revision 冲突保护。
- 81 个默认自动化测试、真实 Codex opt-in E2E 和 Electron package smoke 验证。

以下事项没有用旧兼容层占位；未实现能力必须显式失败或保持空包。

## 2. Placeholder 包

| 包/App | 当前状态 | 后续入口 |
|---|---|---|
| `@any-harness/entitlements` | 空私有包 | 实现签名 License、EntitlementProvider、缓存与 capability snapshot |
| `@any-harness/workflow-pro` | 空私有包 | 基于 WorkflowExtension 实现商业 authoring/validation/compiler passes |
| `@any-harness/execution-engine-pro` | 空私有包 | 基于 ExecutionExtension 实现商业控制流、恢复、隔离与调度 |
| `@any-harness/cli` | 可构建 placeholder；执行返回 code 2 | 基于 SDK API 实现命令、JSON 输出、退出码和配置加载 |
| `@any-harness/mcp-server` | 可构建 placeholder | 基于 SDK API 实现 Workflow authoring/execution MCP tools/resources |

## 3. P0：开源/闭源边界

- [ ] 在 OSS `workflow` 中实现稳定的 `WorkflowExtension`、Validation Rule、Compiler Pass 和排序/版本校验 SPI。
- [ ] 在 OSS `execution-engine` 中实现纯 `ControlNodeHandler`/`ExecutionExtension` SPI；Handler 只能生成计划，不能直接写 Store。
- [ ] 由 Pro 扩展提供 `execution.parallel@1`、`execution.loop@1`、`execution.approval@1`。
- [ ] 在 `execution-engine-pro` 重新实现 Parallel/Join、Loop 和 Approval。本轮已从 OSS Coordinator 移除旧高级执行逻辑，避免在开源代码中留下商业实现。
- [ ] Capability 必须由已验证的 Extension manifest 提供；移除当前 `createHarness({ capabilities })` 的临时裸列表装配方式。
- [ ] 实现 capability requires/provides、重复注册、API version、拓扑排序和缺失能力的 Composition Contract Tests。
- [ ] 决定 If、基础 Retry、State reducer、Workspace isolation 的最终 OSS/Pro 产品边界，并在首次公开发布前冻结。
- [ ] 通过公开 WorkspaceProvider 在 Pro 中重新实现旧 Git worktree/checkpoint/merge；本轮没有把旧高级 Git workspace 算法带入 OSS `platform-node`。
- [ ] 建立 OSS Mirror/私有 Pro 发布流水线，验证 OSS tarball、source map、fixture 和 Git 历史不包含 Pro 实现。

当前行为：高级节点 Schema 保持公开，并声明 required capability；没有对应扩展时，启动在创建 Run 之前返回 `CAPABILITY_NOT_AVAILABLE`。

## 4. P0：Workflow 完整性

- [ ] 将 Operation patch 从当前 typed partial 收敛为版本化 JsonPatch，并补 `binding.set`、`binding.remove` 的一等操作。
- [ ] 为 Operation 增加 `idempotencyKey`、逐 operation 结构化 diagnostics 和批处理重放保护。
- [ ] 实现 Workflow Document upgrade registry 和逐版本 fixture；只支持旧版本到当前版本的前向 upgrade，不提供 downgrade。
- [ ] 实现未来 `schemaVersion` 的 lossless 只读/导出通道；当前实现会明确拒绝未来版本。
- [ ] Compiler 输出完整 `requiredCapabilities`、扩展 IR、确定性 Golden Snapshot，并验证所有声明能力。
- [ ] Repository 拆分 portable revision 与 project/file metadata；当前 SQLite Record 已隔离 Document，但 Repository API 仍返回组合 Record。
- [ ] 增加 publish revision pinning、同 workflow/version 唯一约束和并发 publish contract test。

## 5. P0：Execution Engine 完整性

- [ ] 将 Coordinator 中剩余的调度判断继续下沉为纯 Command → Planner → TransitionPlan；当前 Store 原子边界已经生效，但 planner 仍以 aggregate replacement 为主。
- [ ] 实现 Effect/Outbox、Executor 幂等键和 crash window 测试，避免外部副作用已发生而提交未完成时重复执行。
- [ ] 实现 Retry backoff/jitter、timeout command 和可测试 WakeScheduler；当前 Executor timeout 可用，自动 retry 仍为立即重试。
- [ ] 实现通用 WaitRequest/ResolveWait Handler；当前 SDK 保留 `resolveWait` 契约，但 Approval Pro 未安装时明确失败。
- [ ] 增加 event schema/version、event redaction、sequence 唯一约束和 replay/golden trace。
- [ ] OSS recovery 从“启动时取消遗留 active run”扩展到确定性安全恢复；durable resume/checkpoint/lease 留给 Pro。
- [ ] 为 SQLite 增加更细粒度索引/约束或规范化表；当前使用单 Execution Aggregate JSON 原子提交。
- [ ] 实现 workspaceMode 的实际 shared/per-run/per-branch WorkspaceProvider；当前 Node 平台只解析单一 workspace root。

## 6. P1：SDK/API

- [ ] API DTO 与 Domain/Database Record 完全解耦；当前初始版本仍直接返回 `WorkflowRecord`、`ExecutionRun` 和 `ExecutionSnapshot`。
- [ ] 实现 `CallerContext`、权限策略、workspace scope、correlation ID 和敏感字段脱敏。
- [ ] 实现 Extension Registry/HarnessBuilder 生命周期校验，而不是仅由 Composition 函数拼装依赖。
- [ ] 增加 workflow.changed、workflow.published、capabilities.changed 等稳定公共事件；当前仅桥接 execution events/updates。
- [ ] 为 list API 增加分页、过滤和稳定排序。
- [ ] 统一公共 `ApiError` 映射，使 CLI、MCP、Desktop 获得相同 code/details。
- [ ] 提供 Remote Transport Client 时再评估是否从 `@any-harness/sdk/api` 提取独立 contracts 包。

## 7. P1：平台与宿主

- [ ] CLI：workspace/profile/config 解析、validate/publish/run/watch/cancel、TTY/JSON 两种输出和文档规定的退出码。
- [ ] MCP Server：tools/resources、分页、`expectedRevision`、idempotency、CallerContext、结果大小限制和 capability discovery。
- [ ] Desktop：revision conflict 的 reload/diff/merge UI；当前不会静默覆盖，但只显示错误。
- [ ] Desktop：项目文件 watcher、content hash、外部修改冲突、原子 rename 和 orphan file recovery。
- [ ] Desktop：根据 capability 动态启用 Pro 节点与 UI；当前高级节点在 palette 中禁用。
- [ ] Platform Node：原生 SQLite adapter 评估、DB schema upgrade runner、备份/损坏恢复和多进程文件锁。
- [ ] Platform Node：Agent interactive session 的稳定 SDK API；当前 Desktop 仅暴露平台诊断/请求响应能力。
- [ ] Web/Browser embed 需要时新增 `platform-web`，不要把浏览器适配塞入 `platform-node`。

## 8. P1：测试与发布

- [ ] 将 Memory/SQLite Repository、ExecutionStore、NodeExecutor、WorkflowExtension、ExecutionExtension 测试整理为可复用 contract suites 并由 `@any-harness/testing` 导出。
- [ ] 增加 Workflow compiler golden、execution event trace、restart/crash、cancel race、duplicate completion 和 external effect replay 测试。
- [ ] 增加 SDK + Memory/Fake、SDK + SQLite/Shell、SDK + SQLite/Agent 的矩阵回归。
- [ ] 在 CI 可选运行 `RUN_CODEX_E2E=1` 的真实 Codex App Server 测试；默认单元测试不访问外部服务。
- [ ] 增加 package export、`npm pack`、license、dependency direction、OSS 禁止 import Pro 的静态检查。
- [ ] 验证 Electron Forge 的 macOS/Windows package/make、签名、notarization、WASM resource 和 workspace package pruning。
- [ ] 确定 OSS license 后增加每个公开包的 LICENSE/NOTICE 和 provenance/SBOM。

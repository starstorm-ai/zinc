# `@any-harness/desktop`

> 状态：Electron Desktop 基线已实现。本文描述 Main/Preload/Renderer 边界；编辑器交互见 [desktop-ui.md](./desktop-ui.md)，打包发布见 [packaging.md](../guides/packaging.md)。

## 1. 定位

Desktop 是产品宿主和 Node.js Composition Root。它负责：

- Electron 生命周期、Window、session security 与打包；
- 调用 `createNodeHarness()` 创建本地后端；
- 将 `HarnessClient` 与少量平台诊断映射为 IPC；
- Project Catalog 与 `.workflow.json` 文件同步；
- Workflow 编辑和 Execution/Agent/Shell UI。

Desktop 不是可复用领域包。其他 App 不应依赖 Desktop；共享业务能力下沉到 SDK/领域包/`platform-node`。

## 2. 进程边界

```mermaid
flowchart LR
  R["Renderer: React"] -->|window.anyHarness| P["Preload: allowlist"]
  P -->|ipcRenderer.invoke/on| M["Main: validated IPC"]
  M --> HC["HarnessClient"]
  M --> PS["ProjectWorkspaceService"]
  HC --> PN["createNodeHarness / platform-node"]
```

### Main

- 唯一可以访问 Electron、Node.js、文件系统和 `platform-node` 的进程。
- 初始化 Harness、Project Service 和 event forwarding。
- 用 Zod 校验所有 invoke 参数，并检查 IPC sender URL。
- 执行目录选择等桌面能力。
- App 退出时先取消订阅，再 `harness.close()`。

### Preload

- `contextBridge.exposeInMainWorld("anyHarness", api)` 暴露固定方法。
- 不提供通用 `invoke(channel, payload)`。
- 每个 event subscription 返回 unsubscribe。

### Renderer

- 只通过 `window.anyHarness` 访问后端。
- 不直接访问 Node.js、SQLite、Shell、Agent Connector 或 Workflow 文件。
- 负责 working copy、selection、presentation 和 interaction state。

## 3. 当前依赖与目标边界

当前 Desktop package 依赖：

```text
desktop → platform-node
desktop → sdk
desktop → workflow / execution-engine / node-schema（Renderer 与 IPC 类型）
```

长期目标是 Renderer 只消费 SDK API DTO 与 Desktop IPC types；当前仍直接使用部分 Domain Record/Graph/Snapshot 类型，这是 SDK DTO 尚未完全解耦的已知限制。

商业构建未来由独立 Composition Root 静态引入 Pro 包；OSS Desktop 不能安装、import 或动态探测私有源码。不要在通用 Main/Renderer 中散布 `isPro` 分支。

## 4. Composition 与生命周期

当前启动流程：

```mermaid
sequenceDiagram
  participant E as Electron App
  participant M as Main
  participant N as createNodeHarness
  participant P as ProjectWorkspaceService
  participant W as BrowserWindow

  E->>M: app.whenReady
  M->>M: configure session security
  M->>N: dataDir + workspaceRoot + WASM path
  N-->>M: NodeHarness
  M->>P: initialize project registry/files
  M->>M: subscribe Harness events
  M->>W: create secure window
```

关键行为：

- 单实例锁阻止重复 App 实例。
- `createWindow()` 复用幂等的 service initialization promise。
- packaged app 从 `process.resourcesPath/sql-wasm.wasm` 加载 SQL.js WASM。
- 初始化错误通过安全错误框展示并退出，不以半初始化 Harness 继续。
- `before-quit` 阻止第一次退出，等待 Harness 资源关闭后再次退出。
- `ANY_HARNESS_SMOKE_TEST=1` 用于 packaged launch smoke。

未来 Pro 初始化应在 `createNodeHarness()` 之前完成 entitlement/extension 验证；Extension SPI 尚未实现时不增加伪装的商业装配代码。

## 5. IPC 契约

当前 channel 按能力分组：

| 分组 | 能力 |
| --- | --- |
| `workflows:*` | list/get/update node/edge/graph、rename、duplicate、archive、delete、validate |
| `projects:*` | list/add/refresh/create workflow/select directory |
| `executions:*` | start/list/get/retry/resume/cancel/resolve wait |
| `agents:*` | detect、resolve server request |
| `system:*` | 受控目录选择 |

事件：

- `executions:event`：canonical execution event。
- `executions:updated`：run changed signal，Renderer 随后重新查询 snapshot。

当前 `safeHandle()` 已实现：

- sender 必须是当前可信 renderer URL/file；
- raw args 通过每个 channel 的 Zod schema；
- 非法调用返回稳定 `UNAUTHORIZED` 或 `BAD_REQUEST` code。

仍需补齐：

- request 与 response 的共享 runtime schema；
- SDK `ApiError` 的统一序列化/脱敏；
- Preload API 自动化 contract snapshot；
- Renderer 中 `unknown` 返回值的消除。

IPC 是远程边界，不能直接透传 `HarnessClient[methodName](...args)`，也不能接受 Renderer 任意绝对路径。

## 6. Project Workspace

`ProjectWorkspaceService` 是 Desktop 产品 Adapter，不属于 Workflow Domain：

- Registry 保存 `id/name/path/timestamps` 到 user-data 下的 `projects-v1.json`。
- 每个 Project 的 Workflow 文件位于 `{project}/workflows/*.workflow.json`。
- 初始化时创建默认 Project，并把未分配 Workflow 归入第一个 Project。
- refresh 扫描文件、解析 Document，通过 `WorkflowApi.importProjectDocument` 导入。
- persist 通过 SDK export 获得 Document，临时文件写入后 rename，并维护 project/file metadata。
- 删除 Workflow 只在文件属于受管 `workflows` 目录时删除对应文件。
- 文件名经过跨平台非法字符清洗，并处理同名冲突。
- 文件写操作通过 service 内队列串行化。

当前缺少 watcher、content hash、外部并发修改合并、orphan temp recovery 和跨进程 file lock，见 roadmap。

Project Catalog 不保存 Execution truth，也不能把窗口偏好写进 Workflow Document。

## 7. 安全基线

当前 BrowserWindow：

```text
contextIsolation: true
nodeIntegration: false
sandbox: true
```

同时：

- `app.enableSandbox()`。
- 默认拒绝 session permission check/request。
- 拒绝所有新窗口。
- 阻止导航到非可信 Renderer URL。
- 开发态只信任配置的 Vite origin，生产态只信任精确 renderer file。
- 目录选择由 Main dialog 返回，不允许 Renderer 自报任意授权路径。

后续安全工作：CSP 自动验证、依赖审计、外部 URL allowlist（出现相关功能时）、IPC response schema、secret redaction 和 Electron fuses/packaged regression。

## 8. Renderer 数据原则

Renderer 状态分为：

| 类型 | 内容 |
| --- | --- |
| 远端事实投影 | Workflow record、run list、execution snapshot、agent detection |
| 编辑 working copy | graph、Inspector baseline、validation |
| UI 状态 | selection、view mode、panel size、save/start/stop state |

规则：

- 保存携带 `expectedRevision`，冲突不能静默覆盖。
- Execution event 不是最终 aggregate；收到 updated signal 后重新 Query snapshot。
- UI 不根据错误 message 做控制判断。
- Canvas 与 Cards 共用 graph/selection，不形成两种 Document。
- Pro UI 最终根据 capability contribution 注册；后端仍做真正授权。

详细交互和拆分方向见 [desktop-ui.md](./desktop-ui.md)。

## 9. 当前代码位置

```text
apps/desktop/src/
  main/
    main.ts
    projects/project-workspace-service.ts
  preload/preload.ts
  renderer/
    main.tsx
    node-inspector-v03.tsx
    workflow-card-composer.tsx
    node-interaction-model.ts
    agent-chat-timeline.tsx
    ...
  shared/project.ts
```

当前 `main/main.ts` 同时承担 composition、IPC 注册和 Window 生命周期，`renderer/main.tsx` 同时承担多个 UI feature。后续按职责拆文件即可，不增加新的 npm 包。

建议目标目录：

```text
main/{composition,ipc,projects,windows,lifecycle}/
renderer/{app,workflow-editor,inspector,interaction,execution-projection}/
shared/{ipc-contract,desktop-types}/
```

这是内部代码组织目标，不是新的发布边界。

## 10. 测试策略

### 当前基线

- Project Workspace 初始化、文件 round-trip、rename/delete 与 issue 收集。
- Renderer card tree、timeline、interaction projection 和 inspector value pure functions。
- Main 可通过 smoke 环境启动 packaged app。
- 默认全仓 TypeScript/Vitest/build 回归。

### 必须补齐

- Preload allowlist snapshot。
- 每个 IPC request/response contract。
- Fake `HarnessClient` 驱动 Main handlers。
- subscribe/unsubscribe、Window teardown 和 close race。
- revision conflict UI、文件 watcher/conflict。
- Electron 黑盒 edit → save → run → cancel E2E。
- OSS ASAR 不包含 Pro 或源码 workspace symlink。

## 11. 打包边界

Forge 只打包构建产物和运行依赖。npm workspace symlink 在 `packageAfterPrune` 中物化为 package manifest + `dist`，避免 ASAR 依赖仓库 `packages/oss` 路径。

SQL.js WASM 作为 extra resource；公开发行需要原生平台签名/notarization。完整操作见 [packaging.md](../guides/packaging.md)。

## 12. 验收标准

- Renderer 无 Node integration，只能访问 Preload allowlist。
- 每个入站 IPC 都验证 sender 与 payload。
- Main 只通过 `HarnessClient` 进入 Workflow/Execution 主链路。
- Project 文件同步不绕过 Workflow API 修改领域数据。
- OSS Desktop 不包含或 import Pro。
- App 关闭后无数据库、Agent session、MCP listener 或 Shell 子进程泄漏。
- 打包产物可以脱离源码工作区启动并完成基础 Workflow。

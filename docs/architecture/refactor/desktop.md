# `@any-harness/desktop` 应用包设计

日期：2026-08-03

状态：已完成 Desktop 迁移基线；产品增强项见 [`todo.md`](./todo.md)。

## 1. 定位

`desktop` 是 Electron 产品宿主和桌面端 Composition Root。它负责把开源能力、Node.js 平台实现和可选 Pro 扩展组装成最终桌面产品。

它不是领域包，不向其他应用提供 Workflow 或 Execution API。可复用能力必须下沉到 `sdk`、领域包或 `platform-node`。

## 2. 依赖

```text
desktop → sdk
desktop → platform-node
desktop → workflow-pro             # 商业构建可选
desktop → execution-engine-pro     # 商业构建可选
desktop → entitlements             # 商业构建可选
```

Renderer 只依赖 `sdk/api` 的 DTO、事件和客户端接口，不直接依赖 `platform-node`、数据库或 Engine。

```text
Renderer
  → typed IPC client
  → Electron Preload
  → Main IPC adapter
  → HarnessClient
  → sdk use cases
```

## 3. 核心职责

- Electron App、Window、菜单、系统托盘和应用生命周期。
- Main/Preload/Renderer 安全边界。
- 使用 `createNodeHarness()` 创建本地 Harness。
- 将 `HarnessClient` 映射为类型化 IPC API。
- 桌面产品级 Project Catalog 和最近项目。
- 文件选择、系统通知、外部链接等桌面能力。
- Workflow 编辑器、运行监控和 Agent 交互 UI。
- Pro entitlement 初始化和扩展注入。
- 安装、升级、数据目录和应用打包。

## 4. 禁止职责

- 在 Main 或 Renderer 中实现 Workflow 领域规则。
- Renderer 直接访问 SQLite、文件系统、Shell 或 Agent Connector。
- 通过 IPC 透传任意方法名或任意文件路径。
- 复制 `node-schema` 中的节点定义、默认值和校验规则。
- 在 OSS 代码路径中散布 `if (isPro)`。
- 把 Project Catalog、窗口状态等桌面产品数据写进 WorkflowDocument。
- 将 `nodeIntegration` 暴露给 Renderer。

## 5. 目录设计

```text
apps/desktop/
├── src/
│   ├── main/
│   │   ├── composition/
│   │   │   ├── create-desktop-harness.ts
│   │   │   ├── create-commercial-extensions.ts
│   │   │   └── paths.ts
│   │   ├── ipc/
│   │   │   ├── register-handlers.ts
│   │   │   ├── workflow-handlers.ts
│   │   │   ├── execution-handlers.ts
│   │   │   └── desktop-handlers.ts
│   │   ├── projects/
│   │   │   ├── project-catalog.ts
│   │   │   └── recent-projects.ts
│   │   ├── windows/
│   │   ├── lifecycle/
│   │   └── main.ts
│   ├── preload/
│   │   ├── desktop-api.ts
│   │   └── preload.ts
│   ├── renderer/
│   │   ├── app/
│   │   ├── features/
│   │   │   ├── projects/
│   │   │   ├── workflow-editor/
│   │   │   ├── execution-monitor/
│   │   │   └── agent-session/
│   │   ├── node-ui/
│   │   │   ├── contribution.ts
│   │   │   ├── registry.ts
│   │   │   └── builtins/
│   │   ├── components/
│   │   └── main.tsx
│   └── shared/
│       ├── ipc-contract.ts
│       └── desktop-types.ts
├── test/
│   ├── ipc/
│   ├── renderer/
│   └── e2e/
└── package.json
```

`shared` 只允许包含 Electron 边界类型；领域 DTO 直接从 `@any-harness/sdk/api` 导入。

## 6. Composition Root

桌面应用是决定实际能力集合的唯一位置：

```ts
export async function createDesktopHarness(
  options: DesktopHarnessOptions,
): Promise<HarnessClient> {
  const extensions = options.commercial
    ? await createCommercialExtensions(options.licenseSource)
    : [];

  return createNodeHarness({
    dataDir: options.dataDir,
    workspaceRoot: options.workspaceRoot,
    workflowExtensions: extensions.workflow,
    executionExtensions: extensions.execution,
  });
}
```

约束：

- OSS 构建不安装、不 import Pro 包。
- 商业构建由独立入口或 build condition 静态引入 Pro 包。
- SDK 和领域包不知道当前宿主是否为 Desktop。
- App 退出时只调用 Harness 的公开 `close()`，不逐个操纵内部服务。

## 7. IPC 契约

IPC 是远程边界，按 API 对待，而不是进程内函数透传。

```ts
export interface DesktopHarnessApi {
  workflows: WorkflowApi;
  executions: ExecutionApi;
  nodes: NodeCatalogApi;
  capabilities: CapabilityApi;
}
```

要求：

- 每个 channel 明确 request/response 类型。
- Main 对所有输入做 runtime validation。
- 错误映射为 SDK 的稳定 `ApiError`，不传递 Error stack。
- 长时间执行返回 `executionId`，事件通过可取消订阅传送。
- Preload 只暴露最小白名单 API。
- 所有订阅都有 unsubscribe，并在 Window 销毁时清理。
- 文件操作只接收经 Main 授权的 Project/Artifact 标识，不接受 Renderer 任意绝对路径。

## 8. Renderer 数据设计

Renderer 状态分为三类：

```text
远端领域状态    Workflow、Execution、Capability，由 SDK Query/Event 驱动
编辑草稿状态    未保存的画布、Inspector 输入、选择和撤销栈
纯 UI 状态      面板宽度、主题、弹窗、viewport
```

规则：

- 保存使用 `expectedRevision`，冲突进入显式合并流程。
- 不把执行 Event 当作最终聚合状态；断线后重新查询 snapshot 再续订。
- 编辑器操作先形成 Workflow Command/Patch，再提交 SDK。
- UI 不根据错误文案判断行为，只使用稳定错误码。
- Capability 控制功能入口和文案，真正授权仍由 SDK/Pro 层执行。

## 9. Node UI 扩展

节点 Schema 与节点 UI 分离。`node-schema` 描述可执行结构，Desktop 自己维护 UI contribution：

```ts
export interface NodeUiContribution {
  kind: NodeKind;
  icon: React.ComponentType;
  renderCard(props: NodeCardProps): React.ReactNode;
  renderInspector(props: NodeInspectorProps): React.ReactNode;
}
```

Registry 要求：

- 以 `NodeKind` 精确注册。
- 未注册节点使用通用 JSON Schema Inspector。
- Pro 节点 UI 由商业 Desktop 入口注册，不放入 OSS `node-schema`。
- UI contribution 不持有 Repository 或 Engine 引用。

## 10. Project Catalog

Project Catalog 是桌面产品概念，保存：

- Project ID、显示名称和 canonical workspace path。
- 最近打开时间。
- 当前 Workflow 文件位置。
- Desktop 窗口和用户偏好引用。

它不保存 Workflow 内容和 Execution 真相。Project 删除默认只移除 Catalog 记录，不删除用户目录。

## 11. 安全边界

- `contextIsolation: true`。
- `nodeIntegration: false`。
- 启用 Sandbox；如存在平台限制，记录逐项例外。
- 导航、Popup、外部 URL 采用 allowlist。
- Content Security Policy 禁止未授权脚本来源。
- Renderer 永远不获得 Shell、FS、Environment 原始访问能力。
- Main 验证 Workspace Root、Artifact Path 和外部链接协议。
- Token、License、MCP capability 不进入 Renderer store 或普通日志。

## 12. 生命周期

```text
app ready
→ resolve product paths
→ load project catalog
→ validate entitlements（商业构建）
→ create Desktop Harness
→ register IPC
→ create Window
→ recover/query active executions

app quit
→ reject new IPC commands
→ remove subscriptions
→ close Harness
→ close windows/resources
```

启动失败要展示可诊断的安全错误页；不能以半初始化 Harness 继续运行。

## 13. 当前代码迁移

| 当前代码 | 目标位置 |
|---|---|
| `src/main/main.ts` | `apps/desktop/src/main/main.ts` + `composition` + `ipc` |
| `src/main/preload.ts` | `apps/desktop/src/preload` |
| `src/renderer/main.tsx` | `apps/desktop/src/renderer/app` |
| `src/renderer/workflow-*` | `features/workflow-editor` + `node-ui` |
| `src/renderer/node-*`、`inspector-*` | `features/workflow-editor` + `node-ui/builtins` |
| `src/renderer/agent-*` | `features/agent-session` |
| `src/main/projects/project-workspace-service.ts` 中产品目录部分 | `main/projects/project-catalog.ts` |
| 当前 Main 中 Workflow/Run/Agent 初始化 | `createDesktopHarness()`，实际实现下沉到 SDK/platform-node |

## 14. 测试设计

### 单元测试

- Project Catalog 路径、最近项目和异常恢复。
- Node UI Registry 重复/缺失 contribution。
- Renderer reducer、草稿和 revision conflict。
- IPC 错误和 Event 映射。

### 契约测试

- Preload 暴露面 snapshot。
- 每个 IPC request/response runtime schema。
- Fake `HarnessClient` 驱动全部 handler。
- Event subscribe/unsubscribe 和 Window teardown。

### 集成与 E2E

- 使用 `@any-harness/testing` 的 conformance fixture。
- 打开项目、编辑、保存、运行、取消和恢复。
- OSS Desktop 中所有 Pro capability 均不可用且无 Pro import。
- 商业 Desktop 在 entitlement 变化后正确启停 capability。
- 打包产物启动 smoke test 和 Renderer 安全配置检查。

## 15. 重构顺序

1. 定义 SDK API 和 Desktop IPC 契约。
2. 将 Main 中现有 Service 包装成临时 `HarnessClient` Adapter。
3. 拆出 Preload 白名单和类型化 Renderer Client。
4. 将 Renderer 调用全部切到 Client。
5. 把领域逻辑迁往 OSS 包，把 Node 具体实现迁往 platform-node。
6. 拆分 Project Catalog 与 WorkflowRepository。
7. 建立 Node UI Contribution Registry。
8. 将 Pro 组装集中到商业 Composition Root。
9. 增加 Electron E2E 和打包 smoke test。
10. 删除旧 IPC 和 Main Service 直连路径。

## 16. 验收标准

- Renderer 只通过类型化 Preload API 访问后端能力。
- Desktop 不实现 Workflow/Execution 领域规则。
- 同一套 SDK conformance tests 能用于 Desktop IPC Adapter。
- OSS Desktop 构建产物不包含三个 Pro 包。
- Electron 安全基线自动测试通过。
- App 关闭后没有开放数据库、Agent session 或子进程。

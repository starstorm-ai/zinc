# Desktop Workflow UI

> 状态：当前实现与交互边界说明。本文描述 Electron Renderer；主进程与 IPC 架构见 [desktop.md](./desktop.md)，Workflow 数据与执行语义见 [dataflow.md](./dataflow.md)，表达式能力见 [expressions.md](../guides/expressions.md)。

## 1. 产品目标

Workflow UI 面向两类用户：

- 普通用户：通过节点、表单、连线和直接输入构建自动化，不需要理解 JSON Pointer 或 Execution internals。
- 高级用户：配置 Schema、Binding、表达式、Agent skills/MCP、权限、超时和运行诊断。

两类用户编辑同一份 `schemaVersion: 1` Workflow Document；UI 通过 Simple/Advanced 渐进披露复杂度，不维护两套数据模型。

当前最重要的交互约束：

- Workflow 没有独立 Start 节点。
- 只能从用户主动输入的 Agent 或 Shell 节点启动。
- 节点的 Input Mapping 归目标节点所有，Edge 只表达控制流。
- 编辑态和运行态共用同一画布/卡片结构。
- UI 不自行解释执行语义；校验、编译和调度由 SDK/Platform 提供。

## 2. 当前页面结构

```mermaid
flowchart TB
  TOP["Top bar: view mode / save"]
  NAV["Project and Workflow navigation"]
  subgraph EDITOR["Workflow editor"]
    VIEW["Canvas view or Cards view"]
    INS["Selection Inspector"]
    CONTROL["Execution control bar"]
    INTERACT["Agent chat or Shell terminal"]
  end
  TOP --> EDITOR
  NAV --> EDITOR
  VIEW --> INS
  VIEW --> CONTROL --> INTERACT
```

当前已经实现：

- Project/Workflow 导航、创建与删除。
- Canvas 和 Cards 两种 Workflow 视图。
- 节点创建、删除、选择、移动和 Edge 编辑。
- Workflow、Node、Edge 三类 Inspector。
- Draft 500 ms 自动保存、显式 Save、revision 冲突由 Application 层处理。
- Workflow 校验。
- 从 Agent/Shell 输入创建 run；选中无需手工输入的 Agent/Shell 时也可从控制栏启动。
- Workflow 与交互区之间的 Fluent UI 控制栏：Start/Continue、Pause、Stop、Restart、Step 和选中节点 Retry。
- Pause 使用安全边界，Step 执行整个 ready frontier；Restart 无确认窗口，保留原入口输入并复用 source Run 中各 Agent 节点的 thread。只有节点聊天区的 Clear 会让对应旧 thread 在后续 Restart 中失效。
- Agent message/tool/MCP timeline 与 Shell transcript 投影。
- Fluent UI v9 主题与基础响应式布局。

Parallel、Join、Approval 目前在节点库中显示但禁用；其开放条件见 [roadmap.md](../roadmap.md)。不要把禁用的编辑器表单误写成已可用产品能力。

## 3. Renderer 边界

Renderer 只能通过 preload 暴露的 `window.anyHarness` typed API 调用主进程，不能：

- 直接 import Node.js `fs`、SQLite 或 `@any-harness/platform-node` 内部模块；
- 直接读写 `.workflow.json`；
- 自行启动 Agent/Shell 进程；
- 复制 Compiler 或 Execution Coordinator 的业务规则；
- 信任任意 IPC channel 或任意 payload。

```mermaid
flowchart LR
  UI["React Renderer"] -->|window.anyHarness| PRE["Preload bridge"]
  PRE -->|allowlisted IPC + validation| MAIN["Electron Main"]
  MAIN --> SDK["SDK / Platform application facade"]
  SDK --> STORE["Filesystem + SQLite adapters"]
  SDK --> ENG["Execution engine + executors"]
```

Renderer 的本地状态是 UI working copy，不是领域事实来源。持久化后的 Workflow record、validation result 与 execution snapshot 都由 IPC 返回值更新。

## 4. UI 状态模型

`App` 当前维护五类状态：

| 状态 | 示例 | 来源 |
| --- | --- | --- |
| 导航 | projects、workflows、selected IDs | SDK/API |
| Draft working copy | editable graph | Workflow Document 转换 |
| Selection | node、edge 或 workflow | Renderer |
| Execution projection | runs、selected run、snapshot | Execution query/event |
| View state | Canvas/Cards、面板高度、save state | Renderer/localStorage |

Selection 决定 Inspector 内容：

```mermaid
stateDiagram-v2
  [*] --> WorkflowSelected
  WorkflowSelected --> NodeSelected: select node
  WorkflowSelected --> EdgeSelected: select edge
  NodeSelected --> EdgeSelected: select edge
  EdgeSelected --> NodeSelected: select node
  NodeSelected --> WorkflowSelected: select empty area
  EdgeSelected --> WorkflowSelected: select empty area
```

| Selection | Inspector | Interaction panel |
| --- | --- | --- |
| Workflow/empty area | Metadata、counts、validation | 入口提示 |
| Node | Node config、I/O、bindings | Agent chat / Shell terminal / 提示 |
| Edge | Outlet、删除 | 入口提示 |

不需要为简单表单引入全局状态库。若后续拆分 `main.tsx`，优先按 feature/use-case 提取 hooks，而不是让所有字段进入一个巨型 store。

## 5. 编辑与保存

### 5.1 Working Copy

从 `WorkflowRecord.document` 构建 `EditableWorkflowGraph`，Canvas/Cards 与 Inspector 编辑同一个 working copy。UI 坐标属于表现数据，可以保存在 Document 中，但不能影响 Compiler 语义。

### 5.2 保存策略

```mermaid
sequenceDiagram
  participant U as User
  participant R as Renderer
  participant A as Application API
  participant S as Workflow Store

  U->>R: edit graph
  R->>R: update working copy
  R->>A: updateWorkflowDraft(id, revision, graph)
  A->>S: optimistic write
  S-->>A: new WorkflowRecord + revision
  A-->>R: authoritative record
```

- 自动保存 debounce 为当前 UI 策略，不是 Workflow 领域规则。
- 每次写入携带已知 revision；冲突不能静默覆盖。
- Inspector 的 Apply 触发显式保存并更新 reset baseline。
- Reset 只恢复当前 selection 的 baseline，不回滚无关对象。
- Run 前先保存 Draft，再由 `createAndStartRun` 校验并启动。

后续若增加 Undo/Redo，应基于 UI command/history，不得绕开 revision 机制。

## 6. Workflow 视图

### 6.1 Canvas

Canvas 使用 React Flow，支持：

- 节点定位、选择、删除；
- source outlet 到 target 的连接；
- Agent/Shell 的 `success`、`failure`；
- If 的 `true`、`false`；
- Loop 的 `body`、`done`；
- run status 与 active edge 投影。

Canvas Node 保持紧凑，只显示 persona、类型摘要、状态与 outlet。详细配置始终在 Inspector 中，避免节点卡片变成嵌套表单。

### 6.2 Cards

Cards view 把同一 graph 投影成按 outlet 分组的树/森林，适合线性或轻分支流程。它不是另一种 Workflow 模型：

- 节点、Edge 与选择状态和 Canvas 共用。
- 在 outlet 下创建节点时，仍写入标准 node + edge。
- 对无法完整树化的结构必须保持确定性展示，不能修改 graph 以适应 UI。

`buildCardForest`、persona metadata 和 status 计算是纯函数，应保持单元测试。

## 7. Inspector 设计

### 7.1 渐进披露

Simple 显示完成常用配置所需的表单；Advanced 在同一 Section 展开 Schema、原始配置和表达式。切换模式不能丢字段或生成另一份 Document。

UI 文案与底层概念映射：

| UI | Contract |
| --- | --- |
| Input parameters | `io.inputSchema` + `io.bindings` |
| Data source | `BindingValue` |
| Previous step | upstream execution output |
| Shared data | state snapshot |
| Formula | JavaScript expression |
| Output parameters | `io.outputSchema` |
| Success/Failure | outlet |

### 7.2 Node Inspector

目标节点拥有输入配置。每个 input field 选择 literal、source、expression 等 binding；Edge Inspector 不提供字段 mapping。

节点专属配置：

- Agent：profile、permissions、prompt/cwd/systemPrompt/skills/mcp binding、result mode/output schema。
- Shell：shell、command/input binding、cwd/env、success policy、permissions、固定 output schema。
- If：input parameters 与 boolean expression。
- Loop：input parameters、condition、max iterations。
- Parallel/Join/Approval：当前仅保留 Schema 与编辑器占位，节点库未开放。

Inspector 可显示上一次 execution output preview，但 preview 只是辅助信息，不能反写到 Binding 或成为编译依据。

### 7.3 Workflow 和 Edge Inspector

- Workflow Inspector：name、description、project file、node/edge count 和 validation。
- Edge Inspector：outlet 与删除。
- Outlet 合法性最终由 Workflow Compiler 校验；UI 可以缩小候选范围，但不能成为唯一防线。

## 8. 从节点启动执行

Agent/Shell 是用户交互入口：

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Interaction Panel
  participant API as Desktop API
  participant EX as Execution

  U->>UI: send prompt / command
  UI->>API: save draft
  UI->>API: createAndStartRun(workflowId, startNodeId, payload)
  API->>EX: compile + create + start
  EX-->>UI: run identity
  EX-->>UI: execution events / updated signal
  UI->>API: getRunGraph(runId)
  UI->>UI: project status, chat, transcript
```

规则：

- `startNodeId` 必须是 Agent 或 Shell。
- Agent 发送内容覆盖本次 `/prompt`；其他 literal/default input 作为 initial payload。
- Shell 输入作为本次 `commandLine`；空输入沿用配置。
- 同一 UI 同时只发起一个 start 请求，避免双击产生重复 run。
- 活动 run 中禁用输入；Stop 与其他 Run 控制集中在 Workflow/交互区之间的控制栏，canceling 状态必须可见。
- 控制栏 Start 只作用于当前选中的 Agent/Shell；需要手工 prompt/commandLine 或存在未发送草稿时禁用。
- 终态 run 中未执行的 pending 节点投影为 `skipped`，避免误导。

## 9. Execution Projection

Renderer 只从 `ExecutionSnapshot` 与 `ExecutionEvent[]` 构建视图：

- Node status 来自 `nodeSummaries`。
- Agent 输入来自 attempt 的 Input Packet，后续 message/tool/MCP 来自 canonical events。
- Shell command 与 cwd 来自 Input Packet，stdout/stderr 来自事件流。
- UI 按 sequence 稳定排序，并按 Provider item/turn 聚合 Agent timeline。
- 选择的 run 不属于当前 Workflow 时不得投影到当前画布。

投影函数应保持纯函数、容忍未知事件类型，并使用稳定 ID，避免刷新 snapshot 后 React 列表抖动。

## 10. 视觉与可访问性

当前基于 Fluent UI React v9 `webLightTheme`：

- 中性色承担主要布局；品牌色用于主操作、选择和焦点。
- success、danger、warning、informative token 只表达语义状态。
- 使用 Fluent spacing、radius、stroke、shadow 和 System Icons。
- 表达式、JSON、Shell 输出使用 monospace；产品正文使用主题字体。
- Canvas、Inspector 和交互区通过边框与 surface 层级分组，避免嵌套浮动 Card。
- 所有图标按钮必须有可访问 label/tooltip。
- 面板 resize handle 必须支持键盘、ARIA min/max/current value。
- 运行状态不能只用颜色表达，必须同时展示文字或图标状态。

视觉 token 的事实来源是 Fluent theme 与 [styles.css](../../apps/desktop/src/renderer/styles.css)，不再维护一份容易漂移的静态 token 文档。

## 11. 错误展示

错误按作用域就近展示：

- 保存错误：toast + save state。
- Workflow validation：Workflow Inspector。
- start/cancel/runtime 错误：当前 Agent/Shell interaction panel。
- 节点配置错误：对应 Inspector field/section。
- fatal bootstrap/IPC 错误：页面级 error boundary（当前仍需补齐，见 roadmap）。

错误信息应优先显示稳定 code 对应的用户文案，并保留 diagnostic detail；不要直接把任意 Provider stderr 当成主要错误。

## 12. 测试策略

当前及后续测试按层次组织：

| 层次 | 内容 |
| --- | --- |
| Pure unit | card forest、metadata、status、timeline、transcript、field value conversion |
| Component | Inspector field、Agent timeline、interaction disabled/stop 状态 |
| IPC contract | preload allowlist、payload/result validation、错误归一化 |
| Integration | edit → save → validate；node input → start → snapshot → projection；cancel |
| Packaged smoke | ASAR 内依赖完整、应用可启动、基础 Workflow 可运行 |

关键回归场景：

- revision conflict 不覆盖别的编辑。
- Canvas/Cards 切换不改变 Workflow 语义。
- start request 双击只产生一个 run。
- Agent 简单 prompt 与 Shell command 可以从所选节点直接运行。
- 上游失败后未执行节点显示 skipped，失败详情可定位。
- Agent tool/MCP 事件和 Shell stdout/stderr 顺序稳定。
- packaged app 不依赖仓库内 workspace symlink。

## 13. 代码位置与拆分方向

```text
apps/desktop/src/renderer/
  main.tsx                         # 当前 composition root 与主要 use cases
  node-inspector-v03.tsx           # Node Inspector（文件名后续可去版本号）
  inspector-components.tsx
  inspector-values.ts
  workflow-card-composer.tsx
  workflow-node-visuals.tsx
  node-interaction-model.ts
  agent-chat-timeline.tsx
  agent-timeline.ts
  styles.css
```

`main.tsx` 当前职责偏多。后续在不引入额外 npm 包的前提下，优先按 feature 目录拆分：

```text
renderer/
  app/
  workflow-editor/
  inspector/
  interaction/
  execution-projection/
  shared-ui/
```

拆分原则：

- 纯转换函数与 React component 分离。
- IPC 调用封装为 feature hooks/use cases，不散落到 presentational component。
- Canvas/Cards 共用 selection、commands 与 graph model。
- 不新增 `ui-core` npm 包；只有多个 App 真正复用且 API 稳定后才考虑抽包。
- 文件名中的 `v03` 是遗留命名，移除时只做内部重命名，不引入 Schema 兼容层。

## 14. 后续能力

以下不是当前完成能力。用户功能由 [roadmap.md](../roadmap.md) 跟踪，内部实现事项由 [engineering-backlog.md](../engineering-backlog.md) 跟踪：

- Parallel、Join、Approval 的完整编辑和运行交互。
- 可定位到 Node/field 的结构化 validation issue list。
- Undo/Redo、版本历史和面向用户的 Import/Export 体验。
- 更完整的 keyboard-only 连线与窄屏 Sheet。
- Renderer error boundary 与自动化组件/桌面 E2E。
- 大型 event stream 的增量 projection 与虚拟化。
- Revision 冲突的 reload/diff/merge UI。
- 独立 Run Center、Trace 对比、Playback、Rerun 和 Fork 体验。

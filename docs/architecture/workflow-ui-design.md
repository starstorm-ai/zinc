# Workflow `0.3` UI 与 Inspector 设计

日期：2026-07-17

状态：核心界面已实现，并与 Workflow DSL `0.3` 同步。

关联架构：[`workflow-dataflow.md`](workflow-dataflow.md)。表达式 API：[`../expression-api.md`](../expression-api.md)。视觉规范：[`design.md`](../design.md)。本文只描述 Workflow `0.3` 的界面、交互和展示层，不重新定义运行时语义。

## 1. 产品目标

Workflow UI 面向两类用户：

- 普通用户：希望通过表单、选项和连线完成自动化，不需要理解 Schema、Binding、Token 或 JSON Pointer。
- 程序员：需要表达式、结构化输出、MCP、权限、State reducer、原始 JSON Schema 和执行诊断。

两类用户使用同一套 Workflow DSL。界面通过渐进披露控制复杂度，不维护“简单版 Workflow”和“专业版 Workflow”两种数据模型。

设计目标：

- 第一次使用时，只配置 Start、Agent Prompt 和连线就能运行。
- 新建 Agent 默认将 Start 输出的 `task` 作为 Prompt；用户可在 Task 区改成固定文本、模板或其他数据源。
- 复杂能力在需要时出现，不让所有节点默认展示十几个配置面板。
- 用户始终知道当前选中了什么、数据从哪里来、成功和失败会走向哪里。
- Run 在上游失败时，尚未执行的节点显示 `skipped`；点击 Agent 会显示阻止其运行的错误，不继续显示误导性的 `pending`。
- 编辑态和运行态保持同一画布位置，Run Trace 不抢占 Inspector。
- 所有节点使用一致的字段编辑、数据来源选择、校验和运行结果查看方式。

## 2. 基本原则

### 2.1 默认说人话

基础模式使用以下界面词汇：

| UI 文案 | 底层概念 |
|---|---|
| Fields | JSON Schema properties |
| Data source | Binding |
| Previous step | Source Execution Output |
| Shared data | State Snapshot channel |
| Formula | JavaScript expression |
| Result format | Agent business Output Schema |
| Success path | `success` outlet |
| Failure path | `failure` outlet |

基础模式不直接显示 `schemaHash`、`source.output`、`steps[id]`、`state.run`、`applyOn` 等技术字段。

### 2.2 渐进披露

Inspector 顶部提供 `Simple / Advanced` 分段控制，并记住每个用户的选择。

Advanced 不替换 Simple 页面，而是在相同 Section 中展开额外字段和技术详情；用户不需要在两个界面之间来回寻找同一个配置。

```mermaid
flowchart LR
    SIMPLE["Simple"] --> FORM["表单、字段选择、规则构建器"]
    ADVANCED["Advanced"] --> CODE["表达式、Schema、MCP、Reducer、技术路径"]
    FORM --> DSL["同一份 Workflow DSL"]
    CODE --> DSL
```

规则：

- Required 配置永远不隐藏。
- Advanced 配置即使隐藏，仍以简短摘要显示其生效状态。
- 切换模式不重置字段、不转换为另一种 DSL。
- JSON 编辑器只作为高级入口，不作为普通配置的默认方式。

### 2.3 目标节点拥有输入配置

用户选中目标节点，在该节点 Inspector 中决定每个字段来自哪里。Edge 只表示执行路径，不出现字段 Mapping UI。

### 2.4 画布保持安静

节点卡片只显示：图标、名称、节点类型、运行状态。卡片不展示 Input/Output 数据气泡、不折叠展开配置内容、不嵌套小卡片。

### 2.5 Atlassian 视觉语言

`design.md` 是 UI 的规范来源，本文不建立第二套颜色和组件风格。整体应呈现 Atlassian 类产品界面：中性、紧凑、清晰、低装饰性，颜色只承担品牌或语义信号。

核心规则：

- 外层应用和主要页面使用 `surface`，Canvas 是页面内唯一允许的轻微 sunken work well。
- 约 90% 界面使用中性色；品牌蓝只用于主要动作、选中和焦点。
- Success 使用 lime/green semantic tokens，Failure 使用 danger red，Waiting 使用 warning，技术信息使用 information blue 或 discovery purple。
- 所有间距遵循 8px rhythm；紧凑控件内部可以使用对应的半步 token，不手写任意间距。
- Product UI 使用 Atlassian Sans；表达式、路径、stdout/stderr 和 JSON 使用 Atlassian Mono。
- Input、Button、Select 使用 `radius-medium`；Node、Inspector、Toast 和 Popup 使用 `radius-large`；Modal 使用 `radius-xlarge`。
- 默认使用边框和留白分组。只有可移动 Node、Overlay Inspector、Run Control Toast、Popover 和 Modal 使用匹配的 elevation token。
- 不使用渐变、光晕、玻璃卡片、装饰性大阴影和嵌套 Card。
- 不使用 Unicode 字符充当图标；优先使用 Atlassian 风格图标，现有 Semi icon 必须保持统一的 16px 尺寸和 `currentColor`。

```mermaid
flowchart LR
    NEUTRAL["Neutral surface"] --> CONTENT["Primary content"]
    BRAND["Brand blue"] --> ACTION["Primary action / selection"]
    SUCCESS["Success token"] --> SUCCESS_UI["Success outlet / passed"]
    DANGER["Danger token"] --> FAILURE_UI["Failure outlet / failed"]
    WARNING["Warning token"] --> WAITING_UI["Waiting / needs attention"]
```

状态 Tag 使用 Atlassian lozenge 的紧凑形态，不把普通操作做成文字 Pill。按钮文案使用 sentence case 和明确动词，例如 `Validate workflow`、`Publish`、`Run`、`Stop run`。

## 3. 整体布局

保留当前产品已经建立的三部分布局：Canvas、右侧 Inspector、底部可拖拽 Run Trace。

```mermaid
flowchart TB
    TOP["Top bar: Workflow / Validate / Publish"]
    TOP --> BODY
    subgraph BODY["Workspace"]
        PALETTE["Node library"]
        CANVAS["Workflow canvas"]
        INSPECTOR["Inspector"]
    end
    BODY --> TRACE["Resizable Run Trace"]
```

### 3.1 Top Bar

从左到右：

- 产品标识与 Workflow 切换。
- Workflow 名称和 `Draft / Valid / Published` 状态。
- Undo、Redo。
- Validate。
- Publish。

Import、Export、版本历史放入更多菜单，不占据主操作区。

### 3.2 Canvas

- Canvas 是第一视觉中心。
- Node Library 使用紧凑 Dock，按 Start、Action、Logic、Utility 分组。
- MiniMap 和 Zoom Controls 保留在左下角。
- Run Control Toast 固定在 Canvas 底部中央，不随 Inspector 滚动。
- Inspector 浮在 Canvas 右侧，桌面宽度建议 `384-416px`。

### 3.3 Run Trace

- 默认高度稳定，切换 Canvas、Agent、Shell 或 Logic 节点时不改变高度。
- 支持鼠标和键盘向上、向下调整。
- 内容独立滚动，标题栏保持固定。
- 用户设置的高度持久化。

### 3.4 Run Control Toast

保留现有 Run Control Toast 的产品特征：它是 Canvas 上持续存在的紧凑运行控制，不是顶栏按钮，也不是自动消失的通知。

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Preparing: Run
    Preparing --> Running: Start input validated
    Running --> Waiting: Node needs input
    Waiting --> Running: Resume
    Running --> Succeeded: Run completed
    Running --> Failed: Unhandled failure
    Running --> Canceled: Stop run
    Succeeded --> Idle: Start another run
    Failed --> Idle: Start another run
    Canceled --> Idle: Start another run
```

视觉和布局：

- 使用 `surface-overlay`、1px neutral border、`radius-large` 和 `shadow-overlay`。
- 桌面居中悬浮在 Canvas 底部，建议宽度 `400-560px`，必须避开右侧 Inspector。
- 使用不透明或接近不透明的 overlay surface；不依赖 backdrop blur 制造玻璃效果。
- 内部采用单行 8px rhythm：状态、当前节点、主命令、次要命令。
- 每个状态保持相同最小高度，Loading、Running、Failed 切换不造成布局跳动。
- 窄屏变为左右保留 12-16px 的底部浮动条，命令可收进 More menu，但 Run/Stop 始终可见。

命令层级：

- Idle：`Run` 是唯一 primary action。
- Preparing：显示 spinner 和 `Preparing run`，允许 Cancel。
- Running：显示当前节点与 elapsed time；`Stop run` 使用 danger appearance，Step/Retry 仅在上下文允许时出现。
- Waiting：显示 warning lozenge 和 `Resume` primary action。
- Succeeded：显示 success lozenge 与 `Run again`，不大面积使用绿色背景。
- Failed：显示 danger lozenge、失败节点和 `Retry`；错误详情仍在 Trace，不把长错误塞进 Toast。

Run 按钮打开 Start Schema 生成的 Run Form。提交后 Modal 关闭，Toast 进入 Preparing/Running；Toast 本身不展开成复杂表单。

普通保存、发布成功等瞬时反馈使用 Atlassian Flag/Toast 语义，并与 Run Control Toast 分开。动态状态通过 `aria-live=polite` 宣布，真正阻断执行的错误才使用 assertive。

### 3.5 Surface 与 Elevation 分工

| 区域 | Surface | Elevation | 说明 |
|---|---|---|---|
| App / Top Bar | `surface` | Default | 通过 border 分隔，不加阴影 |
| Canvas | `surface` 或单层 `surface-sunken` well | Default | 只有细网格，不使用渐变 |
| Node | `surface` | Default；拖动时 Raised | 默认用 border，拖动时才强调深度 |
| Node Library | `surface-overlay` | Overlay | 紧凑浮动工具条 |
| Inspector | `surface-overlay` | Overlay | 单一浮动面板，内部 Section 平铺 |
| Run Control Toast | `surface-overlay` | Overlay | 保留现有底部悬浮感 |
| Run Trace | `surface` | Default | 通过 top border 与 Canvas 分隔 |
| Modal / SideSheet | `surface-overlay` | Overlay + blanket | Schema、Expression、Run Form |

同一区域不重复叠加 raised card。Inspector 内的 Inputs、Result、Permissions 使用 Section 和 divider，不再各自带阴影。

## 4. 选择模型

选择对象决定 Inspector 和 Run Trace 的内容：

```mermaid
stateDiagram-v2
    [*] --> WorkflowSelected
    WorkflowSelected --> NodeSelected: 点击节点
    NodeSelected --> EdgeSelected: 点击连线
    EdgeSelected --> NodeSelected: 点击节点
    NodeSelected --> WorkflowSelected: 点击空白 Canvas
    EdgeSelected --> WorkflowSelected: 点击空白 Canvas
```

| 当前选择 | Inspector | Run Trace |
|---|---|---|
| Canvas / Workflow | Workflow 设置 | 整体 Run Trace |
| Node | 当前节点配置 | 当前节点运行详情 |
| Edge | From、Outcome、To、删除 | 整体 Run Trace |
| 多个 Node | 对齐、删除等批量操作 | 整体 Run Trace |

Inspector 标题区始终显示图标、名称、类型和校验状态。关闭按钮等价于点击 Canvas 空白处。

## 5. 节点卡片与 Outlet

### 5.1 卡片内容

节点卡片固定结构：

```text
[Icon] Node name                         [Run status]
       Node type
```

不显示：

- Input/Output 数据预览。
- 配置字段摘要列表。
- JSON 内容。
- 可折叠正文。
- 多个状态气泡。

运行状态使用图标和短文本共同表达，不能只依赖颜色。

节点使用 neutral surface、1px border 和 `radius-large`。默认不使用彩色卡片背景；类型颜色只出现在 16px 图标或很小的 accent。Hover 使用 neutral hovered background，Selected 使用 2px brand border 和 selected background，Dragging 才使用 `shadow-raised`。这些状态不能改变卡片尺寸。

### 5.2 控制 Outlet

卡片左侧只有一个控制入口。右侧按节点类型显示控制出口：

| 节点 | UI 标签 | DSL outlet |
|---|---|---|
| Start | Continue | `default` |
| Agent / Shell | Success / Failure | `success / failure` |
| If | Yes / No | `true / false` |
| Loop | Repeat / Done | `body / done` |
| Approval | Approved / Rejected | `approved / rejected` |

Success 使用勾图标，Failure 使用叉图标。连接点不是圆角文字按钮；节点选中或鼠标靠近时显示标签 Tooltip，连线后在 Edge 起点附近显示短标签。

```mermaid
flowchart LR
    AGENT["Agent"] -->|"Success"| TEST["Run tests"]
    AGENT -->|"Failure"| FIX["Handle failure"]
    TEST -->|"Success"| REPORT["Create report"]
    TEST -->|"Failure"| FIX
```

Failure 未连接不是发布错误，但 Validate 显示 warning：该节点最终失败时将停止当前 branch 或 Run。

### 5.3 连线交互

- 从 Outlet 拖拽到目标节点入口完成连接。
- 从 Outlet 单击后再单击目标节点也可完成连接，兼容触控板和较小屏幕。
- 从 `success` 创建的 Edge 自动保存 `outlet=success`，不再要求用户进入 Edge Inspector 手填。
- Edge Inspector 只显示 From、Outcome、To 和 Delete。
- Parallel branch 可以在 Edge Inspector 修改 branch 名称，普通 Edge 不显示数据映射。

## 6. Inspector 通用结构

Inspector 不使用一层层嵌套卡片，而是使用全宽 Section、分隔线和可折叠的 Advanced 区域。

Inspector 使用 `surface-overlay + shadow-overlay + radius-large`。Header 固定，Body 独立滚动；滚动后用 border-on-scroll 表达层级，不额外增加粘性阴影。Section 使用 `space-300/400` 分隔，字段内部使用 `space-100/150`，保持 Atlassian 的 8px rhythm。

```text
Header: icon + name + validation        Simple | Advanced
----------------------------------------------------------
General
Inputs
Node behavior
Result
Shared data writes
Advanced settings
```

每个 Section 标题可以显示一行摘要，例如 `3 fields connected`、`Structured result: 4 fields`，但不显示实现术语。

### 6.1 General

基础模式：

- Name。
- Description，可选。
- Timeout，使用 `Default / Custom` 控制。
- Retry，使用 `No retry / Retry` 开关；开启后显示次数和间隔。

节点类型不可在创建后直接切换，避免悄悄丢失配置。需要替换时提供 `Replace node` 命令并展示影响预览。

### 6.2 Inputs

根据 Node Input Schema 生成字段列表。每个字段统一显示：

```text
Field name      Required badge
[Data source selector]
[Value editor or source picker]
Preview / inline error
```

数据来源选项：

- Enter a value。
- Previous step。
- Shared data。
- Formula，仅 Advanced。
- Use default，Schema 有 default 时出现。

### 6.3 Result

- 系统固定字段只读显示，不允许用户删除。
- 用户自定义字段使用 Field Builder 编辑。
- Basic 模式提供 `Text only / Structured data`。
- Advanced 模式提供原始 JSON Schema、examples 和 schema validation。

### 6.4 Shared Data Writes

基础模式名称为 `Save to shared data`，默认折叠。

- 选择目标 Shared Data 字段。
- 选择从当前 Result 的哪个字段保存。
- 选择 `On success / On failure`。

Advanced 才显示 reducer、expression 和 `applyOn` 的真实值。

## 7. 数据来源选择器

普通用户不直接书写 `source.output.risk`。点击数据来源后打开 Popover 或 SideSheet：

```mermaid
flowchart LR
    FIELD["Agent Input: Project"] --> PICKER["Choose data source"]
    PICKER --> PREVIOUS["Previous step"]
    PICKER --> SHARED["Shared data"]
    PICKER --> VALUE["Enter a value"]
    PREVIOUS --> TREE["Start > Project path"]
    TREE --> BINDING["生成结构化 Binding"]
    BINDING --> PREVIEW["Preview: /Users/me/project"]
```

来源面板分组：

1. Incoming step：当前 Edge 来源 Output，排在最前。
2. Previous steps：当前路径上合法可见的上游 Output。
3. Shared data：Run 和当前 scope channel。
4. Loop / Branch：当前 iteration、item、branch metadata。

每个字段显示自然语言名称、类型和示例值。Advanced 模式在次要位置显示技术路径。

Picker 必须按目标 Input parameter 的 Schema 类型过滤来源。兼容来源可以选择；不兼容来源仍显示类型但必须禁用，例如 Text task 不能直接选择 `result · Object`。Object 按已声明的 Output Schema 展开子字段；最近一次同 Workflow 的运行样本可以补充未声明的动态子字段，并明确标记为 `Last run`，不能伪装成稳定契约。Advanced JSON 或导入绕过 Picker 时，publish validator 仍必须拒绝可静态证明的类型错误。

若来源存在分支歧义，不允许用户选中并等到运行时报错；Picker 直接解释需要先 Join，或选择 Incoming step。

### 7.1 数据 Chip

选择完成后，输入框显示不可编辑的数据 Chip：

```text
Start / Project path
Security agent / Result / Risk
Shared data / Findings
```

点击 Chip 重新选择。Hover 显示来源节点、字段类型和最近一次 Preview；Advanced 额外显示表达式路径。

### 7.2 Preview

Preview 优先级：

1. 用户 pin 的历史 Execution。
2. 最近一次当前 Workflow Version 的成功 Execution。
3. Schema example。
4. Schema default。
5. 无样本时显示类型占位，不伪造业务数据。

Preview 数据只用于编辑体验，不写入生产 Run。

## 8. Prompt Template 编辑

Agent Prompt 在 UI 中叫 `Task` 或 `Prompt`，底层仍然是 Agent Input 的 `/prompt` Binding。

默认编辑器是普通多行文本，工具栏只保留 `Insert data` 和 Preview：

```text
Review the following task:

[Start / Message]

Existing findings:
[Shared data / Findings]
```

插入数据后，视觉上显示为 Chip；存储时生成统一 Template expression：

```text
Review the following task:

{{ source.output.message }}

Existing findings:
{{ json(state.run.findings) }}
```

```mermaid
flowchart LR
    EDITOR["Prompt editor"] --> INSERT["Insert data"]
    INSERT --> SOURCE["Start > Message"]
    SOURCE --> CHIP["Visual data chip"]
    CHIP --> TEMPLATE["Template Binding"]
    TEMPLATE --> RESOLVE["Resolved Agent Input.prompt"]
```

基础模式不显示花括号。Advanced 提供：

- Template source。
- Expression mode。
- Resolved preview。
- Dependency list。
- Missing value policy。

Agent Runtime 只收到 resolved prompt；Run Trace 保存原始 Template、最终 Prompt 和数据来源。

## 9. Field Builder 与 Schema

普通用户通过字段表定义 Start Input、Agent structured result、Shell parsed JSON 和 Shared Data。

| UI 类型 | JSON Schema |
|---|---|
| Text | `string` |
| Number | `number` |
| Yes / No | `boolean` |
| List | `array` |
| Group | `object` |
| File / Folder | `string` + UI metadata |
| Date / Time | `string` + format |

Field Builder 每行包含：名称、类型、Required、Default 和删除按钮。property key 同时是稳定字段标识和 UI 显示文本，不支持用 `title` 设置第二套名称。Description、validation、nested fields 在展开行中编辑。

Advanced 提供 `Fields / JSON Schema` 两个 Tab。切换到 JSON Schema 时实时校验；非法 Schema 保留编辑草稿，但不能 Publish。

UI metadata 使用扩展字段，不改变业务 Schema：

```json
{
  "description": "Folder used by the agent",
  "type": "string",
  "x-ui-control": "directoryPicker",
  "x-sensitive": false
}
```

## 10. Start Node Inspector

Start 是唯一外部输入入口。

### Simple

1. Trigger：Manual、API、Schedule、Webhook。
2. Run form：Field Builder。
3. Output：默认 `Pass through all fields`。

当用户关闭 pass-through 时，显示 `Choose fields to expose`，用于隐藏 webhook header、签名或内部参数。

### Advanced

- 原始 Input Schema。
- Output Mapping。
- Trigger-specific settings。
- Start stateWrites。
- Idempotency key source。

Workflow Inspector 不再出现 Task Input。Start Field Builder 只定义运行参数，不定义仓库或工作目录；Agent 的工作目录由各 Agent 节点自己的 `cwd` 配置。

## 11. Agent Node Inspector

Agent 默认只展示完成一次运行所需的内容。

### Simple

#### Agent

- Agent profile。
- Model，仅 profile 允许覆盖时出现。

#### Task

- Prompt editor。
- Insert data。
- Resolved preview。

#### Working directory

- `cwd`，只使用目录选择弹窗，不显示输入模式下拉框，也不支持 Previous step 或表达式绑定。
- Input parameters 直接复用 Output parameters 的 Field Builder 和 `Add parameter`，不维护第二套新增交互；Agent Inspector 不显示 Data source and expression help。
- Attachments。

#### Result format

- `Text only / Structured data`。
- Structured data 使用 Field Builder，直接编辑 Agent `io.outputSchema` 的顶层业务字段。
- Runtime MCP 的 Status、Summary、Result 容器、Error、Blocking 和 Artifacts 不在 Inspector 展示；它们只出现在 Run Trace。
- Agent 提交的 `result` 通过 `io.outputSchema` 校验后会被解包为 Node Output；下游看到业务字段本身，不会看到外层 `result`。

#### Paths

- Canvas 上显示 Success 和 Failure outlets。
- Inspector 只显示它们当前连接到哪些节点，不在 Inspector 创建重复路由规则。

```mermaid
flowchart TB
    INPUT["Prompt + CWD"] --> AGENT["Agent Runtime"]
    AGENT --> REPORT["Runtime MCP completion result"]
    REPORT -->|"Pass"| SUCCESS["Success path"]
    REPORT -->|"Failure after retry"| FAILURE["Failure path"]
    REPORT -->|"Blocked"| WAIT["Waiting"]
```

### Advanced

- Conversation/thread Binding。
- MCP servers 和 tool policy。
- Skills。
- Permissions。
- Budget 和 limits。
- Raw Input/Output Schema。
- Connector extensions。

普通用户不需要开启 Runtime MCP；它是 Agent 节点固定的完成协议。UI 使用 `Completion result` 表达该概念。

## 12. Shell Node Inspector

### Simple

#### Shell

- Shell 解释器：Direct executable、Bash、Git Bash、cmd 或 PowerShell。

#### Input parameters

- `command`、`args`、`cwd`、`stdin` 和 `env` 统一使用 Input parameter Binding 编辑器。
- `command` 和 `args` 不再提供第二套 literal-only 编辑入口。
- Working folder 支持 Enter a value、Previous step 和目录选择。
- Shell Node 不声明无消费者的通用 `data` 输入；结构化上游数据必须显式映射到参数、stdin 或环境变量。

`stdin` 和常用环境变量均为可选参数。

#### Success

- 默认 `Exit code is 0`。
- 可添加允许的 exit codes。

#### Result

- Capture stdout/stderr 固定开启。
- Output 固定为 `exitCode / processStatus / stdout / stderr`，供下游节点直接消费。
- Advanced 显示只读的 Shell Raw Output Schema，但不可编辑。

### Advanced

- Shell executable。
- Full env mapping 和 secret references。
- timeout、output byte limit、ANSI policy。
- failOnStderr。
- JSON success expression。
- permissions、network 和 workspace write policy。

Canvas 固定显示 Success/Failure outlets。timeout 和最终非零 exit code 走 Failure；canceled 不产生 outlet。

## 13. If Node Inspector

### Simple Rules

默认使用规则构建器：

```text
Match: All conditions

[Security agent / Risk] [is greater than or equal to] [80]
[Security agent / Labels] [contains]                   [security]
```

支持 All / Any，字段类型决定 operator 列表。右值可以是固定值或另一个数据来源。

UI 使用 Yes/No，DSL 保存 `true/false` outlet。

### Advanced Expression

```js
input.risk >= input.threshold && input.labels.includes("security")
```

Advanced 编辑器提供字段自动完成、boolean 类型检查和 Preview。Rules 与 Expression 是互斥模式，切换前展示确认，避免丢失无法逆向转换的表达式。

## 14. Parallel、Join 与 Loop Inspector

### 14.1 Parallel

基础模式：

- Branch 名称列表。
- Max parallel tasks。
- On branch failure：Stop early / Wait for others。

新增 branch 后直接创建带名称的 Outlet。删除已连接 branch 前展示受影响 Edge。

### 14.2 Join

基础模式：

- Wait for：All branches / First completed。
- Combine results：By branch name / As a list / Use first result。

Advanced：typed Mapping、fixed-order reduce、collision policy 和 State merge preview。

### 14.3 Loop

基础模式：

- Repeat for each item / Repeat while condition。
- Items 数据来源或规则构建器。
- Maximum repeats，必填且不能隐藏。
- Parallel items，仅 forEach 显示。

Canvas 显示 Repeat/Done。Advanced 才显示 accumulator mapping、scope state 和 technical iteration metadata。

## 15. Workflow Inspector

点击 Canvas 空白处显示 Workflow Inspector：

### Simple

- Name、Description。
- Shared data。
- Default timeout 和 max concurrency。
- Validation summary。
- Save、Validate、Publish。

### Advanced

- 当前 DSL version。
- Workspace strategy。
- Expression limits。
- Repository DSL 只读预览。
- DSL 文件导入/导出；不提供普通 JSON 导出。
- Recovery policy。

DSL 预览不允许直接编辑。Export 将单一 DSL 文件写入项目仓库；Import 从仓库文件恢复元信息、稳定 ID、版本和画布坐标。

## 16. Shared Data UI

基础模式使用 `Shared data`，不使用 `State Snapshot`。

Workflow Inspector 中定义字段：

```text
Findings       List of groups      Add items
Retry count    Number              Add numbers
Current plan   Group               Replace
```

Reducer 使用自然语言选项：

| UI | Reducer |
|---|---|
| Replace | `replace` |
| Add items | `append` |
| Add numbers | `sum` |
| Merge fields | `mergeObject` |
| Keep by key | `setByKey` |

节点 Inspector 的 `Save to shared data` 只选择目标、来源和 Success/Failure 时机。并发冲突在 Validate 时定位到具体字段和 branch。

运行态的 Advanced Trace 可以查看某次 Execution 读取的 Snapshot version 和产生的 Patch；基础模式只显示 Shared Data 的当前值。

## 17. Run 启动界面

点击 Run 后打开由 Start Input Schema 生成的表单，不显示“Workflow Input”概念。

```mermaid
flowchart LR
    START_SCHEMA["Start Input Fields"] --> FORM["Run Form"]
    FORM --> VALIDATE["Inline Validation"]
    VALIDATE --> INPUT_PACKET["Start Input Packet"]
    INPUT_PACKET --> START["Start Execution"]
```

Run Form：

- 直接使用 property key 作为 label，description 作为辅助文案或 Tooltip。
- File/Folder 使用图标按钮打开系统 Picker。
- Required、default、enum 和 format 自动生成对应控件。
- Advanced 提供 `Form / JSON` Tab，普通用户默认永远在 Form。
- 记住用户上一次值必须显式开启，并排除 sensitive 字段。
- 点击 Run 前展示当前 Published Version；Draft 有修改时先 Validate 并提示 Publish。

## 18. Run Trace 与节点运行详情

### 18.1 未选节点

显示整个 Run Trace：Time、Node、Status、Observation、Duration。Token、executionId、schemaHash 等技术列放入 Advanced。

Trace 使用 flat surface 和表格 border，不套在装饰性 Card 中。表头可 sticky，但只使用 clip-edge border；水平溢出时才使用 overflow shadow。

### 18.2 Agent

默认 Tab：

- Conversation。
- Result。
- Input。

Advanced 增加 Tool Calls、MCP、Raw Events、Schema。

Conversation 使用 Semi Design `AIChatDialogue`：

- User item 显示 resolved Agent Input prompt。
- Assistant item 显示 Agent 消息。
- Tool call 和 MCP call 使用各自的结构化内容块。
- Runtime MCP completion result 显示 Status、Summary、Structured Result 和 Artifacts。
- 不展示或伪造隐藏思考过程。

```mermaid
flowchart LR
    SELECT["点击 Agent Node"] --> CHAT["Conversation"]
    CHAT --> TOOL["Tool / MCP blocks"]
    CHAT --> RESULT["Completion result"]
    RESULT --> STATUS["Pass / Failure / Blocked"]
```

### 18.3 Shell

默认显示等高 stdout/stderr 区域：

- 两部分共享 Trace 可用高度。
- stdout 与 stderr 独立滚动。
- 切换 Agent/Shell 不改变 Trace 高度。
- Header 显示字符数、exit code 和 process status。
- Result Tab 展示 parsed JSON 和 Success/Failure 判断。

### 18.4 Logic Node

- If：展示实际比较值、matched 结果和 Yes/No path。
- Parallel：展示 branch 状态和耗时。
- Join：展示 arrivals、等待条件和合并结果。
- Loop：展示 iteration 列表、当前 item 和 Done 原因。

基础模式先展示人类可读 Decision；Advanced 才展示 Input/Output Packet、scopeId 和 Snapshot version。

## 19. 校验与错误体验

错误在三个层级显示：

1. 字段旁：最具体、可立即修复。
2. Inspector Header：当前节点错误数量。
3. Validate Summary：整个 Workflow 的问题列表，点击跳转节点和字段。

基础错误文案示例：

| 技术错误 | UI 文案 |
|---|---|
| `INPUT_BINDING_REQUIRED` | Choose a working directory for “cwd”. |
| `DATA_REFERENCE_BRANCH_AMBIGUOUS` | This value can come from more than one branch. Add a Join first. |
| `OUTPUT_SCHEMA_INVALID` | The result fields contain an invalid definition. |
| `ACTION_OUTLET_INVALID` | Reconnect this path from Success or Failure. |
| `STATE_CONCURRENT_REPLACE` | Two parallel branches replace the same shared value. Choose a merge option. |

技术错误码放在展开的 Details 中，便于程序员搜索和反馈。

Warnings 不阻止保存 Draft。Publish 只被 errors 阻止；未连接 Failure path 作为 warning，并清楚说明失败时会停止。

## 20. 空状态、加载和权限

- 没有 Workflow：显示 New Workflow 命令，不显示营销页面。
- 没有节点：Canvas 保留 Start，并聚焦 Node Library。
- 没有 Run：Trace 使用简短 Empty state。
- Agent profile 不可用：保留选择值并显示 unavailable，不悄悄切换 connector。
- 无目录权限：在 Project field 就地提示并提供重新选择按钮。
- Schema/Expression Preview 加载时保持控件尺寸稳定。
- 敏感值只显示已配置状态，不回显 secret。

## 21. Semi Design 组件策略

优先使用现有 Semi Design 组件和 AI 组件：

- Form/Input/Select/TextArea：普通字段。
- RadioGroup 或分段控制：Simple/Advanced、Text/Structured、Rules/Expression。
- Switch/Checkbox：二元设置。
- Collapse：Advanced section，不嵌套多层 Card。
- Tabs：Run Detail 和 Schema Fields/JSON。
- TreeSelect/Cascader：数据来源字段树。
- SideSheet：大尺寸 Schema、Expression、Import/Export 编辑。
- Tooltip：Outlet 图标和技术路径。
- Banner：Validate summary 和运行阻塞。
- AIChatDialogue：Agent Conversation。
- Tag/Badge：短状态，不作为主要命令按钮。

Semi 组件通过统一 Theme/Token adapter 对齐 `design.md`，不在单个组件上散落覆盖色值。组件 appearance、hover、pressed、focus、disabled 和 loading 均映射到 Atlassian semantic tokens；Loading 和 invalid 状态不得造成尺寸变化。

按钮遵循层级：每个 Section 最多一个 primary；普通命令使用 default/subtle；删除和 Stop run 才使用 danger。所有文案使用 sentence case 和主动动词，不使用 `Submit`、`OK` 或含糊的 `Confirm`。

所有图标按钮必须有 Tooltip 和 aria-label。成功、失败、等待同时使用图标、文字和颜色。

## 22. 键盘与可访问性

- Tab 可以遍历 Node、Outlet、Inspector 字段和 Trace resize handle。
- Enter 打开节点或确认选择，Escape 关闭 Popover/SideSheet。
- Delete 删除选中 Node/Edge，但 Start 不可删除。
- Outlet 可通过键盘进入“选择目标节点”模式。
- Trace resize handle 支持 ArrowUp/ArrowDown。
- Error Summary 使用可聚焦链接跳到字段。
- 不使用颜色作为唯一状态信号。
- 文本和按钮在 `320px` Inspector 宽度仍不截断关键单词。

## 23. 响应式规则

桌面是主要目标：

- `>= 1200px`：右侧浮动 Inspector，底部 Trace。
- `800-1199px`：Inspector 缩窄，Node Library 横向滚动。
- `< 800px`：Inspector 变为 Canvas 上方可拖拽 Sheet；Trace 仍保持独立区域。

任何宽度都不能通过缩放字体适配。使用稳定 grid、min/max width 和独立滚动区域，避免 Inspector、Canvas 和 Trace 相互覆盖。

## 24. UI View Model 边界

UI 不直接拼 DSL 字符串。Renderer 使用面向界面的 View Model：

```ts
interface InspectorFieldView {
  pointer: string;
  label: string;
  description?: string;
  type: "text" | "number" | "boolean" | "list" | "group" | "file" | "folder";
  required: boolean;
  source: FieldSourceView;
  preview?: JsonValue;
  errors: UiValidationIssue[];
}

interface OutletView {
  id: string;
  label: string;
  tone: "success" | "failure" | "neutral" | "warning";
  connectedNodeIds: string[];
}
```

Workflow Service/compiler 提供 resolved Schema、合法数据来源和 validation issues；UI 不自行猜测 branch dominance、Schema compatibility 或 outlet 合法性。

## 25. 关键用户流程

### 25.1 普通用户创建第一个 Workflow

```mermaid
flowchart LR
    CREATE["New Workflow"] --> START["Define Start form"]
    START --> ADD["Add Agent"]
    ADD --> PROMPT["Write Prompt + insert Start data"]
    PROMPT --> CONNECT["Connect Start to Agent"]
    CONNECT --> RESULT["Choose Text or Structured result"]
    RESULT --> RUN["Validate and Run"]
```

整个流程不要求打开 Advanced。

### 25.2 程序员添加结构化分支

```mermaid
flowchart LR
    SCHEMA["Define Agent result fields"] --> IF["Add If"]
    IF --> SOURCE["Choose Agent / Result / Risk"]
    SOURCE --> RULE["Risk >= 80"]
    RULE --> YES["Connect Yes"]
    RULE --> NO["Connect No"]
    YES --> VALIDATE["Validate types and paths"]
    NO --> VALIDATE
```

### 25.3 复用失败处理

```mermaid
flowchart LR
    AGENT["Agent Failure"] --> HANDLER["Shared failure handler"]
    SHELL["Shell Failure"] --> HANDLER
    HANDLER --> NOTIFY["Notify or recover"]
```

失败处理节点使用公共 Summary/Error 字段，不要求了解 Agent 或 Shell 的全部 Output。

## 26. 实现位置

- 主工作区、Canvas、Run Form、Run Control Toast 与 Run Trace：`src/renderer/main.tsx`。
- DSL `0.3` 节点 Inspector、字段 Schema、Binding 与高级配置：`src/renderer/node-inspector-v03.tsx`。
- Agent/Shell Trace 投影：`src/renderer/run-trace-model.ts`。
- Atlassian 类 surface、border、spacing、稳定 Trace 和响应式样式：`src/renderer/styles.css`。

Run Form 只读取 Start Node Input Schema；Workflow Inspector 不保存顶层运行输入。Agent result 字段编辑会同步更新 Agent Output Schema。Canvas 节点出口由节点语义或 Parallel branch 配置生成。

## 27. 验收标准

- 普通用户不打开 Advanced 即可完成 Start → Agent → Shell Workflow。
- Run Control Toast 保持 Canvas 底部居中、状态切换不跳动，Run/Stop 始终可见。
- UI 颜色、字体、间距、圆角、Elevation 和状态均来自 `design.md` token mapping。
- 页面不存在渐变、玻璃拟态、无语义饱和色或 Inspector 内嵌套浮动 Card。
- 普通用户无需编辑 JSON 即可定义 Agent structured result 和 If 条件。
- Workflow Inspector 不再出现顶层 Task/Repo 输入。
- Agent/Shell 节点卡片显示 Success/Failure 控制出口，且能连接不同节点。
- Edge Inspector 不包含字段 Mapping。
- Prompt 可通过 Insert data 使用 Start Output、Previous Output 和 Shared Data。
- Agent 默认 Run Detail 使用 Semi AI 对话组件展示消息、Tool、MCP 和 Completion Result。
- Shell stdout/stderr 等高、独立滚动，切换节点不改变 Trace 高度。
- Validation 可以从问题列表跳到节点和字段。
- Advanced 可以编辑 Expression 和 JSON Schema，但非法内容不能 Publish。
- 320px Inspector、常见桌面宽度和窄屏 Sheet 均无文字或控件重叠。
- 键盘可以完成节点选择、Outlet 连线、Inspector 编辑和 Trace 调整。

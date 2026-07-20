# Workflow 编排与运行时完整设计

日期：2026-07-17

状态：核心设计与实现已同步。

当前版本：breaking Workflow DSL `0.3`。`0.3` 不兼容旧 DSL，也不保留旧字段归一化逻辑。

本文是 Workflow `0.3` 的唯一运行时架构文档，覆盖术语、Schema、数据传递、控制流、持久化、恢复和执行细节。对应的界面与 Inspector 见 [`workflow-ui-design.md`](workflow-ui-design.md)。旧运行时文档已移入 `architecture/deprecated/`，仅用于迁移审计。

## 1. 一页理解设计

运行时只有三类业务数据：

1. **Node Input**：某次节点执行实际收到的数据。
2. **Node Output**：该次执行产生且通过 Schema 校验的数据。
3. **State Snapshot**：跨节点共享状态在某个确定版本的只读视图。

外部调用参数只属于 Start Node 的 Input。系统没有顶层 `workflow.input`，下游节点不能绕过 Start 读取原始请求。Start 必须通过 Output 显式公开允许下游使用的数据。

```mermaid
flowchart LR
    CLIENT["用户或 API"] -->|"Run 请求"| SI["Start Input"]
    SI --> START["Start Execution"]
    START --> SO["Start Output"]
    SO -->|"Binding"| AI["Agent Input"]
    STATE["State Snapshot"] -->|"Binding"| AI
    AI --> AGENT["Agent Execution"]
    AGENT --> AO["Agent Output"]
    AO -->|"Binding"| NI["下游 Node Input"]
    AO -->|"显式 stateWrites"| PATCH["State Patch"]
    PATCH --> REDUCER["Reducer"]
    REDUCER --> NEXT_STATE["新 State Snapshot"]
```

控制流与数据流分开：

- Edge 描述节点之间允许的控制路径。
- Outlet 是节点执行后选择的出口名称。
- Token 是某个目标节点的持久化执行许可证，不承载业务对象。
- Binding 是从 Output 或 State Snapshot 构造目标 Node Input 的规则。
- Executor 只接收已完成 Binding 和 Schema 校验的 Input。

## 2. 设计目标与约束

### 2.1 目标

- 用户在选中节点的 Inspector 中完成该节点的所有配置。
- 节点输入输出有稳定、可发布、可校验的 Schema。
- Agent structured result 可以直接驱动 If、Shell、Agent 等下游节点。
- If rules、JavaScript expression、Prompt template、Join mapping 使用同一求值引擎。
- Parallel、Join 和 Loop 在并发、重试、恢复后仍有确定结果。
- 每次执行都能回答：输入来自哪里、按哪个 Schema 校验、产生了什么输出、更新了哪版状态。
- 新 Agent connector 或新节点类型通过抽象注册，不修改 Workflow Service 和 Run Service 核心。

### 2.2 非目标

- 不允许节点通过任意 JavaScript 修改共享对象。
- 不把 Agent message、tool call、stdout、stderr 全部塞入 State。
- 不让 Edge 承担普通字段映射。
- 不从 CLI 文本约定推断节点完成和状态迁移。
- 不承诺恢复任意进程执行到一半的内存和调用栈。

## 3. 核心术语

| 术语 | 含义 | 是否包含业务数据 |
|---|---|---:|
| Workflow Definition | 用户正在编辑的节点和边 | 是，包含配置与 Schema，不包含运行值 |
| Published Version | 发布后不可变的 DSL、Schema 和表达式 | 否 |
| Node Definition | 某种节点类型的配置、Schema 和执行能力定义 | 否 |
| Node Instance | Workflow 画布上的一个节点 | 是，包含该实例配置 |
| Node Execution | Node Instance 在某个 Run 中的一次执行 | 关联 Input、Output 和状态版本 |
| Node Input | Executor 实际消费的不可变 JSON | 是 |
| Node Output | Executor 产生的不可变 JSON | 是 |
| State Snapshot | 共享 State 在特定版本的只读值 | 是 |
| Binding | 构造目标 Input 字段的声明式规则 | 否 |
| State Write | 从 Output 生成 State Patch 的规则 | 否 |
| Reducer | 把 Patch 与旧 State 合并的确定性规则 | 否 |
| Edge | 已发布的控制流连接 | 否 |
| Outlet | 节点选择的控制流出口名称 | 否 |
| Token | 指向目标节点的持久化执行许可证 | 否 |
| Scope | Parallel branch 或 Loop iteration 的执行边界 | 否 |
| Packet | Input 或 Output 的持久化载体 | 是 |

这些对象的关系如下：

```mermaid
flowchart TB
    DEF["Published Workflow Version"] --> NODE["Node Instance"]
    DEF --> EDGE["Edge"]
    EDGE --> TOKEN["Token"]
    TOKEN --> EXEC["Node Execution"]
    BINDING["Bindings"] --> INPUT["Input Packet"]
    SNAPSHOT["State Snapshot"] --> BINDING
    PREV["Previous Output Packet"] --> BINDING
    INPUT --> EXEC
    EXEC --> OUTPUT["Output Packet"]
    OUTPUT --> WRITE["stateWrites"]
    WRITE --> SNAPSHOT2["New State Snapshot"]
    EXEC --> OUTLET["Selected Outlet"]
    OUTLET --> EDGE
```

## 4. Start Node 是唯一外部输入边界

Run API 可以接收 `payload`，但该 payload 不是 Workflow 全局变量，而是 Start Execution 的 Input。

```ts
interface CreateRunRequest {
  workflowVersionId: string;
  startNodeId?: string;
  payload: JsonValue;
  idempotencyKey?: string;
}
```

Start Node 定义如何校验、过滤和导出这份数据：

```ts
interface StartNodeConfig {
  trigger: "manual" | "api" | "schedule" | "webhook";
  inputSchema: JsonSchema;
  output:
    | { mode: "passthrough" }
    | {
        mode: "mapping";
        outputSchema: JsonSchema;
        bindings: OutputBinding[];
      };
}
```

- `passthrough`：Start Output 等于通过校验的 Start Input。
- `mapping`：Start 使用自己的 Input 生成经过筛选或重命名的 Output。
- Run Service 在 Start Input 校验前应用 JSON Schema default，并把默认值一并保存进 Input Packet。
- trigger metadata 保存到 Execution metadata，不自动污染业务 Output。
- State 只能用静态 initial value 初始化；若需要从启动参数初始化 State，由 Start 的 `stateWrites` 完成。

```mermaid
sequenceDiagram
    participant C as Client
    participant R as Run Service
    participant S as Start Executor
    participant N as Next Node

    C->>R: createRun(payload)
    R->>R: 按 Start inputSchema 校验
    R->>R: 保存 Start Input Packet
    R->>S: execute(input)
    S-->>R: Start Output
    R->>R: 校验并保存 Output Packet
    R->>R: 创建指向下游的 Token
    R->>R: 用 Binding 构造下游 Input
    R->>N: execute(input)
```

这样做的好处是：Start 可以隐藏 webhook header、签名字段或内部参数；下游只依赖 Start 的稳定 Output Contract，而不依赖某种启动方式。

## 5. DSL `0.3` 顶层结构

```ts
interface WorkflowDslV03 {
  schemaVersion: "0.3";
  version: number;
  id: string;
  name: string;
  description: string;
  status: "draft" | "published" | "archived";
  createdAt: string;
  updatedAt: string;
  state?: WorkflowStateContract;
  nodes: WorkflowNodeV03[];
  edges: WorkflowEdgeV03[];
  settings: WorkflowSettings;
}

interface WorkflowNodeV03 {
  id: string;
  type: string;
  name: string;
  config: Record<string, JsonValue>;
  io: NodeIoContract;
  timeoutSec?: number;
  retry?: RetryPolicy;
  x: number;
  y: number;
}

interface NodeIoContract {
  inputSchema: JsonSchema;
  bindings: InputBinding[];
  outputSchema: JsonSchema;
  stateWrites?: StateWriteBinding[];
}

interface WorkflowEdgeV03 {
  id: string;
  from: string;
  to: string;
  outlet: string;
}
```

顶层没有 Input Schema。Start Node 是一个普通但受系统约束的节点，它拥有自己的 Input 和 Output Schema。

Workflow DSL 是可提交到项目仓库的唯一 Workflow 文件格式，同时包含运行契约、画布坐标和 Workflow 元信息。导入时保留 `id`、`version`、时间戳和节点坐标，不生成新的身份。DSL 不嵌入历史版本、Run 或数据库记录包装层。

App 不保存仓库文件路径。用户更新仓库 DSL 后需要重新 Import；同 ID 的导入内容与数据库不一致时返回 `WORKFLOW_DSL_VERSION_CONFLICT`，不自动覆盖或迁移。运行前比较数据库中的当前 DSL 与已发布快照，版本或内容不一致时同样拒绝运行。用户可以显式 Publish 当前 DSL，或删除数据库中的 Workflow 后重新导入。

## 6. Node Definition 与依赖倒置

具体 Agent、Shell 或未来 CLI server 不进入编排内核。每类节点通过 Definition 和 Handler 注册：

```ts
interface NodeDefinition<TConfig = unknown> {
  type: string;
  configSchema: JsonSchema;
  parseConfig(value: unknown): TConfig;
  resolveInputSchema(config: TConfig): JsonSchema;
  resolveOutputSchema(config: TConfig): JsonSchema;
  outlets(config: TConfig): readonly string[];
  capabilities: {
    supportsCustomInput: boolean;
    supportsCustomOutput: boolean;
    supportsStateWrites: boolean;
  };
}

interface NodeHandler<TInput = unknown, TOutput = unknown> {
  type: string;
  execute(context: NodeExecutionContext<TInput>): Promise<NodeExecutionOutcome<TOutput>>;
}
```

```mermaid
flowchart LR
    WF["Workflow Service"] --> CONTRACT["Node Definition Port"]
    RUN["Run Service"] --> EXECUTOR["Node Handler Port"]
    CONTRACT --> AGENT_DEF["Agent Definition"]
    CONTRACT --> SHELL_DEF["Shell Definition"]
    CONTRACT --> START_DEF["Start Definition"]
    EXECUTOR --> AGENT_HANDLER["Agent Handler"]
    EXECUTOR --> SHELL_HANDLER["Shell Handler"]
    AGENT_HANDLER --> CONNECTOR["Codex App Server Connector"]
    CONNECTOR -.-> FUTURE["Future CLI Server Connector"]
```

发布时保存 Input/Output Schema 和 hash。`io` 是 Draft 与 Published DSL 中唯一的数据契约；`config.inputSchema`、`config.input.dataSchema` 和 `config.result.dataSchema` 均为非法字段，Validator 直接拒绝，不做归一化或迁移。历史 Workflow Version 不因插件升级而重新推导。

## 7. Schema 策略

公共、持久化契约使用 JSON Schema 2020-12；内部 TypeScript/IPC 使用 Zod：

- JSON Schema 用于 Workflow DSL、Inspector 表单、MCP structured result 和版本持久化。
- AJV 编译用户定义的 JSON Schema，执行输入输出校验。
- Zod 校验系统内部 DSL、IPC 和数据库边界，并提供 TypeScript 类型推导。
- Schema `title` 不属于 Workflow DSL 支持子集；UI 直接显示 property key。
- 禁止远程 `$ref`、function、symbol、undefined、循环引用和进程内对象进入数据面。
- Date 使用 RFC 3339 string；二进制和大对象使用 Artifact Reference。
- 每个发布版本保存 canonical schema、`schemaHash` 和 evaluator hash。

Node Input 根默认是 object。Node Output 可以是任意 JSON 类型，但内建节点使用稳定 object envelope。

## 8. Input 与 Output Packet

每次 Node Execution 都拥有独立 Input Packet；成功后拥有独立 Output Packet。

```ts
interface DataPacketRecord {
  id: string;
  runId: string;
  executionId: string;
  scopeId: string;
  port: "nodeInput" | "nodeOutput";
  valueJson: JsonValue;
  schemaHash: string;
  createdAt: string;
}
```

- Packet 不可修改，修正或 Retry 必须创建新的 Execution/Packet。
- 同一个节点在 Loop、Parallel 或 Retry 中会产生多组 Packet。
- provenance 保存在 Packet metadata 和 Execution 关联中，不注入业务 JSON。
- 已经生成 Input Packet 的 Retry 默认复用该 Packet，不重新 Binding。
- 下游没有开始时，可由冻结的 Binding、上游 Output 和指定 State Snapshot 重建 Input。

```mermaid
flowchart TB
    NODE["同一个 Agent Node"] --> E1["Execution 1"]
    NODE --> E2["Execution 2 / Loop iteration 2"]
    E1 --> I1["Input Packet 1"]
    E1 --> O1["Output Packet 1"]
    E2 --> I2["Input Packet 2"]
    E2 --> O2["Output Packet 2"]
```

## 9. Binding：如何构造目标节点 Input

Binding 是目标节点拥有的声明式取值规则。它不是值，也不是对上游对象的可变引用。

```ts
type BindingValue =
  | { kind: "literal"; value: JsonValue }
  | { kind: "path"; source: string }
  | { kind: "expression"; language: "javascript"; source: string }
  | { kind: "template"; source: string }
  | { kind: "default" };

interface FieldBinding {
  target: string; // RFC 6901 JSON Pointer
  value: BindingValue;
  optional?: boolean;
}

type InputBinding = FieldBinding;
type OutputBinding = FieldBinding;
```

Binding 可以读取：

- `source.output`：当前 Token 来源 Execution 的 Output。
- `steps["node-id"].output`：当前 scope 中唯一、已完成且支配当前节点的上游 Output。
- `state.run`：Run scope 的 State Snapshot。
- `state.scope`：Parallel/Loop scope 的 State Snapshot。
- `branch`、`loop`、`runtime`：只读运行元数据。
- literal、default 和白名单 JavaScript expression。

Binding 不存在 `workflow.input` source。启动数据必须先成为 Start Output。

示例：Agent 节点从 Start Output 构造 Input。

```json
{
  "inputSchema": {
    "type": "object",
    "properties": {
      "prompt": { "type": "string" },
      "data": { "type": "object" }
    },
    "required": ["prompt"],
    "additionalProperties": false
  },
  "bindings": [
    {
      "target": "/prompt",
      "value": {
        "kind": "template",
        "source": "Analyze this task: {{ source.output.task }}"
      }
    },
    {
      "target": "/data",
      "value": {
        "kind": "path",
        "source": "source.output"
      }
    }
  ]
}
```

执行顺序固定为：读取上下文、解析全部 Binding、应用 Schema default、校验完整 Input、保存 Input Packet、调用 Handler。Binding 之间不能互相读取，避免字段解析顺序影响结果。

## 10. 统一表达式空间

面向 Workflow 作者的完整语法与 API 参考见 [`../expression-api.md`](../expression-api.md)。本节只定义架构契约。

所有表达式使用同一 evaluator 和同一命名规则，但不同执行阶段开放不同只读 root：

```ts
interface EvaluationContext {
  source?: { executionId: string; nodeId: string; output: JsonValue };
  steps: Readonly<Record<string, StepView>>;
  state: {
    run: Readonly<Record<string, JsonValue>>;
    scope: Readonly<Record<string, JsonValue>>;
  };
  input?: JsonValue;
  output?: JsonValue;
  branch?: { id: string };
  loop?: { iteration: number; item?: JsonValue; accumulator?: JsonValue };
  runtime: {
    runId: string;
    nodeId: string;
    executionId: string;
    attempt: number;
    workspaceRoot: string;
  };
}
```

阶段可见性：

| 阶段 | 可读取 |
|---|---|
| Input Binding | `source`、`steps`、`state`、`branch`、`loop`、`runtime` |
| Start Output Mapping | `input`、`runtime` |
| Node Logic | `input`、`state`、`branch`、`loop`、`runtime` |
| State Writes | `input`、`output`、`state`、`branch`、`loop`、`runtime` |
| Join Mapping | arrivals、`state`、`runtime` |

表达式约束：

- 使用 QuickJS 或等价隔离 sandbox，不使用 `eval` 或 `new Function`。
- 必须同步、纯函数、无副作用。
- 禁止 filesystem、network、process、module import、timer、`Date.now()` 和 `Math.random()`。
- 提供 `json()`、`len()`、`has()`、`coalesce()`、`match()`、`time.parse()`、`math.*` 等 helper。
- 限制 CPU、内存、源码长度和结果大小。
- publish 时解析 AST、提取数据依赖并检查不确定 API。
- 结果继续按目标 JSON Schema 校验。

Prompt template 只是同一 evaluator 的字符串展示层，不维护第二套路径解析器。

## 11. State Snapshot 与 stateWrites

State 是跨节点共享的、显式声明的持久化记忆。它不是所有 Output 的集合。

```ts
interface WorkflowStateContract {
  channels: Record<string, StateChannelContract>;
}

interface StateChannelContract {
  schema: JsonSchema;
  initial?: JsonValue;
  scope: "run" | "controlScope";
  reducer:
    | { kind: "replace" }
    | { kind: "append"; input: "item" | "items" }
    | { kind: "sum" }
    | { kind: "min" | "max" }
    | { kind: "mergeObject"; collision: "reject" | "first" | "last" }
    | { kind: "setByKey"; key: string; collision: "reject" | "first" | "last" };
}

interface StateWriteBinding {
  channel: string;
  value: BindingValue;
  when?: ExpressionSpec;
  applyOn?: Array<"success" | "failure">;
}
```

`stateWrites` 在节点成功后读取 `output`，生成经过 Schema 校验的 State Patch。Reducer 决定 Patch 如何与旧值合并。

`append.input=item` 要求 Patch 符合 channel 的 item schema；`append.input=items` 要求 Patch 是 item array，并与旧数组做 concat，避免产生嵌套数组。

```mermaid
flowchart LR
    OUT["Node Output"] --> WRITE["stateWrites"]
    WRITE --> CHECK["Channel Schema Validation"]
    CHECK --> PATCH["State Patch"]
    OLD["State Snapshot v4"] --> REDUCE["Reducer"]
    PATCH --> REDUCE
    REDUCE --> NEW["State Snapshot v5"]
```

规则：

- Output 不会自动进入 State。
- Action Node 的 `stateWrites` 默认只在 `success` route 应用；失败写入必须显式配置 `applyOn: ["failure"]`。
- 没有有效 State Patch 时，后续 Token 继续引用当前 Snapshot。
- 有 Patch 时才产生新的逻辑版本。
- 数据库可使用 update log + 周期物化，不要求每次复制完整 JSON。
- State Patch、Output、Execution 完成和下游 Token 必须在同一事务提交。

## 12. Token、Outlet 与下游调度

Token 是控制面对象，不保存业务 payload：

```ts
interface FlowTokenRecord {
  id: string;
  runId: string;
  workflowVersionId: string;
  edgeId: string;
  sourceExecutionId: string;
  sourceOutlet: string;
  targetNodeId: string;
  scopeId: string;
  branchId?: string;
  loopIteration?: number;
  stateSnapshotId: string;
  status: "pending" | "claimed" | "consumed" | "canceled";
  claimedBy?: string;
  claimedAt?: string;
  consumedAt?: string;
}
```

Start 没有入边，也没有 Root Token。`createRun` 直接创建 pending Start Execution 及其 Input Packet；Token 只在已完成节点沿普通 Edge 推进时产生。

节点 Handler 返回 selected outlet。Run Service 从 Published Version 查找 `edge.from + edge.outlet`，为每条匹配边创建一个 Token，Token 直接保存 `targetNodeId`。

```mermaid
flowchart LR
    IF["If Execution"] -->|"outlet = true"| LOOKUP["查找 from=risk_gate 且 outlet=true"]
    LOOKUP --> EDGE["Edge risk_true"]
    EDGE --> TOKEN["Token target=security_review"]
    TOKEN --> CLAIM["Scheduler 原子 claim"]
    CLAIM --> EXEC["创建目标 Node Execution"]
```

固定 outlet：

- Start 使用 `default`。
- Agent、Shell 和其他 Action Node 使用 `success/failure`。
- If 使用 `true/false`。
- Loop 使用 `body/done`。
- Parallel 使用 branch outlet。
- Approval 使用 `approved/rejected`。

Approval 进入 `waiting` 时先追加一份 `status=blocked` 的不可变 Output Packet，保留等待现场。用户完成选择后，运行时追加包含 `{ decision: "approved" | "rejected" }` 的最终 Output Packet，并在 metadata 中写入 `supersedesPacketId`；Execution 改为指向最终 Packet，再沿同名 outlet 路由。历史 Packet 不覆盖，批准与拒绝都属于 Approval 节点成功完成，拒绝不会隐式终止 Run。

Action Node 的两个 outlet 与 If 的 `true/false` 使用相同画布连接和 Token 路由机制。它们是控制连接点，不是数据 Input/Output 气泡。

用户可以把 `success` 与 `failure` 分别连接到不同节点；同一个 outlet 连接多个节点时，为每条 Edge 各创建一个 Token。通用失败处理节点可读取 `source.output.summary`、`source.output.error`、optional `source.output.result` 和 `source.nodeId`。

```mermaid
flowchart LR
    AGENT["Agent"] -->|"success"| TEST["Shell: run tests"]
    AGENT -->|"failure"| RECOVER["Failure handler"]
    TEST -->|"success"| NEXT["Continue"]
    TEST -->|"failure"| RECOVER
```

Action Node 的最终失败只有在 Retry 耗尽后才选择 `failure`。存在 failure edge 时记录 `failureDisposition=routed` 并继续该分支；没有 failure edge 时记录 `failureDisposition=unhandled`，当前 branch 或 Run 失败。Execution 本身始终保持真实的 `failed` 状态，不因失败被路由而伪装成成功。

防重唯一键至少覆盖：

```text
runId + edgeId + sourceExecutionId + scopeId + loopIteration
```

## 13. 从编排到执行

### 13.1 Inspector 编排

选择节点后，Inspector 固定按以下顺序组织：

1. **General**：名称、timeout、retry。
2. **Inputs**：Input Schema 与每个字段的 Binding。
3. **Node Logic**：Agent runtime、If condition、Shell command、Loop policy。
4. **Outputs**：固定 envelope 与可扩展业务 Result Schema。
5. **State Writes**：从 Output 映射到已声明 channel。

Inputs 数据浏览器只展示当前节点合法可见的数据：Incoming Source Output、可达上游 Outputs、Run/Scope State、Branch/Loop metadata。拖拽字段生成结构化 `kind:path` Binding。

```mermaid
flowchart LR
    SOURCES["Source Output / Previous Outputs / State"] --> MAP["Inspector Input Mapping"]
    MAP --> SCHEMA["Node Input Schema"]
    SCHEMA --> LOGIC["Node Logic"]
    LOGIC --> OUTPUT["Output Schema"]
    OUTPUT --> WRITES["Optional State Writes"]
```

### 13.2 Publish Compiler

发布时执行：

1. 解析 Node Definition 和 config。
2. 生成并冻结每个节点的 resolved Input/Output Schema。
3. 编译 Binding、condition、template 和 reducer 配置。
4. 建立 control dependency 与 data dependency graph。
5. 检查路径可达性、支配关系、Parallel scope 和多 execution 歧义。
6. 检查 source schema 到 target schema 的可赋值性。
7. 检查非 Start 节点 Input Schema 的每个必填顶层字段都有非 optional Binding。
8. 检查所有 outlet 都有合法定义，Join/Loop region 闭合。
9. 计算 DSL、Schema、Expression hash，写入 immutable version。

### 13.3 Run 启动与推进

```mermaid
sequenceDiagram
    participant UI as UI or API
    participant W as Workflow Service
    participant R as Run Service
    participant DB as Store
    participant H as Node Handler

    UI->>W: publish draft
    W->>W: compile and validate
    W->>DB: immutable Workflow Version
    UI->>R: createRun(payload)
    R->>DB: Run + initial State + Start Execution/Input
    R->>DB: claim pending Start Execution
    R->>H: execute(validated input)
    H-->>R: typed outcome and output
    R->>R: validate output and evaluate stateWrites
    R->>DB: atomic complete and downstream Tokens
    R->>DB: claim next Token
```

## 14. 通用 Agent Node Schema

Agent 节点把编排输入与 connector 静态配置分开。

### 14.1 Agent Config

```ts
interface AgentNodeConfig {
  agentProfileId: string;
  connector?: string;
  model?: string;
  permissions?: AgentPermissions;
  timeoutSec?: number;
  mcp?: McpConfig[];
  skills?: SkillConfig[];
  result: {
    mode: "structuredRequired" | "structuredOptional" | "textOnly";
  };
  extensions?: Record<string, JsonValue>;
}
```

`extensions` 只保存 connector/provider 的静态扩展配置，并由对应 connector schema 校验。运行时业务扩展数据放在 Input 的 `data` 中。

### 14.2 Agent Input

```ts
interface AgentNodeInput<TData = Record<string, JsonValue>> {
  prompt: string;
  data?: TData;
  conversation?: {
    threadId?: string;
    messages?: Array<{
      role: "user" | "assistant" | "system";
      content: string;
    }>;
  };
  workspace?: {
    root: string;
    mode?: "readOnly" | "workspaceWrite";
  };
  attachments?: ArtifactReference[];
  metadata?: Record<string, JsonValue>;
}
```

- `prompt` 是必填的最终 resolved prompt。Inspector 可以用 literal、path、template 或 expression 绑定它。
- `data` 是用户自定义的 typed object，其契约直接位于 `io.inputSchema.properties.data`。
- `conversation` 用于显式延续会话，不能从隐藏全局变量推断。
- `workspace` 可以从 Start Output 或上游 Setup Output 绑定。
- `metadata` 是业务 metadata，不用于 connector 私有配置。

Handler 收到的是统一 `AgentNodeInput`，不直接解析 Inspector 的 prompt source 模式。

### 14.3 Agent Output

```ts
type ActionResultStatus = "pass" | "failure" | "partial" | "blocked";

interface ActionNodeOutput<TResult = JsonValue> {
  status: ActionResultStatus;
  summary: string;
  result?: TResult;
  error?: {
    code: string;
    message: string;
    retryable: boolean;
  };
  artifacts?: ArtifactReference[];
  metricIds?: string[];
  issueIds?: string[];
  blocking?: {
    reason: string;
    requiredAction?: string;
  };
}

type AgentNodeOutput<TResult = JsonValue> = ActionNodeOutput<TResult>;
```

`TResult` 由 `io.outputSchema.properties.result` 定义，同时用于：

- Runtime MCP `submit_result.result` Schema。
- Agent Output 的 `result` 字段校验。
- 下游 Inspector 字段浏览器和自动完成。
- publish 时的 Binding 类型检查。

Runtime MCP 为每个 Agent execution/turn 动态生成固定 envelope + custom `result` 的 `submit_result` tool schema。每轮结束前 Agent 必须提交 `status`、`summary` 和模式要求的 `result`；Runtime MCP 保存合法 revision，`turn/completed` 时冻结最后一个合法 revision。

Agent Runtime 会将这项要求作为默认系统协议提示词注入 Codex thread，节点 Inspector 中的 Prompt 只表达业务任务。首轮完成但漏交结果时，Connector 在同一 thread 中自动追加一次补交 turn；补交仍失败才产生 `AGENT_RESULT_MISSING`。该补交不改变 workflow attempt 和 token 状态。

`structuredRequired` 在 `status=pass` 或 `partial` 时要求 `result`；`failure/blocked` 可以缺失完整业务结果，但必须提供 `error` 或 `blocking`。普通业务 MCP tool call result 属于 message/tool-call trace，不自动成为 Agent Output。

Agent 报告状态与 Workflow route 的默认映射：

| Runtime MCP status | Execution status | selected outlet |
|---|---|---|
| `pass` | `succeeded` | `success` |
| `failure` | Retry 后最终 `failed` | `failure` |
| `partial` | `failed` | `failure` |
| `blocked` | `waiting` | 暂不产生 outlet |

`partial` 只保留为 Agent 报告“工作未完整完成”的诊断状态，不再允许 Workflow 作者把它配置成成功。路由只保留清晰的 Success / Failure 语义；`blocked` 不是完成状态，因此固定等待外部处理。

`turn/completed` 只说明 Codex turn 已结束，Runtime MCP report 才说明任务语义结果；Agent Handler 合并二者后生成 typed outcome。缺失合法 report 时使用 `AGENT_RESULT_MISSING` 失败，不从对话文本或 CLI report 猜测结果。

```ts
interface AgentTurnReportRecord {
  id: string;
  runId: string;
  executionId: string;
  turnId: string;
  revision: number;
  reportJson: AgentNodeOutput;
  schemaHash: string;
  accepted: boolean;
  frozenAt?: string;
  createdAt: string;
}
```

每个 revision 都保留用于 Trace；只有 `turn/completed` 前最后一个合法且被接受的 revision 被冻结并参与 typed outcome。Report 中的 artifact/metric/issue reference 必须属于同一 execution。

```mermaid
flowchart LR
    INPUT["Agent Input"] --> RUNTIME["Agent Runtime Service"]
    RUNTIME --> CODEX["Codex App Server"]
    CODEX --> MCP["MCP Tool Calls"]
    MCP --> TRACE["Message and Tool Call Trace"]
    CODEX --> SUBMIT["Runtime MCP submit_result"]
    SUBMIT --> POLICY["Status Policy"]
    POLICY -->|"pass"| SUCCESS["success outlet"]
    POLICY -->|"failure after retry"| FAILURE["failure outlet"]
    POLICY -->|"blocked"| WAITING["waiting / no outlet"]
```

## 15. 其他节点 Schema

### 15.1 Shell

```ts
interface ShellNodeInput<TData = JsonValue> {
  command: string;
  args?: string[];
  cwd?: string;
  stdin?: string;
  env?: Record<string, string>;
  data?: TData;
}

interface ShellExecutionResult<TJson = JsonValue> {
  exitCode?: number;
  processStatus: "completed" | "failed" | "canceled" | "timed_out";
  stdout: string;
  stderr: string;
  json?: TJson;
}

type ShellNodeOutput<TJson = JsonValue> =
  ActionNodeOutput<ShellExecutionResult<TJson>>;
```

Shell Executor 根据 `successPolicy` 合成同一个 Action envelope：默认 `exitCode=0` 为 `status=pass` 并选择 `success`，非零或 timeout 为 `status=failure` 并在 Retry 耗尽后选择 `failure`。stderr 非空本身不代表失败，除非显式配置 `failOnStderr`。

Shell `result.json` 只有在配置 parser 和 `jsonSchema` 后存在。stdout/stderr 保存在 `result` 或流式日志存储中，不写入 State。canceled 不选择任何 outlet。

### 15.2 If

If Input 可以是用户定义的任意 object。规则编辑器和 Advanced JS 编译为同一个 `ConditionSpec`：

```ts
type ConditionSpec =
  | { mode: "rules"; combinator: "all" | "any"; rules: ConditionRule[] }
  | { mode: "expression"; expression: ExpressionSpec };
```

If 只读取 `input`，返回 `{ matched, outlet }`，选择 `true` 或 `false` outlet。

### 15.3 Parallel 与 Join

Parallel 为每个 branch 创建 scope 和 Token。所有 branch 从同一 parent State Snapshot fork，各自维护 overlay；兄弟分支不能看到彼此未 Join 的 State Patch。

```mermaid
flowchart TB
    S1["Parent State Snapshot v1"] --> P["Parallel"]
    P --> A["Branch A overlay"]
    P --> B["Branch B overlay"]
    A --> J["Join Arrivals"]
    B --> J
    J --> R["Reducer merge"]
    R --> S2["Joined State Snapshot v2"]
```

Join Output 支持 `objectByBranch`、`array`、`select` 和 typed `mapping`。需要任意 JavaScript reduce 时只允许纯、固定 branch 顺序的表达式。

### 15.4 Loop

Loop 支持 `while` 和 `forEach`。每个 iteration 创建独立 Execution、Input、Output 和 scope metadata。Accumulator 通过显式 Loop mapping 或 scoped State channel 传递，不能覆盖上一轮 Output。

## 16. 原子完成、状态迁移和 Retry

Handler 返回 typed outcome：

```ts
type NodeExecutionOutcome<TOutput> =
  | {
      status: "succeeded";
      output: TOutput;
      selectedOutlets: string[];
    }
  | {
      status: "failed";
      output: TOutput;
      error: ExecutionError;
      retryable: boolean;
      selectedOutlets: ["failure"];
    }
  | {
      status: "waiting";
      output?: TOutput;
      reason: WaitingReason;
      selectedOutlets: [];
    }
  | {
      status: "canceled";
      output?: TOutput;
      error?: ExecutionError;
      selectedOutlets: [];
    };
```

Agent 的 `turn/completed` 表示 connector turn 已结束；Runtime MCP structured result 提供业务 Output；Agent Handler 把两者合成为 `NodeExecutionOutcome`。Run Service 只依赖 typed outcome，不解析 CLI report。

当 connector timeout、崩溃或缺失 MCP report 时，Agent Handler 生成系统 failure envelope，保证失败 attempt 仍有统一的 `summary/error` Output 可供 Trace 和 failure branch 使用。

失败 attempt 也保存 Output Packet，因此 failure 下游可以通过 `source.output.summary`、`source.output.error` 和 optional `source.output.result` 读取诊断信息。若还允许 Retry，该 attempt 不传播 Token；只有最终失败 attempt 才沿 `failure` edge 推进。

最终完成路径必须原子提交：

```text
validate output
evaluate and validate stateWrites
transaction {
  persist Output Packet
  append State Updates and materialize Snapshot when needed
  mark Execution succeeded or failed
  consume input Token when present
  create Tokens for selected success/failure outlet when routable
  append node.completed event
}
```

Retry 规则：

- 已保存 Input Packet 时默认复用同一 Input。
- 新 attempt 创建新的 Execution ID，不覆盖旧记录。
- Retry 在 outlet routing 之前执行，失败 attempt 不重复触发 failure branch。
- 外部副作用必须使用 `executionId + toolCallId` idempotency key。
- 无法确认副作用是否完成时进入 `needs_attention`，不能盲目重试。

## 17. 崩溃恢复

可恢复的是持久化的状态机和数据版本，不是进程内调用栈。

```mermaid
flowchart TB
    VERSION["Workflow Version"] --> RECOVERY["Recovery"]
    TOKENS["Pending or Claimed Tokens"] --> RECOVERY
    EXECUTIONS["Node Executions"] --> RECOVERY
    PACKETS["Input and Output Packets"] --> RECOVERY
    STATES["State Updates and Snapshots"] --> RECOVERY
    SCOPES["Parallel and Loop Scopes"] --> RECOVERY
    EVENTS["Messages and Tool Calls"] --> RECOVERY
    RECOVERY --> SCHEDULER["Rebuild Scheduler"]
```

恢复决策：

- `succeeded` Execution 使用已保存 Output，不重新执行。
- `pending` Token 重新进入调度队列。
- 已有 Input Packet 的 orphaned Execution 按 Retry Policy 创建新 attempt。
- Codex connector 保存 threadId/turnId；若 App Server 支持查询，则重新订阅或读取 completed result。
- 普通 Shell 子进程无法可靠重连时标记 orphaned，再按幂等策略决定重试。
- 下游 Input 尚未生成时，使用 Token 的 sourceExecutionId、stateSnapshotId 和冻结 Binding 重建。

## 18. 持久化模型

目标 Store 至少包含：

- `workflow_versions`
- `runs`
- `flow_tokens`
- `node_executions`
- `data_packets`
- `state_updates`
- `state_snapshots`
- `control_scopes`
- `join_arrivals`
- `run_events`
- `agent_messages`
- `agent_turn_reports`
- `tool_calls`
- `artifacts`

关键关联：

```mermaid
erDiagram
    WORKFLOW_VERSION ||--o{ RUN : executes
    RUN ||--o{ FLOW_TOKEN : owns
    RUN ||--o{ NODE_EXECUTION : owns
    NODE_EXECUTION ||--|| DATA_PACKET : input
    NODE_EXECUTION ||--o| DATA_PACKET : output
    NODE_EXECUTION }o--|| STATE_SNAPSHOT : reads
    NODE_EXECUTION ||--o{ STATE_UPDATE : writes
    FLOW_TOKEN }o--|| NODE_EXECUTION : source
    RUN ||--o{ CONTROL_SCOPE : scopes
```

Input/Output Packet 和 Snapshot 是数据真相；Trace 是可查询投影，不能反向作为执行输入。

## 19. 完整示例：Start → Agent → If / Failure Handler

```json
{
  "schemaVersion": "0.3",
  "id": "security_review",
  "name": "Security review",
  "state": {
    "channels": {
      "findings": {
        "schema": {
          "type": "array",
          "items": { "type": "object" }
        },
        "initial": [],
        "scope": "run",
        "reducer": { "kind": "append", "input": "items" }
      }
    }
  },
  "nodes": [
    {
      "id": "start",
      "type": "start",
      "name": "Manual start",
      "config": {
        "trigger": "manual",
        "inputSchema": {
          "type": "object",
          "properties": {
            "message": { "type": "string" },
            "projectPath": { "type": "string" },
            "riskThreshold": { "type": "number", "default": 80 }
          },
          "required": ["message", "projectPath"],
          "additionalProperties": false
        },
        "output": { "mode": "passthrough" }
      },
      "io": {
        "inputSchema": {
          "type": "object",
          "properties": {
            "message": { "type": "string" },
            "projectPath": { "type": "string" },
            "riskThreshold": { "type": "number" }
          },
          "required": ["message", "projectPath", "riskThreshold"],
          "additionalProperties": false
        },
        "bindings": [],
        "outputSchema": {
          "type": "object",
          "properties": {
            "message": { "type": "string" },
            "projectPath": { "type": "string" },
            "riskThreshold": { "type": "number" }
          },
          "required": ["message", "projectPath", "riskThreshold"],
          "additionalProperties": false
        }
      }
    },
    {
      "id": "security_agent",
      "type": "agent",
      "name": "Security agent",
      "config": {
        "agentProfileId": "codex-default",
        "connector": "codex-app-server",
        "result": {
          "mode": "structuredRequired"
        }
      },
      "io": {
        "inputSchema": {
          "type": "object",
          "properties": {
            "prompt": { "type": "string" },
            "data": { "type": "object" },
            "workspace": {
              "type": "object",
              "properties": { "root": { "type": "string" } },
              "required": ["root"],
              "additionalProperties": false
            }
          },
          "required": ["prompt", "workspace"],
          "additionalProperties": false
        },
        "bindings": [
          {
            "target": "/prompt",
            "value": {
              "kind": "template",
              "source": "{{ source.output.message }}"
            }
          },
          {
            "target": "/data",
            "value": { "kind": "path", "source": "source.output" }
          },
          {
            "target": "/workspace/root",
            "value": {
              "kind": "path",
              "source": "source.output.projectPath"
            }
          }
        ],
        "outputSchema": {
          "type": "object",
          "properties": {
            "status": {
              "enum": ["pass", "failure", "partial", "blocked"]
            },
            "summary": { "type": "string" },
            "result": {
              "type": "object",
              "properties": {
                "risk": { "type": "number" },
                "findings": {
                  "type": "array",
                  "items": { "type": "object" }
                }
              },
              "required": ["risk", "findings"],
              "additionalProperties": false
            },
            "error": {
              "type": "object",
              "properties": {
                "code": { "type": "string" },
                "message": { "type": "string" },
                "retryable": { "type": "boolean" }
              },
              "required": ["code", "message", "retryable"],
              "additionalProperties": false
            }
          },
          "required": ["status", "summary"],
          "additionalProperties": false,
          "allOf": [
            {
              "if": {
                "properties": { "status": { "const": "pass" } },
                "required": ["status"]
              },
              "then": { "required": ["result"] }
            },
            {
              "if": {
                "properties": { "status": { "const": "failure" } },
                "required": ["status"]
              },
              "then": { "required": ["error"] }
            }
          ]
        },
        "stateWrites": [
          {
            "channel": "findings",
            "applyOn": ["success"],
            "value": {
              "kind": "path",
              "source": "output.result.findings"
            }
          }
        ]
      }
    },
    {
      "id": "risk_gate",
      "type": "if",
      "name": "Risk gate",
      "config": {
        "condition": {
          "mode": "expression",
          "expression": {
            "language": "javascript",
            "source": "input.risk >= input.threshold",
            "expectedType": "boolean"
          }
        }
      },
      "io": {
        "inputSchema": {
          "type": "object",
          "properties": {
            "risk": { "type": "number" },
            "threshold": { "type": "number" }
          },
          "required": ["risk", "threshold"],
          "additionalProperties": false
        },
        "bindings": [
          {
            "target": "/risk",
            "value": {
              "kind": "path",
              "source": "source.output.result.risk"
            }
          },
          {
            "target": "/threshold",
            "value": {
              "kind": "path",
              "source": "steps[\"start\"].output.riskThreshold"
            }
          }
        ],
        "outputSchema": {
          "type": "object",
          "properties": {
            "matched": { "type": "boolean" },
            "outlet": { "enum": ["true", "false"] }
          },
          "required": ["matched", "outlet"],
          "additionalProperties": false
        }
      }
    },
    {
      "id": "failure_handler",
      "type": "shell",
      "name": "Record agent failure",
      "config": {
        "successPolicy": {
          "allowedExitCodes": [0]
        }
      },
      "io": {
        "inputSchema": {
          "type": "object",
          "properties": {
            "command": { "type": "string" },
            "stdin": { "type": "string" }
          },
          "required": ["command", "stdin"],
          "additionalProperties": false
        },
        "bindings": [
          {
            "target": "/command",
            "value": { "kind": "literal", "value": "record-failure" }
          },
          {
            "target": "/stdin",
            "value": {
              "kind": "path",
              "source": "source.output.summary"
            }
          }
        ],
        "outputSchema": {
          "type": "object",
          "properties": {
            "status": { "enum": ["pass", "failure"] },
            "summary": { "type": "string" },
            "result": {
              "type": "object",
              "properties": {
                "exitCode": { "type": "number" },
                "processStatus": {
                  "enum": ["completed", "failed", "canceled", "timed_out"]
                },
                "stdout": { "type": "string" },
                "stderr": { "type": "string" }
              },
              "required": ["processStatus", "stdout", "stderr"],
              "additionalProperties": false
            }
          },
          "required": ["status", "summary", "result"],
          "additionalProperties": false
        }
      }
    }
  ],
  "edges": [
    {
      "id": "start_to_agent",
      "from": "start",
      "to": "security_agent",
      "outlet": "default"
    },
    {
      "id": "agent_to_gate",
      "from": "security_agent",
      "to": "risk_gate",
      "outlet": "success"
    },
    {
      "id": "agent_failure_to_handler",
      "from": "security_agent",
      "to": "failure_handler",
      "outlet": "failure"
    }
  ],
  "settings": {
    "maxConcurrency": 4,
    "defaultTimeoutSec": 600,
    "workspaceMode": "isolatedPerRun"
  }
}
```

## 20. Compiler 错误与运行时错误

典型发布错误：

- `START_NODE_REQUIRED`
- `START_NODE_HAS_INCOMING_EDGE`
- `INPUT_BINDING_REQUIRED`
- `INPUT_BINDING_TYPE_MISMATCH`
- `DATA_REFERENCE_NOT_UPSTREAM`
- `DATA_REFERENCE_BRANCH_AMBIGUOUS`
- `OUTPUT_SCHEMA_INVALID`
- `EXPRESSION_NON_DETERMINISTIC`
- `STATE_CHANNEL_UNDECLARED`
- `STATE_CONCURRENT_REPLACE`
- `OUTLET_UNDECLARED`
- `ACTION_OUTLET_INVALID`
- `JOIN_OUTPUT_SCHEMA_MISMATCH`

典型运行错误：

- `START_INPUT_VALIDATION_FAILED`
- `INPUT_BINDING_EVALUATION_FAILED`
- `INPUT_SCHEMA_VALIDATION_FAILED`
- `OUTPUT_SCHEMA_VALIDATION_FAILED`
- `STATE_PATCH_VALIDATION_FAILED`
- `TOKEN_CLAIM_LOST`
- `EXECUTION_ORPHANED`
- `EXTERNAL_EFFECT_UNKNOWN`

## 21. 安全与敏感数据

- Secret 只通过 reference 绑定，由 Executor 在最后边界解析，不进入 Packet、State 或表达式上下文。
- Schema 支持 `writeOnly` 和 `x-sensitive`；Trace 按 JSON Pointer 脱敏。
- Artifact 传 reference，不把文件内容复制进 Input、Output 或 State。
- Runtime metadata 只开放白名单字段。
- Expression sandbox 无网络、文件系统和 module loading。

## 22. Deprecated 设计

以下设计从 `0.3` 删除，不提供兼容：

- 顶层 `WorkflowDsl.inputSchema`、`WorkflowDsl.inputs`。
- 表达式中的 `workflow.input`、`inputs.*`。
- Token 内的业务 payload、`token.value` 和 Data Packet reference。
- Edge 上的普通字段映射和 `tokenTransform`。
- 裸 `nodes[id].output` 且不区分 execution/scope 的读取方式。
- If、Prompt、模板各自维护独立表达式解析器。
- 节点直接修改共享 JavaScript object。
- Agent CLI report 驱动状态迁移。
- Agent/Shell 使用 `default` outlet，或同时维护 `onError/continueOnError` 与 failure edge。
- 未经 Schema 校验的 `unknown` Output 传播到下游。

替代关系：

| Deprecated | `0.3` 替代方案 |
|---|---|
| 顶层 Workflow 输入 | Start Node Input 与 Output |
| `workflow.input.x` | `source.output.x` 或 `steps["start"].output.x` |
| Token payload | Source Execution Output Packet |
| Edge mapping | 目标节点 Input Binding |
| 可变 Global Object | State Snapshot + stateWrites + reducer |
| CLI report | `turn/completed` + Runtime MCP result + typed outcome |
| `default` + `onError` | Action Node `success/failure` outlets |

## 23. 实现位置与验收

当前代码映射：

- DSL、Packet、Snapshot、Token 与 Execution 类型：`src/shared/types.ts`。
- Node Definition：`src/main/nodes/core/node-definitions.ts`。
- JSON Schema 2020-12：`src/main/nodes/core/json-schema.ts`。
- Binding、Prompt template 与受限 JavaScript：`src/main/nodes/core/evaluator.ts`。
- Start、If、Parallel、Join、Loop、Approval、Report 调度和原子状态迁移：`src/main/runs/run-service.ts`。
- Agent 与 Shell typed executor：`src/main/nodes/agent/`、`src/main/nodes/shell/`。
- SQLite Packet、Snapshot、Update、Token、Scope 与 Join Arrival：`src/main/store/json-store.ts`。
- Workflow 编译与发布校验：`src/main/workflows/`。

自动化验收包含：

- Start passthrough/mapping 和非法 payload 测试。
- Binding path、template、expression 与 Schema mismatch 测试。
- Agent Runtime MCP structured result 到下游 If/Agent/Shell 的真实 E2E。
- Agent/Shell success/failure 连线、Retry 前置和 unhandled failure 测试。
- Output、State、Token 原子提交和崩溃注入测试。
- Retry 固定 Input Packet 测试。
- Parallel branch patch merge、非空 base 和 reducer 测试。
- Loop iteration Input/Output 不串写测试。
- Expression sandbox escape、超时和非确定性 API 测试。
- Codex App Server `initialize → thread/start → turn/start → turn/completed` 真实 E2E；通过 `RUN_CODEX_E2E=1` 显式运行。

## 24. 外部设计参考

本设计吸收但不照搬以下开源系统：

- [n8n Data Mapping](https://docs.n8n.io/data/data-mapping/data-mapping-ui/)：Inspector 字段拖拽和表达式映射。
- [Windmill Flow Architecture](https://www.windmill.dev/docs/flows/architecture)：目标 step 拥有 input transform，表达式运行在受限 JavaScript 环境。
- [Windmill JSON Schema](https://www.windmill.dev/docs/core_concepts/json_schema_and_parsing)：以 JSON Schema 描述参数与 UI。
- [LangGraph StateGraph](https://docs.langchain.com/oss/javascript/langgraph/graph-api)：State channel、partial update 和 reducer。
- [Node-RED Messages and Context](https://nodered.org/docs/user-guide/messages)：消息传递与不同生命周期 context。
- [Temporal Data Converter](https://docs.temporal.io/develop/typescript/converters-and-encryption)：持久化 payload、确定性和外部副作用边界。

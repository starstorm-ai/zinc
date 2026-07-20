# Workflow 表达式 API

本文面向 Workflow 作者，说明如何在 Input parameters、If、Loop、State Writes、Start Output Mapping 和 Join Mapping 中读取数据与编写表达式。

实现依据：`src/main/nodes/core/evaluator.ts`。本文描述当前可用能力，不包含尚未实现的设计。

## 1. 快速开始

在 Input parameters 中优先使用可视化选项：

- `Enter a value`：直接填写固定值。
- `Use earlier output`：从列表选择上游节点和参数，不需要写表达式。
- `Use an expression`：需要计算、组合文本或提供回退值时使用。

常见表达式：

```js
source.output.task
```

```js
steps["start"].output.task
```

```js
coalesce(source?.output?.task, steps["start"]?.output?.task, "No task")
```

```js
`Review this task: ${source.output.task}`
```

```js
({ task: source.output.task, cwd: runtime.workspaceRoot })
```

## 2. 表达式语法

表达式使用受限的 JavaScript 语法，并且只能写一个表达式，不能写多条语句。

支持的常用语法：

```js
// 属性与数组访问
source.output.items[0]
steps["security-agent"].output.risk

// 比较与逻辑运算
input.score >= 80 && input.enabled === true

// 三元表达式
input.passed ? "ready" : "needs review"

// 空值处理和可选链
source?.output?.task ?? "Fallback"

// 数组与对象
[input.first, input.second]
({ name: input.name, count: len(input.items) })

// 字符串组合
`Task: ${source.output.task}`
```

表达式返回值必须是 JSON 值：

- string
- number
- boolean
- null
- array
- object

不能返回 `undefined`、function、symbol 或 bigint。

## 3. 数据源

### 3.1 `source`

直接触发当前节点的上一个 Execution。

```ts
source?: {
  executionId: string;
  nodeId: string;
  output: JsonValue;
}
```

示例：

```js
source.output.task
source.output.risk
source.output.files
source.nodeId
```

对于 Agent 节点，`source.output` 已经是 Runtime MCP `submit_result.result` 的值，并且已通过该 Agent 的 `io.outputSchema` 校验。不要再加一层 `.result`；`submit_result.status` 和 `submit_result.summary` 是 Execution/Trace 元数据，不在这里。

适合读取直接相连的上一步。Start 节点或没有来源 Token 的执行中，`source` 可能不存在；不确定时使用可选链：

```js
source?.output?.task
```

### 3.2 `steps`

按节点 ID 读取当前执行可见的已完成上游节点。

```ts
steps: Record<string, {
  executionId: string;
  status: string;
  output: JsonValue;
}>
```

示例：

```js
steps["start"].output.task
steps["security-agent"].output.risk
steps["build"].status
```

节点 ID 可能包含 `-` 等字符，因此推荐始终使用方括号：

```js
steps["security-agent"]
```

直接上一步优先使用 `source.output`；需要跨过中间节点读取更早的上游结果时使用 `steps["node-id"].output`。

### 3.3 `state`

读取 Workflow 显式声明并写入的共享状态快照。

```ts
state: {
  run: Record<string, JsonValue>;
  scope: Record<string, JsonValue>;
}
```

示例：

```js
state.run.owner
state.run.retryCount
state.scope.branchResult
```

- `state.run`：当前 Run 的共享数据。
- `state.scope`：当前 Parallel、Loop 或控制作用域的数据。

State 不是所有节点 Output 的自动集合。只有显式 `stateWrites` 写入的数据才能从这里读取。

### 3.4 `input`

当前节点已经解析并通过 Schema 校验的输入参数。

```js
input.task
input.score >= 80
input.items.length > 0
```

Input Binding 阶段正在构造 `input`，因此该阶段不能依赖当前节点自己的 `input`。`input` 主要用于节点逻辑、If、Loop、Start Output Mapping 和 State Writes。

### 3.5 `output`

当前节点刚生成的输出。主要用于 State Writes：

```js
output.risk >= 80
output.findings
```

Input Binding 和节点执行前不存在 `output`。

### 3.6 `runtime`

当前运行的只读元数据。

```ts
runtime: {
  runId: string;
  nodeId: string;
  executionId: string;
  attempt: number;
  workspaceRoot: string;
}
```

示例：

```js
runtime.workspaceRoot
runtime.attempt > 1
runtime.nodeId
```

### 3.7 `branch`

Parallel branch 中可用：

```ts
branch?: { id: string }
```

```js
branch.id
```

### 3.8 `loop`

Loop 执行中可用：

```ts
loop?: {
  iteration: number;
  item?: JsonValue;
  accumulator?: JsonValue;
}
```

示例：

```js
loop.iteration
loop.item
loop.item.name
```

### 3.9 `arrivals`

Join expression mapping 中可用，按 branch ID 排序：

```ts
arrivals: Array<{
  branchId: string;
  status: string;
  output: JsonValue;
}>
```

示例：

```js
arrivals.map(item => item.output)
```

```js
arrivals.find(item => item.status === "succeeded")?.output ?? null
```

## 4. 不同阶段可用的数据

| 使用位置 | 可用数据 |
|---|---|
| Input parameters | `source`、`steps`、`state`、`branch`、`loop`、`runtime` |
| Start Output Mapping | `input`、`runtime` |
| If / Loop / Node Logic | `input`、`state`、`branch`、`loop`、`runtime` |
| State Writes | `input`、`output`、`state`、`branch`、`loop`、`runtime` |
| Join Mapping | `arrivals` |

不要仅因为某个变量在其他节点中可用，就假设它在当前阶段也存在。

## 5. 内置函数

### 5.1 `coalesce(...values)`

返回第一个不是 `null` 或 `undefined` 的值。

```js
coalesce(source?.output?.task, steps["start"]?.output?.task, "Fallback")
```

空字符串、`false` 和 `0` 都是有效值，不会被跳过。

### 5.2 `len(value)`

返回字符串长度、数组长度或对象的顶层 key 数量；其他值返回 `0`。

```js
len("hello")          // 5
len(input.items)      // 数组长度
len(input.metadata)   // 顶层 key 数量
```

### 5.3 `has(object, key)`

判断对象是否包含指定 key。

```js
has(source.output, "findings")
has(input.metadata, "owner")
```

### 5.4 `match(value, pattern)`

把 `value` 转成字符串，并使用正则表达式字符串匹配。

```js
match(input.branch, "^(main|release/)")
match(source.output.severity, "error|critical")
```

无效的正则表达式会使当前表达式失败。

### 5.5 `json(value)`

将 JSON 值转换成字符串。

```js
json(source.output)
`Result: ${json(source.output)}`
```

### 5.6 `math`

提供确定性的数学函数：

| API | 说明 |
|---|---|
| `math.abs(value)` | 绝对值 |
| `math.ceil(value)` | 向上取整 |
| `math.floor(value)` | 向下取整 |
| `math.round(value)` | 四舍五入 |
| `math.max(...values)` | 最大值 |
| `math.min(...values)` | 最小值 |

```js
math.round(input.score)
math.max(input.current, input.minimum)
```

全局 `Math` 不可用，请使用小写的 `math`。

### 5.7 `time.parse(value)`

解析日期字符串并返回 Unix 毫秒时间戳。

```js
time.parse(input.createdAt)
time.parse(input.deadline) > time.parse(input.createdAt)
```

全局 `Date` 不可用。推荐输入 ISO 8601 时间，例如 `2026-07-18T12:00:00Z`。

## 6. 常见场景

### Agent Task 使用上一步参数

简单选择时不需要表达式，在 UI 中选择：

```text
Use earlier output → Previous step · Start · task
```

需要添加说明时：

```js
`Please review the following task:\n\n${source.output.task}`
```

### Agent 工作目录

```js
"/Users/example/project"
```

Agent 的 `cwd` 通常通过 Inspector 的目录选择弹窗设置，不从 Start 参数读取。

### 提供回退值

```js
coalesce(source?.output?.language, "TypeScript")
```

### 构造对象参数

```js
({
  task: steps["start"].output.task,
  cwd: runtime.workspaceRoot,
  attempt: runtime.attempt
})
```

### If 条件

```js
input.testsFailed === 0 && input.coverage >= 80
```

### Loop 条件

```js
loop.iteration < 3 && input.done !== true
```

### Join 合并成功结果

```js
arrivals
  .filter(item => item.status === "succeeded")
  .map(item => item.output)
```

### State Write 条件

```js
output.risk >= 80 && has(output, "findings")
```

## 7. Path、Expression 与 Template 的区别

### Path

直接读取一个值，不执行计算。UI 中的 `Use earlier output` 会生成 Path。

```text
source.output.task
```

### Expression

执行计算并返回 JSON 值。UI 中的 `Use an expression` 使用这种模式。

```js
`Task: ${source.output.task}`
```

### Template

Template 是旧版 DSL 和高级配置仍支持的字符串形式：

```text
Task: {{ source.output.task }}
```

每个 `{{ ... }}` 内部仍使用同一套表达式 API。新建 Input parameter 推荐使用 Path 或 Expression，普通用户不需要手写 Template。

## 8. 安全与执行限制

- 表达式只读，不能修改 Workflow 数据。
- 只能同步执行，不支持异步任务。
- 源码最大长度为 16,384 个字符。
- 单次执行超时为 50ms。
- 字符串或 WASM 动态代码生成被禁用。
- 不提供网络、文件系统、环境变量或模块加载能力。
- 表达式结果必须可以序列化为 JSON。

以下全局对象不可用：

```text
Date
Math
Intl
performance
crypto
process
require
```

不要使用：

```js
Date.now()
Math.random()
process.env.API_KEY
require("fs")
fetch("https://example.com")
```

表达式也不能用构造器或动态代码绕过 sandbox。

## 9. 错误说明

| 错误 | 含义 | 处理方式 |
|---|---|---|
| `BINDING_SOURCE_MISSING` | 必填 Input parameter 的来源不存在 | 检查连线、节点 ID和字段名，或将参数设为 optional |
| `EXPRESSION_TOO_LARGE` | 表达式超过 16,384 字符 | 拆分逻辑或减少内联数据 |
| `EXPRESSION_RESULT_NOT_JSON` | 返回值不是 JSON | 返回 string、number、boolean、null、array 或 object |
| `ReferenceError` | 使用了不存在的变量或禁止的 API | 检查当前阶段可用数据与变量名 |
| `SyntaxError` | JavaScript 表达式语法错误 | 确保只写一个表达式，不写 `return` 或多条语句 |
| execution timed out | 表达式执行超过 50ms | 移除大循环或复杂计算 |

当来源可能不存在时，优先使用可选链和回退值：

```js
coalesce(steps["optional-step"]?.output, null)
```

## 10. 速查表

| 需求 | 推荐写法 |
|---|---|
| 直接上一步字段 | `source.output.field` |
| 指定上游节点字段 | `steps["node-id"].output.field` |
| Start 参数 | `steps["start"].output.task` |
| 共享 Run 数据 | `state.run.field` |
| 当前工作目录 | `runtime.workspaceRoot` |
| 回退值 | `coalesce(value, fallback)` |
| 安全读取可选字段 | `value?.nested?.field` |
| 字符串组合 | `` `Text: ${value}` `` |
| 数量 | `len(value)` |
| 正则匹配 | `match(value, "pattern")` |
| 构造对象 | `({ key: value })` |
| Join 分支输出 | `arrivals.map(item => item.output)` |

# Workflow Binding 与表达式

本文面向 Workflow 作者，描述当前 `FieldBinding` 和 Node VM 表达式能力。实现位于 `packages/oss/execution-engine/src/evaluation/evaluator.ts` 和 `packages/oss/platform-node/src/environment/expression/node-vm-expression-evaluator.ts`。

## 1. Binding 类型

### Literal

直接写固定 JSON 值：

```json
{ "target": "/command", "value": { "kind": "literal", "value": "npm" } }
```

### Path

读取上下文中的一个值：

```json
{ "target": "/prompt", "value": { "kind": "path", "source": "source.output.task" } }
```

Path 支持点号、数组下标和字符串 key：

```text
source.output.items[0]
steps["planner"].output.task
state.run.summary
runtime.workspaceRoot
```

### Expression

执行一个受限 JavaScript 表达式：

```json
{
  "target": "/prompt",
  "value": {
    "kind": "expression",
    "language": "javascript",
    "source": "`Review: ${source.output.task}`"
  }
}
```

### Template

在文本中插入表达式结果：

```json
{
  "target": "/prompt",
  "value": {
    "kind": "template",
    "source": "Review {{ source.output.task }} in {{ runtime.workspaceRoot }}"
  }
}
```

非字符串值会使用 `JSON.stringify`；`null` 渲染为空字符串。

### Default

不写该字段，让 Input Schema/default 或其他构造阶段处理：

```json
{ "target": "/optional", "value": { "kind": "default" }, "optional": true }
```

## 2. Target

`target` 是 RFC 6901 JSON Pointer：

```text
/prompt
/options/model
/items/0
```

`~1` 表示 `/`，`~0` 表示 `~`。同一节点不能有重复 target。空字符串 `""` 表示绑定整个 Input。

## 3. Evaluation Context

```ts
interface EvaluationContext {
  source?: {
    attemptId: string;
    nodeId: string;
    output: JsonValue;
  };
  steps: Record<string, {
    attemptId: string;
    status: string;
    output: JsonValue;
  }>;
  state: {
    run: Record<string, JsonValue>;
    scope: Record<string, JsonValue>;
  };
  input?: JsonValue;
  output?: JsonValue;
  arrivals?: JsonValue[];
  branch?: { id: string };
  loop?: {
    iteration: number;
    item?: JsonValue;
    accumulator?: JsonValue;
  };
  runtime: {
    runId: string;
    nodeId: string;
    attemptId: string;
    attempt: number;
    workspaceRoot: string;
  };
}
```

常用数据源：

- `source.output`：直接触发当前节点的 Attempt Output。
- `steps["id"].output`：当前执行范围中某节点的最近 Output。
- `state.run` / `state.scope`：当前 State Snapshot。
- `runtime.workspaceRoot`：Harness 注入的工作目录。
- `input` / `output`：State Write 或条件求值阶段的当前值。
- `branch` / `loop` / `arrivals`：高级控制流上下文；对应 Pro 能力未安装时不会出现。

Agent 的 `source.output` 已经是 `submit_result.result`，不要再读取 `.result`。Agent 的 status/summary 属于 Trace 元数据。

## 4. 当前允许的 Path/Template 根

Workflow Validator 对 Path Binding 接受：

```text
source.output
steps[...]
state.run
state.scope
runtime
branch
loop
```

Template 插值接受 `source`、`steps`、`state`、`runtime`、`branch`、`loop`。`input`、`output` 和 `arrivals` 主要供执行内部的 expression/condition/state-write 阶段使用，不应作为普通 Input Path Binding。

## 5. 表达式示例

```js
source.output.score >= 80
```

```js
source?.output?.task ?? "No task"
```

```js
({ task: source.output.task, cwd: runtime.workspaceRoot })
```

```js
[source.output.first, source.output.second]
```

```js
loop.iteration < 5 && output.passed !== true
```

表达式必须返回 JSON 值：string、number、boolean、null、array 或 plain object。`undefined`、function、symbol 和 bigint 会返回 `EXPRESSION_RESULT_NOT_JSON`。

当前没有 `coalesce()`、`len()`、`match()` 等自定义 helper；不要把普通 JavaScript 或未来规划写成稳定 API。

## 6. 安全限制

- 使用 Node `vm` 的隔离 context。
- 默认执行超时 50ms。
- Context 在执行前 structured clone 并递归冻结。
- 禁止字符串代码生成和 WebAssembly code generation。
- 不注入文件系统、网络、process、require 或模块加载能力。
- 结果经过 JSON 序列化验证。

该隔离适合 Workflow 表达式，但不是运行不受信任第三方代码的完整 OS sandbox。

## 7. 错误

| 错误 | 含义 |
|---|---|
| `BINDING_SOURCE_MISSING` | 必填 Binding 没有解析出值 |
| `INVALID_JSON_POINTER` | target 不是合法 JSON Pointer |
| `EXPRESSION_RESULT_NOT_JSON` | 结果无法作为 JSON 保存 |
| `INITIAL_NODE_INPUT_INVALID` | 首次 Input 不符合 Schema |
| `NODE_INPUT_INVALID` | 下游 Binding 结果不符合 Schema |

Validation 阶段还会检查重复 target、Required 字段缺 Binding、静态 literal 类型、Path 来源类型和 Template 根名称。

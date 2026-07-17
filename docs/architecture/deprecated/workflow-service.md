# Workflow Service 技术实现与代码设计

> **Deprecated for target design:** 本文只描述当前 DSL `0.2` 实现，用于迁移审计，不再作为新功能设计依据。Workflow `0.3` 的唯一目标契约见 `../workflow-dataflow.md`；新模型由 Start Node 接收外部 payload，顶层不再定义 Workflow Input。

日期：2026-07-15

版本边界：当前 compiler 和 validator 只接受 breaking `schemaVersion: "0.2"`。结构化 If/Parallel/Join/Loop 约束见 `control-flow-orchestration.md`。

下一版本设计：typed Node Input/Output、Start Node、Input Binding、统一 JavaScript expression context、纯控制 Token 和 versioned State Snapshot 已形成 breaking DSL `0.3` 目标设计，见 `../workflow-dataflow.md`。该设计尚未落地，当前 Service 不接受 `0.3`，不要把目标结构写入现有 draft。

Agent 结果边界：DSL `0.2` 删除旧 `harness` 字段，新增 `result` contract 和 Runtime MCP capability 校验，见 `../runtime-mcp-result.md`。旧字段不会被归一化兼容，validator 会明确拒绝。

本文档描述当前 `src/main/workflows/workflow-service.ts` 和 `src/main/workflows/workflow-validator.ts` 的实现。历史设计中尚未落地的 repository、template、独立 schema 文件等内容不再作为当前行为描述。

## 1. 职责边界

Workflow Service 负责工作流定义的生命周期和发布前校验：

- Workflow CRUD：创建、读取、更新、删除、复制、归档。
- Draft Graph 编辑：增删改节点，增删改边。
- UI Graph 与 Execution DSL 的转换。
- Workflow DSL 校验：基础 schema、节点配置、边合法性、控制流约束、模板变量引用。
- Workflow version 管理：发布时生成不可变版本快照。
- Workflow 导入导出。

明确不做：

- 不创建 run。
- 不调度节点。
- 不执行 agent、shell 或 verify 命令。
- 不保存节点运行日志。
- 不解析 CLI 输出。
- 不创建、删除、合并 Git worktree。

Run Service 只读取发布后的 immutable workflow version。Workflow Service 不反向调用 Run Service、Agent Runtime Service、Setup Service 或 Git Service。

## 2. 依赖关系

当前实现依赖：

- `StorePort`：读写 workflows、versions、runs、runNodes、events。
- `createId` / `nowIso`：生成 id 和时间戳。
- `createDefaultWorkflowGraph`：创建默认 draft graph。
- `zod`：校验 DSL 基础结构。

当前实现不依赖：

- Run Service。
- Agent Runtime Service。
- Setup Service。
- Git Service。
- node-pty/execa。
- 独立 workflow repository 或 schema 文件目录。

## 3. 核心概念

### 3.1 Draft Workflow

用户在画布上编辑的可变版本，存储在 `WorkflowRecord.draftGraphJson`。Draft 可以保存多次，不保证可执行。

### 3.2 UI Graph

UI Graph 是画布形态，包含节点位置：

```ts
interface UiWorkflowGraph {
  id: string;
  name: string;
  nodes: Array<WorkflowNode & { x: number; y: number }>;
  edges: WorkflowEdge[];
  inputs: WorkflowDsl["inputs"];
  settings: WorkflowDsl["settings"];
}
```

### 3.3 Execution DSL

Execution DSL 是发布和运行使用的结构化定义，不包含 `x/y` 位置。

### 3.4 Published Workflow Version

发布时 Workflow Service 将 draft graph 编译成 DSL，校验通过后写入 `WorkflowVersionRecord`。每次发布生成一个新的 version number。

## 4. 数据模型

类型定义以 `src/shared/types.ts` 为准：

```ts
type WorkflowStatus = "draft" | "published" | "archived";

interface WorkflowRecord {
  id: string;
  name: string;
  description?: string;
  status: WorkflowStatus;
  draftGraphJson: UiWorkflowGraph;
  createdAt: string;
  updatedAt: string;
}

interface WorkflowVersionRecord {
  id: string;
  workflowId: string;
  version: number;
  graphJson: UiWorkflowGraph;
  dslJson: WorkflowDsl;
  validationJson: WorkflowValidationResult;
  createdAt: string;
}

interface WorkflowExportFile {
  workflow: WorkflowRecord;
  versions: WorkflowVersionRecord[];
}
```

当前 SQLite-backed store 使用的集合包括：

- `workflows`
- `versions`
- `runs`
- `runNodes`
- `events`
- `agentProfiles`

删除 workflow 时，当前实现会同步删除该 workflow 的 versions、runs，并清理残留 runNodes/events。

## 5. Workflow DSL

```ts
interface WorkflowDsl {
  schemaVersion: "0.2";
  id: string;
  name: string;
  inputs: Record<string, { type: string; required?: boolean; default?: unknown }>;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  settings: WorkflowSettings;
}

interface WorkflowNode {
  id: string;
  type:
    | "start"
    | "agent"
    | "shell"
    | "if"
    | "parallel"
    | "join"
    | "loop"
    | "approval"
    | "report"
    | "verify";
  name: string;
  config: Record<string, unknown>;
  timeoutSec?: number;
  retry?: RetryPolicy;
}

interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  outlet?: "default" | "true" | "false" | string;
}

interface WorkflowSettings {
  maxConcurrency: number;
  defaultTimeoutSec: number;
  workspaceMode: "shared" | "isolatedPerRun" | "isolatedPerBranch";
}
```

## 6. 边的表达方式

DSL 使用独立的 `edges` 数组表达节点之间的连接。节点本身不保存下游节点。

```json
{
  "nodes": [
    { "id": "start", "type": "start", "name": "Start", "config": {} },
    { "id": "plan", "type": "agent", "name": "Plan", "config": {} },
    { "id": "verify", "type": "verify", "name": "Verify", "config": {} }
  ],
  "edges": [
    { "id": "edge_start_plan", "from": "start", "to": "plan", "outlet": "default" },
    { "id": "edge_plan_verify", "from": "plan", "to": "verify", "outlet": "default" }
  ]
}
```

字段语义：

- `id`：edge 自身 id，未提供时由 `addEdge` 或 normalize 生成。
- `from`：源节点 id。
- `to`：目标节点 id。
- `outlet`：源节点出口。普通顺序流默认归一化为 `"default"`。

分支节点通过 `outlet` 表达出口：

```json
[
  { "id": "edge_if_true", "from": "check", "to": "fix", "outlet": "true" },
  { "id": "edge_if_false", "from": "check", "to": "report", "outlet": "false" }
]
```

`loop` 节点允许的 outlet 是 `"loop"`、`"done"`、`"default"`。其他节点可以使用 `"default"` 或自定义字符串，但当前 Run Service 主要消费 `if` 和 `loop` 的特殊 outlet。

## 7. 当前服务 API

当前 `WorkflowService` 暴露的方法：

```ts
class WorkflowService {
  ensureSeed(): Promise<void>;

  createDraft(input?: CreateWorkflowInput): Promise<WorkflowRecord>;
  listWorkflows(query?: { includeArchived?: boolean }): Promise<WorkflowRecord[]>;
  getWorkflow(id: string): Promise<WorkflowRecord>;
  updateDraft(id: string, graph: UiWorkflowGraph): Promise<WorkflowRecord>;

  addNode(workflowId: string, input: WorkflowNodeDraft): Promise<UiWorkflowGraph["nodes"][number]>;
  updateNode(workflowId: string, nodeId: string, patch: Partial<WorkflowNodeDraft>): Promise<UiWorkflowGraph["nodes"][number]>;
  deleteNode(workflowId: string, nodeId: string): Promise<WorkflowRecord>;

  addEdge(workflowId: string, input: WorkflowEdgeDraft): Promise<WorkflowEdge>;
  updateEdge(workflowId: string, edgeId: string, patch: Partial<WorkflowEdgeDraft>): Promise<WorkflowEdge>;
  deleteEdge(workflowId: string, edgeId: string): Promise<WorkflowRecord>;

  renameWorkflow(id: string, input: { name?: string; description?: string }): Promise<WorkflowRecord>;
  duplicate(id: string): Promise<WorkflowRecord>;
  archive(id: string): Promise<WorkflowRecord>;
  deleteWorkflow(id: string): Promise<{ ok: true }>;

  validateGraph(graph: UiWorkflowGraph): Promise<WorkflowValidationResult>;
  validateDraft(id: string): Promise<WorkflowValidationResult>;
  publish(id: string): Promise<WorkflowVersionRecord>;
  listVersions(workflowId: string): Promise<WorkflowVersionRecord[]>;
  getVersion(id: string): Promise<WorkflowVersionRecord>;

  exportWorkflow(id: string): Promise<WorkflowExportFile>;
  importWorkflow(file: WorkflowExportFile | WorkflowRecord | UiWorkflowGraph): Promise<WorkflowRecord>;
}
```

重要行为：

- `createDraft` 会复制传入 graph 或默认 graph，然后生成新的 workflow id。
- `updateDraft` 会强制保留原 workflow id，并把 workflow 状态从非 archived 设置为 draft。
- `updateNode` 修改 node id 时，会同步改写所有相关 edge 的 `from` / `to`。
- `deleteNode` 不允许删除 `start` 节点，并会删除连接到该节点的所有 edge。
- `addEdge` / `updateEdge` 会检查 `from` 和 `to` 对应节点存在。
- `archive` 不删除数据，只把状态设为 `archived`。
- `listWorkflows` 默认过滤 archived workflow，传 `includeArchived: true` 才返回归档项。
- `publish` 校验失败会抛出以换行拼接的 validation errors。

## 8. 归一化规则

`normalizeUiGraph` 会在保存、读取、编译前整理 graph：

- 过滤不支持的 node type。
- 如果没有 `start` 节点，自动插入 `{ id: "start", type: "start", name: "Start" }`。
- `id` 为空时生成 workflow id。
- `name` 为空时使用 `"Untitled workflow"`。
- `inputs` 为空时使用 `{}`。
- `settings.maxConcurrency` 默认 `2`。
- `settings.defaultTimeoutSec` 默认 `600`。
- `settings.workspaceMode` 默认 `"isolatedPerRun"`。
- node `name` 为空时使用 node type 首字母大写。
- node `x/y` 为空时使用 `0`，`addNode` 默认使用 `80, 80`。
- edge 会归一化 `id/from/to/outlet`，并过滤 `from` 或 `to` 不存在的 edge。
- edge `outlet` 为空时使用 `"default"`。

节点配置的默认值：

- `agent`：`executionMode` 默认 `"oneshot"`；字符串 prompt 会转成 `{ template }`；`result.submission` 默认 `"optional"`。
- `shell` / `verify`：`shell.kind` 默认 `"bash"`；`cwdStrategy` 默认 `"workspaceRoot"`。
- `if`：`expression` 默认 `"true"`。
- `loop`：`condition` 默认 `"false"`，`maxIterations` 默认 `1`。
- `parallel`：`maxConcurrency` 默认 `2`，`failPolicy` 默认 `"waitAll"`。
- `join`：`waitFor` 默认 `"all"`。
- `approval`：`options` 默认 `["approved", "rejected"]`。

## 9. UI Graph 到 DSL 编译

当前编译函数返回 `WorkflowDsl`，不返回 compile result wrapper：

```ts
function compileUiGraphToDsl(graph: UiWorkflowGraph): WorkflowDsl {
  const normalized = normalizeUiGraph(graph);
  return {
    schemaVersion: "0.2",
    id: normalized.id,
    name: normalized.name,
    inputs: normalized.inputs,
    settings: normalized.settings,
    nodes: normalized.nodes.map(({ x: _x, y: _y, ...node }) => node),
    edges: normalized.edges
  };
}
```

编译时只移除节点上的 `x/y`。`edges` 会保留到 DSL，用 `from`、`to`、`outlet` 表达执行图。

## 10. 校验规则

基础 schema：

- `schemaVersion` 必须是 `"0.2"`。
- `id`、`name` 必须非空。
- `inputs` 的每个 input 必须有非空 `type`。
- `nodes` 至少一个。
- node id 必须匹配 `/^[a-zA-Z0-9_-]+$/`。
- node type 必须是当前支持的 10 种类型。
- node `config` 必须是 record。
- `timeoutSec` 必须是正整数，最大 `86400`。
- `retry.maxAttempts` 范围是 `1..20`。
- `retry.backoffMs` 范围是 `0..300000`。
- `retry.backoffMultiplier` 范围是 `1..10`。
- `settings.maxConcurrency` 范围是 `1..32`。
- `settings.defaultTimeoutSec` 是正整数，最大 `86400`。

图结构规则：

- 每个节点 `id` 必须唯一。
- 必须且只能有一个 `start` 节点。
- 每条 edge 的 `from` 和 `to` 必须引用存在的节点。
- `if` 源节点的 edge 必须使用 `"true"` 或 `"false"` outlet。
- `if` 节点必须各有且仅有一个 `true` 和 `false` 出口。
- `loop` 源节点必须各有且仅有一个 `"loop"` 和 `"done"` outlet，body 必须能返回该 loop。
- `parallel` 必须声明 `joinId`，至少两个唯一 branch outlet，且每个分支都可达绑定 Join。
- `join.gatewayId` 必须引用绑定的 Parallel 或 If；If join 必须使用 exclusive mode。
- 普通节点禁止歧义的多个 incoming/outgoing edge。
- 只有 `loop` 节点允许形成受控环；非 loop cycle 会报错。
- 从 `start` 不可达的节点产生 warning，不阻止发布。

节点配置规则：

- `agent`：需要 `agentProfileId`。
- `agent`：`executionMode` 必须是 `"oneshot"` 或 `"interactive"`。
- `agent`：需要 `prompt.template`。
- `shell` / `verify`：需要 `config.command.command`。
- `shell` / `verify`：需要 `cwdStrategy`。
- `if`：需要 `config.expression`。
- `parallel`：需要至少两个 outgoing edges 和绑定的 `config.joinId`。
- `parallel`：`config.maxConcurrency` 必须大于等于 `1`。
- `join`：`waitFor` 必须是 `"all"` 或 `"any"`。
- `loop`：`maxIterations` 必须在 `1..100`。
- `loop`：需要 `condition`。
- `loop`：需要严格的 `"loop"` / `"done"` outlet 和 `onLimit: "fail" | "done"`。
- `approval`：缺少 `message` 只产生 warning。
- `approval`：如果提供 `options`，必须是至少两个元素的数组。

模板变量规则：

- 当前检查 `agent.config.prompt.template` 的引用语法。
- 支持以 `inputs.`、`nodes.`、`system.`、`env.` 开头的引用。
- 其他 `{{ ... }}` 引用会报错。

安全 warning：

- `shell` / `verify` 命令命中 destructive pattern 时，如果没有 `permissions.requiresApproval` 且 `permissions.destructiveCommands !== "allow"`，产生 warning。
- `settings.workspaceMode === "shared"` 且包含 `agent` 或 `parallel` 节点时，产生 warning。

## 11. 发布、导入和导出

发布流程：

1. 读取 workflow draft。
2. 调用 `compileUiGraphToDsl(draftGraphJson)`。
3. 调用 `validateWorkflowDsl(dsl)`。
4. 校验失败则抛错，不写 version。
5. 校验通过后创建 `WorkflowVersionRecord`。
6. `version` 等于该 workflow 已有版本数量加一。
7. workflow 状态变成 `"published"`，并更新 `updatedAt`。

导出格式：

```ts
interface WorkflowExportFile {
  workflow: WorkflowRecord;
  versions: WorkflowVersionRecord[];
}
```

导出会返回当前 workflow record 和按版本号倒序排列的 versions。

导入支持三种输入：

- `WorkflowExportFile`
- `WorkflowRecord`
- `UiWorkflowGraph`

导入行为：

- 永远创建新的 workflow id。
- 优先使用 `file.workflow.draftGraphJson` 或 `WorkflowRecord.draftGraphJson`。
- 否则把输入当作 `UiWorkflowGraph`。
- 导入后的状态是 `"draft"`。
- description 来自源 workflow；没有源 workflow 时为 `"Imported workflow"`。
- 导入不会复制旧 versions。

## 12. Agent Runtime、Runtime MCP 与验证节点建模

执行语义由 Run Service/Orchestration Engine 消费 published DSL：

- Agent Node：Workflow DSL 只保存 `agentProfileId`、prompt、上下文和权限等声明。执行时 Run Service 根据 profile 调用 Agent Runtime Service。
- Agent Runtime Service：通过 Codex App Server、OpenCode server 或 fake server 执行 agent session。
- Runtime MCP：不是独立 workflow node。Agent Runtime 按 execution 注入系统 MCP，接收 structured result、artifact、metric 和 issue；工具调用不直接推进状态机。
- Verify Node：当前按 shell-like 节点执行，需要 `config.command.command` 和 `cwdStrategy`。
- Report Node：Run Service 聚合 run graph 生成 markdown artifact。

示例：

```json
{
  "nodes": [
    {
      "id": "impl",
      "type": "agent",
      "name": "Implement with Codex",
      "config": {
        "agentProfileId": "codex-default",
        "executionMode": "oneshot",
        "prompt": {
          "template": "Implement {{ inputs.task }}"
        },
        "result": {
          "submission": "required",
          "outputSchema": {
            "type": "object",
            "required": ["changedFiles"],
            "properties": {
              "changedFiles": { "type": "array", "items": { "type": "string" } }
            }
          }
        }
      }
    },
    {
      "id": "test",
      "type": "verify",
      "name": "Run tests",
      "config": {
        "cwdStrategy": "workspaceRoot",
        "command": {
          "command": "npm",
          "args": ["test"]
        }
      }
    }
  ],
  "edges": [
    { "id": "edge_impl_test", "from": "impl", "to": "test", "outlet": "default" }
  ]
}
```

Workflow Validator 必须校验 `result` 结构、JSON Schema 子集和大小上限。Connector capability 属于运行环境事实：publish 可以产生 warning，run preflight 必须确认 required Runtime MCP 可用。Workflow Service 不检查本机 agent 是否已安装，这属于 Setup Service。

## 13. 与其他模块的契约

对 Run Service：

- `getVersion(versionId)` 返回不可变 `WorkflowVersionRecord`。
- `WorkflowVersionRecord.dslJson` 是运行时的执行定义。
- Run Service 不应该读取 draft workflow 执行。

对 UI：

- 使用 `createDraft`、`updateDraft` 管理整张图。
- 使用 `addNode/updateNode/deleteNode` 管理节点。
- 使用 `addEdge/updateEdge/deleteEdge` 管理连接。
- 使用 `validateDraft` 展示发布前错误和 warning。
- 使用 `publish` 生成可运行 version。

## 14. 测试策略

当前应覆盖：

- UI Graph 编译为 DSL 时移除 `x/y` 并保留 edges。
- edge 使用 `from` / `to` 表达节点连接。
- `addEdge/updateEdge` 校验节点存在。
- `updateNode` 改 id 时同步更新 edges。
- `deleteNode` 删除关联 edges，且禁止删除 start。
- 默认 graph 自动包含 start 节点。
- `if` true/false outlet 校验。
- `loop` outlet 和 controlled cycle 校验。
- 非 loop cycle 报错。
- `parallel` 至少两个分支校验。
- `agent`、`shell`、`verify`、`join`、`approval`、`loop` 的当前配置校验。
- destructive command warning。
- shared workspace warning。
- publish 失败不创建 version。
- import/export round trip 的 draft graph 行为。

## 15. 未落地设计

以下内容曾在设计文档中出现，但当前代码尚未实现，不应作为当前行为依赖：

- `workflow_templates`。
- 独立 `workflow-repository.ts`、`workflow-compiler.ts`、`workflow-import-export.ts`。
- `schemas/workflow-dsl.schema.ts`、`schemas/ui-graph.schema.ts` 和每种节点的独立 schema 文件。
- 结构化 `WorkflowServiceError` / `WorkflowErrorCode`。
- 严格的上游节点输出变量解析。
- `verify` 的 diff rule、schema rule、reviewer prompt 多形态校验。
- 独立 schema 文件和生成式表单。
- 完整的 scope-aware、execution-aware output reference 静态校验。
- Parallel branch worktree/reconcile 的发布前能力检查。

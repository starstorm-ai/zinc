# Workflow Service 技术实现与代码设计

日期：2026-07-12

## 1. 职责边界

Workflow Service 只负责“工作流定义”的生命周期，不负责执行节点、不启动 CLI、不操作 Git worktree。

它的核心职责：

- Workflow CRUD：创建、读取、更新、删除、复制、导入、导出。
- Workflow DSL 校验：节点 schema、边合法性、控制流约束、变量引用校验。
- UI Graph 与 Execution DSL 的转换。
- Workflow version 管理：每次发布生成不可变版本。
- 模板管理：内置模板、本地模板、用户自定义模板。
- 静态分析：是否有入口、是否可达、是否存在非法环、是否缺失 required config。

明确不做：

- 不创建 run。
- 不调度节点。
- 不保存节点运行日志。
- 不解析 CLI 输出。
- 不创建、删除、合并 Git worktree。

## 2. 依赖关系

Workflow Service 可以依赖：

- SQLite/Drizzle：保存 workflow 定义。
- Zod：校验 DSL 与节点配置。
- Graph validation utilities：图结构校验。

Workflow Service 不依赖：

- Run Service。
- Agent Adapter Service。
- Git Service。
- node-pty/execa。

Run Service 读取 Workflow Service 发布后的 immutable workflow version，但 Workflow Service 不反向调用 Run Service。

## 3. 核心概念

### 3.1 Draft Workflow

用户在画布上编辑的可变版本。可保存多次，不保证可执行。

### 3.2 Published Workflow Version

执行时使用的不可变快照。Run Service 只能基于 Published Workflow Version 创建 run，避免运行中定义被修改。

### 3.3 UI Graph

React Flow 保存的画布形态，包含节点位置、折叠状态、UI metadata。

### 3.4 Execution DSL

编排引擎使用的结构化定义，不包含 UI 位置和展示属性。

## 4. 数据模型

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
```

建议表：

- `workflows`
- `workflow_versions`
- `workflow_templates`

## 5. Workflow DSL

```ts
interface WorkflowDsl {
  schemaVersion: "0.1";
  id: string;
  name: string;
  inputs: Record<string, InputSchema>;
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
  config: unknown;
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

## 6. API 设计

```ts
interface WorkflowService {
  createDraft(input: CreateWorkflowInput): Promise<WorkflowRecord>;
  getWorkflow(id: string): Promise<WorkflowRecord>;
  listWorkflows(query: WorkflowListQuery): Promise<WorkflowRecord[]>;
  updateDraft(id: string, patch: UpdateWorkflowPatch): Promise<WorkflowRecord>;
  duplicate(id: string): Promise<WorkflowRecord>;
  archive(id: string): Promise<void>;

  validateDraft(id: string): Promise<WorkflowValidationResult>;
  publish(id: string): Promise<WorkflowVersionRecord>;
  getVersion(versionId: string): Promise<WorkflowVersionRecord>;
  listVersions(workflowId: string): Promise<WorkflowVersionRecord[]>;

  importWorkflow(file: WorkflowImportFile): Promise<WorkflowRecord>;
  exportWorkflow(id: string): Promise<WorkflowExportFile>;
}
```

## 7. 校验规则

结构规则：

- 每个节点 `id` 唯一。
- 每条边的 `from` 和 `to` 必须存在。
- 必须且只能有一个 `start` 节点，由系统创建，但可在右侧面板编辑基础配置。
- 除 `start` 外，所有可执行节点必须从 `start` 可达。
- `if` 节点必须有 `true` 和 `false` 两个出口。
- `parallel` 节点必须声明 branches 或连接到多个分支入口。
- `join` 节点必须声明等待策略。
- 只有 `loop` 节点允许形成受控环。
- `loop` 必须有 `maxIterations` 或 `timeoutSec`。

配置规则：

- `agent` 节点必须配置 `agentProfileId`、`prompt`、`executionMode`。
- `shell` 节点必须配置 `command`、`cwdStrategy`。
- `approval` 节点必须配置 `message` 和 `options`。
- `verify` 节点必须声明验证来源，如 shell command、diff rule、schema rule 或 reviewer prompt。
- 所有变量引用必须能从 `inputs`、上游节点输出或系统变量中解析。

安全规则：

- 节点声明的权限不能超过 workflow settings 的上限。
- destructive shell command 需要标记 `requiresApproval: true`。
- 并行写共享工作区时给出 validation warning，默认建议 isolated branch。

## 8. UI Graph 到 DSL 编译

编译步骤：

1. 读取 React Flow nodes/edges。
2. 去掉 UI-only 字段，如 position、selected、dragging。
3. 根据 node type 调用对应 node schema parser。
4. 标准化 edge outlet。
5. 做 graph validation。
6. 输出 Execution DSL。

```ts
function compileUiGraphToDsl(graph: UiWorkflowGraph): CompileResult {
  const nodes = graph.nodes.map(parseUiNode);
  const edges = graph.edges.map(parseUiEdge);
  const dsl = normalizeWorkflowDsl({ nodes, edges, inputs: graph.inputs, settings: graph.settings });
  const validation = validateWorkflowDsl(dsl);
  return { dsl, validation };
}
```

## 9. 目录结构建议

```txt
src/main/workflows/
  workflow-service.ts
  workflow-repository.ts
  workflow-compiler.ts
  workflow-validator.ts
  workflow-import-export.ts
  schemas/
    workflow-dsl.schema.ts
    ui-graph.schema.ts
    nodes/
      agent-node.schema.ts
      shell-node.schema.ts
      if-node.schema.ts
      parallel-node.schema.ts
      loop-node.schema.ts
      approval-node.schema.ts
      verify-node.schema.ts
```

## 10. Harness CLI 与验证节点建模

Workflow DSL 需要显式区分 Agent Node、Harness CLI 自报和外部验证。

- Agent Node：运行 Codex/Claude/OpenCode 等 CLI。
- Harness CLI 自报：不是独立节点，而是 Agent Node 执行期间产生的结构化事件。
- Verify Node：独立节点，用测试、lint、diff rule、schema rule 或 reviewer prompt 验证上游结果。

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
        "prompt": "Implement {{ inputs.task }}",
        "requireHarnessReport": true
      }
    },
    {
      "id": "test",
      "type": "verify",
      "name": "Run tests",
      "config": {
        "kind": "shell",
        "command": "npm test",
        "passWhen": "exitCode == 0"
      }
    }
  ],
  "edges": [
    { "from": "impl", "to": "test" }
  ]
}
```

`requireHarnessReport` 的建议语义：

- `false`：agent 没有自报也可继续。
- `true`：agent 没有自报时给 warning，并可进入 needs_review 分支。
- `strict`：agent 没有自报时节点失败。MVP 不建议默认使用 strict。

## 11. 节点 Schema 详细设计

节点 schema 的详细字段、校验规则和执行契约独立维护在 [Node Schemas](C:/Users/haoti/Documents/any-harness/docs/architecture/node-schemas.md)。

当前重点：

- `agent-node.schema.ts`：覆盖 agent profile、prompt、MCP、skills、上下文、Harness CLI、自报要求、权限和预算。
- `shell-node.schema.ts`：覆盖 PowerShell、cmd、Git Bash、bash/WSL、自定义 shell、命令参数化、安全策略和输出解析。

## 12. 错误模型

```ts
type WorkflowErrorCode =
  | "WORKFLOW_NOT_FOUND"
  | "VERSION_NOT_FOUND"
  | "VALIDATION_FAILED"
  | "INVALID_NODE_CONFIG"
  | "INVALID_EDGE"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "IMPORT_FAILED";

class WorkflowServiceError extends Error {
  constructor(
    readonly code: WorkflowErrorCode,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
  }
}
```

## 13. 与其他模块的契约

对 Run Service 暴露：

- `getVersion(versionId)`：返回不可变 DSL。
- `publish(workflowId)`：生成可执行版本。

Run Service 不应该读取 draft workflow 执行。

对 UI 暴露：

- draft graph CRUD。
- validation result。
- publish result。

不对 Agent Adapter Service 或 Git Service 直接暴露任何调用入口。

## 14. 测试策略

单元测试：

- UI Graph 转 DSL。
- 每种节点 schema 校验。
- 分支/循环/并行合法性。
- 非法环检测。
- 变量引用解析。
- agent 节点 `requireHarnessReport` schema。
- verify 节点 schema。

集成测试：

- 创建 draft -> 更新画布 -> validate -> publish -> 读取 version。
- 导入导出保持 DSL 等价。

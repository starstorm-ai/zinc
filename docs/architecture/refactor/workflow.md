# `@any-harness/workflow` 包设计

日期：2026-08-03

状态：已完成迁移基线；后续项见 [`todo.md`](./todo.md)。

## 1. 定位

`workflow` 是平台无关的 Workflow 定义、编辑操作、验证、版本升级和编译包。它负责将可编辑、可移植的 Workflow Document 转换为 Execution Engine 可消费的 `CompiledWorkflow`。

它不保存具体数据库、不执行节点、不依赖 UI。

## 2. 依赖

```text
workflow → node-schema → core
workflow → core
```

禁止依赖 execution-engine、SDK、platform-node、React、Electron、Pro。

## 3. 公共职责

- `WorkflowDocument` 和序列化格式。
- `WorkflowDefinition`。
- `WorkflowLayout`。
- `WorkflowMetadata`。
- `WorkflowRevision`。
- Workflow Operations。
- 文档规范化和 Schema Version upgrade。
- 结构、节点、图、Binding、State 的静态验证。
- Compiler 和 `CompiledWorkflow`。
- Capability 收集。
- `WorkflowRepository` Port。
- `WorkflowExtension` SPI。

## 4. 禁止职责

- 创建或推进 ExecutionRun。
- 调用 NodeExecutor。
- 依赖 SQLite、文件系统或项目路径。
- 存储 Electron `projectId/filePath`。
- React Layout Component。
- License/Entitlement 判断。

## 5. 目录设计

```text
packages/oss/workflow/
├── src/
│   ├── model/
│   │   ├── workflow-document.ts
│   │   ├── workflow-definition.ts
│   │   ├── workflow-layout.ts
│   │   ├── workflow-metadata.ts
│   │   └── workflow-revision.ts
│   ├── operations/
│   │   ├── workflow-operation.ts
│   │   ├── operation-applier.ts
│   │   └── operation-diagnostics.ts
│   ├── validation/
│   │   ├── structural-validator.ts
│   │   ├── graph-validator.ts
│   │   ├── binding-validator.ts
│   │   ├── state-validator.ts
│   │   └── validation-pipeline.ts
│   ├── compiler/
│   │   ├── workflow-compiler.ts
│   │   ├── compiler-context.ts
│   │   └── compiled-workflow.ts
│   ├── upgrades/
│   ├── repositories/
│   │   └── workflow-repository.ts
│   ├── extensions/
│   │   └── workflow-extension.ts
│   └── index.ts
└── test/
```

## 6. 领域模型

```ts
export interface WorkflowDocument {
  schemaVersion: number;
  definition: WorkflowDefinition;
  layout?: WorkflowLayout;
  metadata?: WorkflowMetadata;
}

export interface WorkflowDefinition {
  id: WorkflowId;
  revision: number;
  name: string;
  description?: string;
  nodes: readonly WorkflowNodeSpec[];
  edges: readonly WorkflowEdgeSpec[];
  state?: WorkflowStateSpec;
  settings: WorkflowSettings;
}

export interface WorkflowLayout {
  nodes: Record<NodeId, { x: number; y: number }>;
}
```

以下属于 Repository/Product metadata，不进入 Definition：

- Draft/Published/Archived。
- `projectId`。
- `filePath`。
- Desktop workspace path。
- 创建者账号和产品权限。

### 6.1 Document Schema 兼容策略

- `schemaVersion` 只允许从旧版本逐级 upgrade 到当前版本，不提供 downgrade。
- 新版本代码读取受支持的旧 Document 属于 backward compatibility。
- 旧版本代码读取未来 Document 不在兼容承诺内；未来版本只允许 lossless 保存/导出，不允许编辑、编译或执行。
- Document upgrade 先处理整体结构，再由 `node-schema` 按各节点的 `kindVersion` 执行 Node upgrade。
- 同一 major 版本内不得删除已经发布的 Document upgrade chain。

## 7. Workflow Operations

所有 SDK、CLI、MCP、Desktop 编辑必须使用相同 Operations：

```ts
export type WorkflowOperation =
  | { type: "node.add"; node: WorkflowNodeSpec }
  | { type: "node.update"; nodeId: NodeId; patch: JsonPatch }
  | { type: "node.remove"; nodeId: NodeId }
  | { type: "edge.add"; edge: WorkflowEdgeSpec }
  | { type: "edge.remove"; edgeId: EdgeId }
  | { type: "binding.set"; nodeId: NodeId; binding: FieldBinding }
  | { type: "binding.remove"; nodeId: NodeId; target: string }
  | { type: "layout.update"; nodeId: NodeId; x: number; y: number }
  | { type: "settings.update"; patch: Partial<WorkflowSettings> };
```

Operation Applier 是纯函数：

```text
Document + Operations
→ Updated Document + Operation Diagnostics
```

它不自动保存。Revision 和事务冲突由 Repository/Application 层控制。

## 8. Validation Pipeline

固定顺序：

```text
Document envelope/schemaVersion
→ document schema upgrade
→ current Document schema
→ node kind/version/schema
→ node semantic validation
→ edge/outlet validation
→ graph reachability/cycle/control region
→ binding/schema compatibility
→ state channel/write validation
→ extension validation rules
→ capability diagnostics
```

诊断使用结构化模型：

```ts
interface WorkflowDiagnostic {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  path?: string;
  nodeId?: NodeId;
  edgeId?: EdgeId;
  operationIndex?: number;
}
```

不再以换行字符串作为主要错误契约。

## 9. Compiler

Compiler 必须是确定的纯转换：

```text
Normalized WorkflowDefinition
+ NodeDefinitionRegistry
+ WorkflowExtensions
→ CompiledWorkflow
```

```ts
interface CompiledWorkflow {
  workflowId: WorkflowId;
  revision: number;
  schemaVersion: number;
  contentHash: string;
  nodes: readonly CompiledNode[];
  edges: readonly CompiledEdge[];
  state?: CompiledStateSpec;
  settings: CompiledWorkflowSettings;
  requiredCapabilities: readonly CapabilityId[];
}
```

Compiled Workflow 不包含 UI Layout 和 Repository metadata。

## 10. WorkflowExtension

```ts
interface WorkflowExtension {
  manifest: ExtensionManifest;
  definitions?: readonly NodeDefinition[];
  validationRules?: readonly WorkflowValidationRule[];
  compilerPasses?: readonly WorkflowCompilerPass[];
}
```

Compiler Pass：

- 有稳定 ID 和排序阶段。
- 不允许直接修改输入对象。
- 不做 I/O、网络和许可查询。
- 输出需要可序列化和可做 Golden Snapshot。

Pro entitlement 在 Composition Root 决定是否注册扩展，不进入 Compiler。

## 11. WorkflowRepository Port

```ts
interface WorkflowRepository {
  create(document: WorkflowDocument): Promise<WorkflowRevision>;
  get(workflowId: WorkflowId): Promise<WorkflowRevision>;
  apply(input: {
    workflowId: WorkflowId;
    expectedRevision: number;
    idempotencyKey: string;
    operations: readonly WorkflowOperation[];
  }): Promise<WorkflowRevision>;
  publish(workflowId: WorkflowId, expectedRevision: number): Promise<WorkflowRevision>;
  listRevisions(workflowId: WorkflowId): Promise<readonly WorkflowRevision[]>;
}
```

接口描述语义；SQLite 和文件实现放在 platform-node。

## 12. 当前代码迁移

迁入：

- `src/shared/workflow-dsl.ts`。
- `src/main/workflows/workflow-validator.ts`。
- `src/main/workflows/workflow-service.ts` 中纯 Draft/normalize/compile/validate 逻辑。
- `src/shared/schema-types.ts` 中 Workflow 使用的兼容判断通过 node-schema 调用。

拆出：

- DB mutation 移到 Repository Adapter/Application。
- Project file 和 registry 移到 platform-node/Desktop。
- Run version 获取与启动移到 SDK Application + Engine。
- 默认 UI layout 生成保留在 Desktop 或独立 authoring helper。

## 13. 测试

- Document schema upgrade fixtures。
- Operation Applier 表驱动测试。
- Revision conflict 和 idempotency Contract Tests。
- Validation diagnostics code/path 快照。
- Compiler Golden Snapshot。
- Content Hash 稳定性。
- Extension Pass 排序和兼容性。
- OSS/Pro required capabilities 收集。
- 文件 round-trip 由 platform-node contract 测试。

## 14. 验收标准

- Workflow 包可以在无 Node.js/Electron 的测试环境运行。
- 新 Node Definition 不需要修改 Workflow switch。
- Layout 不出现在 Compiled Workflow。
- 所有错误以结构化 diagnostics 返回。
- Compiler 对相同输入产生相同 hash 和输出。
- `workflow` 的 production dependencies 不包含 execution-engine。

## 15. 重构顺序

1. 从当前 `UiWorkflowGraph` 提取 Document/Definition/Layout 模型。
2. 在现有 Service 外包装 Operation Applier，保持 IPC 不变。
3. 将 Validator 改为 Registry 驱动。
4. 输出结构化 Diagnostics，同时保留旧字符串映射层。
5. 提取纯 Compiler 和 Golden Fixtures。
6. 定义 Repository Port，把 Store mutation 留在旧 Adapter 过渡层。
7. SDK 切换到新 Workflow Application API。
8. Desktop、CLI、MCP 全部切换 Operations 后删除旧逐方法 IPC。

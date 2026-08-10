# `@any-harness/workflow`

> 状态：Document、authoring operation、validation、compiler 和 Repository Port 基线已实现。Document upgrade 与 Extension SPI 见 [engineering-backlog.md](../engineering-backlog.md)。

## 1. 定位

`workflow` 是平台无关的 Workflow 定义与编译包。它把可编辑、可移植的 Workflow Document 转换为 Execution Engine 消费的 immutable `CompiledWorkflow`。

它不创建 Run、不执行节点、不访问文件/SQLite，也不依赖 SDK、Platform、UI 或 Pro。

## 2. 依赖

```mermaid
flowchart LR
  WF["workflow"] --> NS["node-schema"]
  WF --> CORE["core"]
```

Production dependency 还包括 Zod，用于当前结构校验。`workflow` 禁止依赖 `execution-engine`，避免定义层与运行层形成环。

## 3. 当前领域模型

```ts
interface WorkflowDocument {
  schemaVersion: 1;
  definition: WorkflowDefinition;
  layout?: WorkflowLayout;
  metadata?: WorkflowMetadata;
}

interface WorkflowDefinition {
  id: string;
  revision: number;
  name: string;
  description?: string;
  nodes: WorkflowNodeSpec[];
  edges: WorkflowEdgeSpec[];
  state?: WorkflowStateSpec;
  settings: WorkflowSettings;
}
```

边界：

- `definition` 决定编译与执行语义。
- `layout` 仅保存 UI 坐标，不进入 `CompiledWorkflow`。
- `metadata` 当前保存 created/updated timestamp，用于可移植文件。
- `schemaVersion` 当前只支持数字 `1`。
- Node 的独立版本由 `kindVersion` 管理。

`EditableWorkflowGraph` 把 Definition 和 Layout 坐标合并，供 authoring/UI 工作副本使用；它不是独立持久化协议。

## 4. Repository Record

```ts
interface WorkflowRecord {
  id: string;
  revision: number;
  status: "draft" | "published" | "archived";
  document: WorkflowDocument;
  projectId?: string;
  filePath?: string;
  createdAt: string;
  updatedAt: string;
}
```

当前 `projectId/filePath` 仍在 Repository Record 中，用于 Desktop 文件同步；它们不进入 `WorkflowDocument.definition` 或 compiled output。将 portable revision 与产品/file metadata 完全拆开是路线图项。

## 5. Authoring Operations

当前 `WorkflowOperation`：

```text
node.add / node.update / node.remove
edge.add / edge.update / edge.remove
layout.update
settings.update
definition.update
graph.replace
```

`applyWorkflowOperations()` 是无 I/O 纯函数：

- 依次应用一个 batch。
- 检查 node/edge identity 与引用。
- 删除 Node 时同步删除相关 Edge。
- Node 改 ID 时同步更新 Edge。
- 不更新 revision、不 normalize、不 validate、不持久化。

Application Service 在整个 batch 应用后统一 normalize，并以一次 Repository `save(expectedRevision)` 提交，所以一个 batch 只产生一个新 revision。

当前 `node.update` 是 typed partial patch，`graph.replace` 仍供 Desktop working-copy 保存使用；版本化 JsonPatch、`binding.set/remove`、operation idempotency 与逐项 diagnostics 尚未实现。

## 6. Normalization

当前 normalization 位于 SDK 的 `WorkflowApplicationService`，调用 Node Definition Registry：

```text
editable graph
→ normalize each node kind/version/config/default I/O
→ normalize Agent/Shell current contracts
→ normalize edge IDs/outlets/settings
→ save Document with next revision
```

长期应把纯 normalization contract 进一步收敛到 Workflow/Node Schema，Application 只做 orchestration；在迁移前不要复制另一套 normalize pipeline。

## 7. Validation

当前 `validateCompiledWorkflow()` 覆盖：

- `schemaVersion: 1` 与 compiled envelope。
- Node/Edge ID、NodeKind 格式、timeout/retry/settings 范围。
- Input/Output JSON Schema 可编译。
- Node Definition semantic validation。
- Edge source/target/outlet。
- 至少存在一个 Agent/Shell run entry。
- 从所有可运行入口的 reachability warning。
- If 必须连接 `true`/`false`。
- action success/failure path warning。
- Binding target、supported root、静态类型兼容和 required field。
- State channel/write 引用。
- 非 Loop capability graph 的 cycle 拒绝。
- 对已移除 legacy Agent/Shell 字段的拒绝。

`WorkflowValidationResult` 同时包含 `diagnostics` 与遗留的 `errors/warnings` 字符串数组。当前 diagnostics 的 code 粒度仍偏粗（主要是 `WORKFLOW_INVALID/WARNING`）；后续需收敛为稳定 code/path/nodeId/edgeId，而不是继续依赖 message。

## 8. Compiler

`compileWorkflow(document, definitions)` 是确定性纯转换：

```ts
interface CompiledWorkflow {
  schemaVersion: 1;
  revision: number;
  id: string;
  name: string;
  description: string;
  state?: WorkflowStateSpec;
  nodes: WorkflowNodeSpec[];
  edges: WorkflowEdgeSpec[];
  settings: WorkflowSettings;
  requiredCapabilities: CapabilityId[];
  contentHash: string;
}
```

规则：

- 不包含 Layout、Project、file path 或 Draft UI 状态。
- 从所有 Node Definition 收集、去重并排序 capabilities。
- 对 canonical compiled payload 生成稳定 `contentHash`。
- 相同语义输入得到相同 output/hash。

`WorkflowApplicationService.publish()` 和 `getRunnableVersion()` 都先 compile、检查 capability、validate，再按 content hash 复用或保存 immutable `WorkflowVersion`。

## 9. WorkflowRepository Port

当前 Port：

```ts
interface WorkflowRepository {
  list(query?: { includeArchived?: boolean }): Promise<WorkflowRecord[]>;
  get(id: string): Promise<WorkflowRecord | undefined>;
  save(record: WorkflowRecord, expectedRevision?: number): Promise<WorkflowRecord>;
  delete(id: string): Promise<void>;
  listVersions(workflowId: string): Promise<WorkflowVersion[]>;
  getVersion(versionId: string): Promise<WorkflowVersion | undefined>;
  saveVersion(version: WorkflowVersion): Promise<void>;
}
```

SQLite 与 Memory 实现分别位于 `platform-node` 和 `testing`。Port 的关键不变量：

- `expectedRevision` 不匹配时拒绝。
- revision 不能回退。
- published version immutable。
- list/version ordering 稳定。
- 返回值不能暴露 Store 内部可变引用。

## 10. Document Upgrade

当前导入只接受 `schemaVersion === 1`；不存在自动 Document upgrade。Node upgrade helper 也尚未接入 Document read pipeline。

目标读取顺序：

```text
parse envelope
→ reject unsupported future version for edit/run
→ apply document upgrades one version at a time
→ upgrade each node by kindVersion
→ normalize current model
→ validate
```

只支持旧数据到当前版本的单向 upgrade，不提供 downgrade。未来版本可提供 lossless 原始保存/导出，但不能假装当前代码理解并执行。

## 11. WorkflowExtension（目标设计）

未来公开 SPI：

```ts
interface WorkflowExtension {
  manifest: ExtensionManifest;
  definitions?: readonly NodeDefinition[];
  validationRules?: readonly WorkflowValidationRule[];
  compilerPasses?: readonly WorkflowCompilerPass[];
}
```

Compiler Pass 必须纯、可序列化、有稳定 ID/阶段，不能做 I/O、查询 License 或原地修改输入。Composition Root 在 entitlement 验证后决定是否注册 Pro Extension。

当前 SPI 未实现，`workflow-pro` 保持 Placeholder；不要使用临时 hook 假冒稳定扩展接口。

## 12. 代码位置

```text
packages/oss/workflow/src/
  authoring/default-workflow.ts
  compiler/workflow-document.ts
  model/defaults.ts
  model/workflow.ts
  operations/workflow-operations.ts
  validation/workflow-validator.ts
  index.ts
```

Application revision/capability/file metadata orchestration 当前位于 `packages/oss/sdk/src/application/workflow-application-service.ts`。

## 13. 测试策略

当前及后续必须覆盖：

- operation batch、ID conflict、edge repair、no-op revision。
- normalization 与内置 Node default。
- validation envelope/node/edge/outlet/binding/state/cycle/capability。
- compiler content hash determinism 与 layout exclusion。
- publish/getRunnableVersion hash reuse 与 capability failure。
- Memory/SQLite Repository conformance、revision conflict、version immutability。
- Document/Node upgrade fixtures（SPI 完成时）。
- Extension validation/pass ordering 与 golden compiled snapshots（SPI 完成时）。

## 14. 验收标准

- 包在无 Node.js/Electron 的环境中运行。
- Production dependencies 不包含 `execution-engine`、SDK、Platform 或 Pro。
- Layout/Project metadata 不影响 compiled hash。
- 同一 operation batch 原子产生至多一个 revision。
- 未实现 upgrade/extension 行为显式拒绝，不保留旧格式兼容分支。

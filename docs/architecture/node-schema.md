# `@any-harness/node-schema`

> 状态：开放 Node contract、Registry 和内置 Definition 基线已实现。完整 upgrade chain 与第三方 contribution 见 [engineering-backlog.md](../engineering-backlog.md)。

## 1. 定位

`node-schema` 回答“节点如何被持久化、发现、校验和描述”，不回答“节点如何执行”。它是 Workflow、Compiler、Desktop、未来 CLI/MCP、第三方节点和 Pro 节点共同依赖的开放协议层。

执行行为由 `execution-engine` 的 `NodeExecutor`/未来 Control Handler 提供；React UI、License 与平台实现不进入本包。

## 2. 依赖

```text
node-schema → core
node-schema → ajv
```

禁止依赖 `workflow`、`execution-engine`、SDK、React、SQLite、Agent Runtime、Platform 或 Pro。

## 3. Node Kind

```ts
type NodeKind = `${string}:${string}`;
```

当前已经使用开放命名空间，不再是固定 union。runtime 入口 `parseNodeKind()` 校验：

```text
^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$
```

内置 Kind：

```text
any-harness:agent
any-harness:shell
any-harness:if
any-harness:parallel
any-harness:join
any-harness:loop
any-harness:approval
```

规则：

- 第一方 namespace 固定为 `any-harness`；第三方例如 `acme:deploy`。
- namespace/name 使用小写 kebab-case。
- `kind` 持久化后不可仅因展示需求改名；展示名称来自 `presentation.displayName`。
- 持久化节点版本叫 `kindVersion`，不能与 npm version 或 Workflow `schemaVersion` 混用。

## 4. 持久化 Node Contract

```ts
interface WorkflowNodeSpec {
  id: string;
  kind: NodeKind;
  kindVersion: number;
  name: string;
  config: Record<string, unknown>;
  io: NodeIoContract;
  timeout?: { durationMs: number };
  retry?: RetryPolicy;
}

interface NodeIoContract {
  inputSchema: JsonSchema;
  bindings: FieldBinding[];
  outputSchema: JsonSchema;
  stateWrites?: StateWriteBinding[];
}
```

`config` 决定节点行为；`io` 是可持久化的数据契约。Executor 接收的是按 bindings 解析、并通过 `inputSchema` 校验后的 Input Packet。

Binding 类型：literal、path、expression、template、default；详细语义见 [expressions.md](../guides/expressions.md)。

## 5. NodeDefinition

当前公开接口：

```ts
interface NodeDefinition {
  readonly kind: NodeKind;
  readonly oldestSupportedVersion: number;
  readonly latestVersion: number;
  readonly presentation: NodePresentation;
  readonly upgrades: readonly NodeSchemaUpgrade[];

  configSchema(version: number): JsonSchema;
  normalizeConfig(config: Record<string, unknown>, version?: number): Record<string, unknown>;
  defaultIo(config: Record<string, unknown>): NodeIoContract;
  inputSchema(config: Record<string, unknown>): JsonSchema;
  outputSchema(config: Record<string, unknown>): JsonSchema;
  outlets(config: Record<string, unknown>): readonly string[];
  requiredCapabilities(config: Record<string, unknown>): readonly CapabilityId[];
  validate(node: WorkflowNodeSpec): readonly NodeDiagnostic[];
}
```

`presentation` 只包含平台无关的 displayName、description、category、iconKey。React component、Fluent icon 和 Inspector form 属于 Desktop。

Definition 必须是确定性的：相同 config/version 得到相同 normalized config、I/O Schema、outlet 和 capabilities。

## 6. 当前内置边界

| Kind | Outlets | Execution availability | Capability |
| --- | --- | --- | --- |
| Agent | `success` / `failure` | OSS Executor | 无 |
| Shell | `success` / `failure` | OSS Executor | 无 |
| If | `true` / `false` | OSS control path | 无 |
| Parallel | configured branches | 未实现/Pro 目标 | `execution.parallel@1` |
| Join | `default` | 未实现/Pro 目标 | `execution.parallel@1` |
| Loop | `body` / `done` | 未实现/Pro 目标 | `execution.loop@1` |
| Approval | `approved` / `rejected` | 未实现/Pro 目标 | `execution.approval@1` |

高级节点 Schema 保持开放，使 OSS 可以读取、展示和诊断文档；没有 Capability/Handler 时必须在启动前失败，不能静默降级。

所有内置 Definition 当前 `kindVersion = 1`。Agent、Shell、If、Loop 已有专属静态 validation；Parallel/Join/Approval 的完整语义随 Extension SPI 实现。

## 7. Registry

```ts
interface NodeDefinitionRegistryPort {
  get(kind: NodeKind): NodeDefinition;
  has(kind: NodeKind): boolean;
  list(): readonly NodeDefinition[];
  normalize(node: NodeDraft): WorkflowNodeSpec;
}
```

当前 `NodeDefinitionRegistry`：

- 构造时拒绝重复 Kind。
- 未知 Kind 报 `NODE_KIND_NOT_REGISTERED`。
- `normalize()` 要求当前 `latestVersion`，填充 config/default I/O，并编译校验 Input/Output Schema。
- Registry 实例由 Composition Root 创建，不使用全局单例。

错误目前有一部分仍是带 code 前缀的普通 `Error`；统一 `DomainError` 是 API 收敛工作的一部分。

## 8. JSON Schema 工具

当前提供：

- `assertValidSchema()`：验证 Schema 本身可由 AJV 编译。
- `validateJsonValue()`：clone 后校验数据；AJV default 只作用在 clone。
- `schemaHash()`：对 canonical schema 生成稳定 FNV-1a 标识。
- `schemaValueTypes()` / `schemaTypesCompatible()`：给静态 Binding 检查和 UI 提供保守类型兼容判断。

这些工具不是完整的 JSON Schema subtyping 系统。遇到 unknown source 时应给出诊断，不能假设兼容。

## 9. Schema 演进与 Upgrade

术语：

- `schema evolution`：Schema 随版本变化的整体设计。
- `upgrade`：旧持久化数据转换到新版本。
- `migration`：SQLite 表/存储布局变化。
- 不提供 `downgrade`。

当前 `upgradeNodeSchema()` 已实现单节点逐版本算法：

```text
check supported range
→ find upgrade where fromVersion = current
→ require toVersion = current + 1
→ apply pure upgrade
→ verify produced kindVersion
→ repeat to latest
```

但它尚未接入完整 Workflow Document 读取/normalization pipeline，且当前内置节点没有 v1 以上 upgrade。当前 Registry 因而明确拒绝非 latest 版本，避免“看似升级、实际漏升级”。

目标兼容策略：

- 只支持旧版本到当前版本的单向 upgrade，不支持 downgrade。
- 新代码读取受支持旧数据属于 backward compatibility，转换方向是 forward upgrade。
- `kindVersion < oldestSupportedVersion`：`NODE_VERSION_TOO_OLD`。
- `kindVersion > latestVersion`：`NODE_VERSION_TOO_NEW`；宿主可 lossless 保存/导出，但不能 normalize、编辑、编译或执行。
- 已发布版本不得删除中间 upgrade chain，除非明确 major breaking change。

## 10. Pro Schema 策略

公开包可以包含 Pro Node Definition/Schema 和 `requiredCapabilities`，但不能包含执行实现、entitlement 或 Pro UI。

这允许 OSS 宿主：

- 读取和展示包含高级节点的 Workflow；
- 发现缺失 capability；
- 在 Pro 未安装时给出稳定错误；
- 安全导出原始文档。

## 11. 代码位置

```text
packages/oss/node-schema/src/
  model.ts
  builtins/node-definitions.ts      # built-ins + current registry implementation
  schema/json-schema.ts
  schema/schema-types.ts
  upgrades/node-upgrader.ts
  index.ts
```

内置 Definition 当前集中在一个文件；当单个 Definition 的 schema/validation/upgrade 明显增长时再按 Kind 拆分，不增加 npm 包。

## 12. 测试策略

- NodeKind 格式和内置常量。
- Definition snapshot/default normalization/validation/outlet/capability。
- Registry duplicate、unknown、non-latest version。
- JSON Schema 编译、data validation、hash determinism、type compatibility。
- upgrade too-old/too-new/missing/jump/invalid output。
- Pro Schema 在无 Pro 实现时仍可发现，但执行能力缺失。
- 第三方 Definition 不要求修改固定 union/switch。

## 13. 验收标准

- 新 Kind 通过 Registry 注册，无需修改 NodeKind union。
- Workflow、Engine、Desktop、CLI/MCP 从同一 Definition 获取 Schema/outlet/capability。
- 包内没有 Executor、DB、Agent、React 或 Pro 依赖。
- 每个新增 `kindVersion` 同时提交逐版本 fixture 和 upgrade test。

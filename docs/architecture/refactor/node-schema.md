# `@any-harness/node-schema` 包设计

日期：2026-08-03

状态：已完成迁移基线；后续项见 [`todo.md`](./todo.md)。

## 1. 定位

`node-schema` 定义 Workflow 节点可持久化、可发现、可校验、可升级的公开契约。它回答“一个节点长什么样”，不回答“这个节点如何执行”。

该包是 Workflow 编辑器、Compiler、CLI、MCP、第三方节点和 Pro 节点共同依赖的开放协议层。

## 2. 依赖

```text
node-schema → core
```

禁止依赖 `workflow`、`execution-engine`、SDK、React、SQLite、Agent Runtime、平台包和 Pro 包。

## 3. 公共职责

- `NodeKind` 和 `kindVersion`。
- `WorkflowNodeSpec` 中的节点契约。
- `NodeIoContract`。
- Config/Input/Output JSON Schema。
- Outlet 定义。
- Node Definition Registry。
- 节点规范化和版本升级。
- 节点自身的静态验证。
- 节点所需 Capability 声明。
- 供 UI/CLI/MCP 使用的轻量展示元数据。
- OSS 和 Pro 节点的公开持久化 Schema。

## 4. 禁止职责

- 启动节点执行。
- 定义 `NodeExecutor`。
- 修改 Run、Token、Packet 或 State。
- 依赖 React Component 作为 Inspector。
- 依赖 Agent、Shell、Codex。
- 判断用户是否拥有 Pro License。

## 5. 目录设计

```text
packages/oss/node-schema/
├── src/
│   ├── model/
│   │   ├── node-kind.ts
│   │   ├── node-spec.ts
│   │   ├── node-definition.ts
│   │   ├── node-io.ts
│   │   └── outlet.ts
│   ├── registry/
│   │   ├── node-definition-registry.ts
│   │   └── registry-builder.ts
│   ├── schema/
│   │   ├── json-schema.ts
│   │   ├── schema-validator.ts
│   │   └── schema-compatibility.ts
│   ├── upgrades/
│   │   ├── node-schema-upgrade.ts
│   │   └── node-upgrader.ts
│   ├── builtins/
│   │   ├── agent.ts
│   │   ├── shell.ts
│   │   ├── if.ts
│   │   ├── parallel.ts
│   │   ├── join.ts
│   │   ├── loop.ts
│   │   └── approval.ts
│   └── index.ts
└── test/
```

## 6. 节点标识

当前固定 union：

```ts
type WorkflowNodeType = "agent" | "shell" | "if" | ...;
```

目标改为开放命名空间：

```ts
export type NodeKind = string;

export interface WorkflowNodeSpec {
  id: NodeId;
  kind: NodeKind;              // any-harness:agent
  kindVersion: number;         // 1
  name: string;
  config: JsonValue;
  io: NodeIoContract;
  timeout?: TimeoutPolicy;
  retry?: RetryPolicy;
}
```

内置标识建议：

```text
any-harness:agent
any-harness:shell
any-harness:if
any-harness:parallel
any-harness:join
any-harness:loop
any-harness:approval
```

统一格式为 `<namespace>:<name>`：

- 第一方 namespace 固定为 `any-harness`。
- 第三方示例为 `acme:deploy`，不得占用 `any-harness` namespace。
- namespace 和 name 使用小写 kebab-case；建议校验表达式为 `^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$`。
- `kind` 一经持久化不得改名；展示名称通过 `presentation.displayName` 修改。
- 冒号表示“命名空间中的类型”，避免 `/` 被误解为文件路径、URL path 或 package subpath。

持久化节点版本由 `kindVersion` 管理，不与 npm package version 或 Workflow schema version 混用。

## 7. NodeDefinition

```ts
export interface NodeDefinition<TConfig extends JsonValue = JsonValue> {
  readonly kind: NodeKind;
  readonly oldestSupportedVersion: number;
  readonly latestVersion: number;
  readonly presentation: NodePresentation;
  readonly upgrades: readonly NodeSchemaUpgrade[];

  configSchema(version: number): JsonSchema;
  normalizeConfig(config: JsonValue, version: number): TConfig;
  inputSchema(config: TConfig): JsonSchema;
  outputSchema(config: TConfig): JsonSchema;
  outlets(config: TConfig): readonly OutletDefinition[];
  requiredCapabilities(config: TConfig): readonly CapabilityId[];
  validate(node: WorkflowNodeSpec): readonly NodeDiagnostic[];
}

export interface NodeSchemaUpgrade {
  readonly fromVersion: number;
  readonly toVersion: number; // 必须等于 fromVersion + 1
  upgrade(input: VersionedNodeInput): VersionedNodeOutput;
}
```

`presentation` 只能包含平台无关信息：

```ts
interface NodePresentation {
  displayName: string;
  description?: string;
  category: string;
  iconKey?: string;
}
```

React Inspector、Fluent UI icon 和具体表单组件不进入该包。

## 8. Registry

```ts
export interface NodeDefinitionRegistry {
  get(kind: NodeKind): NodeDefinition;
  has(kind: NodeKind): boolean;
  list(): readonly NodeDefinition[];
}
```

Registry 要求：

- 构建完成后只读。
- 重复 `kind` 注册直接失败。
- 未知节点返回稳定错误码 `NODE_KIND_NOT_REGISTERED`。
- 不允许后注册覆盖先注册。
- Registry 实例由 Composition Root 创建，不使用进程全局单例。

## 9. Schema 演进与版本升级

术语统一如下：

- `schema evolution`：Schema 随版本变化的整体设计。
- `upgrade`：将旧的持久化数据转换为更新版本，是本包公开使用的操作术语。
- `migration`：仅保留给 SQLite table、存储布局或跨存储搬迁等基础设施变化。
- 不提供 `downgrade`。

结构校验顺序：

```text
kind/version 存在
→ 找到 NodeDefinition
→ 检查版本是否位于支持范围
→ validate source-version config schema
→ 逐版本 upgrade 到 latestVersion
→ validate latest-version config schema
→ normalize latest-version config
→ derive input/output/outlets/capabilities
→ node semantic validation
```

Upgrade 必须：

- 单向、确定、无 I/O。
- 每次只跨一个 `kindVersion`。
- `toVersion` 必须等于 `fromVersion + 1`，不得隐式跳版。
- 保留未知扩展字段的策略必须显式。
- 对相同输入产生相同输出。
- 失败时返回节点 ID、旧版本、目标版本和稳定错误码。

### 9.1 兼容性策略

只支持从旧版本到当前版本的 upgrade，不支持 downgrade。需要特别注意术语：

```text
旧数据 → 新代码可读取并升级
```

这在兼容性定义上属于 **backward compatibility（向后兼容旧数据）**，虽然数据转换方向是向前升级。

具体策略：

- `oldestSupportedVersion <= kindVersion <= latestVersion`：允许读取，并逐版本升级到 latest。
- `kindVersion < oldestSupportedVersion`：返回 `NODE_VERSION_TOO_OLD`。
- `kindVersion > latestVersion`：返回 `NODE_VERSION_TOO_NEW`；允许宿主保留、复制和导出原始 JSON，但禁止 normalize、编辑、编译和执行。
- 同一 major 版本内，内置节点不得删除已经发布的 upgrade chain；删除旧版本支持属于 major breaking change。
- 保留未知字段只能提供有限的 lossless pass-through，不代表旧代码理解未来 Schema，因此不承诺完整 forward compatibility。

## 10. Pro Schema 策略

推荐在开放包中公开 Pro 节点 Schema 和 Capability：

```ts
requiredCapabilities: ["execution.parallel@1"];
```

没有 Pro 的消费者仍能：

- 读取 Workflow。
- 展示节点。
- 升级文件。
- 返回缺少 Capability 的诊断。

不能执行高级语义。

## 11. 当前代码迁移

迁入：

- `src/shared/types.ts` 中 Node、IO、Binding、StateWrite 的 Schema 相关类型。
- `src/main/nodes/core/node-definitions.ts` 中 NodeDefinition/Registry 和内置 Schema。
- `src/main/nodes/core/json-schema.ts` 中纯 Schema 能力。
- `src/shared/schema-types.ts` 中 Schema 类型兼容逻辑。

不迁入：

- `NodeExecutor`，目标为 execution-engine。
- Agent/Shell 执行代码，目标为 platform-node。
- Workflow 图级验证，目标为 workflow。
- React 节点图标和 Inspector，保留在 Desktop。

## 12. 测试

- 每个内置节点 Definition 快照。
- Registry 重复/未知注册。
- Config normalize 幂等性。
- 每个版本 upgrade 路径、未来版本拒绝和跳版失败。
- Input/Output Schema 有效性。
- Outlet 稳定性。
- Capability 收集。
- Pro Schema 在无 Pro 实现时仍可读取。

## 13. 验收标准

- 新节点类型不需要修改 union 或 switch。
- Workflow、Engine、MCP、UI 从同一 Registry 读取节点能力。
- 包内没有 Executor、DB、Agent、React 依赖。
- 所有持久化节点都有 `kindVersion` 和 upgrade 测试。
- Pro 节点 Schema 与 Pro 实现不存在源码依赖。

## 14. 重构顺序

1. 引入 NodeKind Registry，同时兼容旧 `type`。
2. 把现有类型映射为 `any-harness:*` kind。
3. 迁移 NodeDefinition 和 Schema 工具。
4. 让 Workflow Validator 通过 Registry 查询 outlet/validator。
5. 让 Renderer 通过 Registry/View Model 获取展示元数据。
6. 为 Workflow `0.3` 增加旧 type 到新 kind 的一次性 upgrade。
7. 删除固定 `WorkflowNodeType` union 和重复 switch。

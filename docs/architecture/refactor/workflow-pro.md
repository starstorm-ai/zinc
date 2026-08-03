# `@any-harness/workflow-pro` 包设计

日期：2026-08-03

状态：目标设计，尚未实现。闭源商业包。

## 1. 定位

`workflow-pro` 基于公开 `WorkflowExtension` SPI 提供高级 Workflow Authoring、Validation 和 Compilation 能力。

它不能修改 OSS `workflow` 内部实现，也不能直接依赖 `execution-engine-pro`。所有执行要求通过 `CompiledWorkflow.requiredCapabilities` 与 Engine 协商。

## 2. 依赖

```text
workflow-pro → workflow
workflow-pro → node-schema
workflow-pro → core
workflow-pro → entitlements
```

OSS 包以 `peerDependencies` 声明，避免宿主安装多份 Registry：

```json
{
  "peerDependencies": {
    "@any-harness/core": "^1.0.0",
    "@any-harness/node-schema": "^1.0.0",
    "@any-harness/workflow": "^1.0.0"
  }
}
```

禁止依赖 execution-engine-pro、platform-node、Electron、React 和具体数据库。

## 3. 推荐商业能力

- Subflow/Reusable Workflow。
- Workflow Template 和参数化实例化。
- Environment Overlay。
- Policy Pack 和组织治理规则。
- 高级 Schema 演进与兼容性分析。
- Workflow Diff/Merge 辅助。
- 高级 Compiler Pass。
- 发布前审批和企业校验策略。
- 高级静态成本、权限和风险分析。

具体功能边界需在首次 OSS 发布前确认。

## 4. 禁止职责

- 推进 ExecutionRun。
- 直接执行节点。
- 直接写 WorkflowRepository。
- 读取 License 文件或网络账号。
- 直接 import execution-engine-pro。
- 在 Compiler 中调用 I/O、网络、当前时间或随机数。

## 5. 目录设计

```text
packages/pro/workflow-pro/
├── src/
│   ├── extension/
│   │   └── create-workflow-pro-extension.ts
│   ├── subflow/
│   │   ├── definition.ts
│   │   ├── validator.ts
│   │   └── compiler-pass.ts
│   ├── templates/
│   ├── overlays/
│   ├── policies/
│   ├── compatibility/
│   ├── compiler-passes/
│   ├── diagnostics/
│   └── index.ts
└── test/
```

## 6. 公开入口

```ts
export interface WorkflowProOptions {
  entitlements: EntitlementProvider;
  policyPacks?: readonly WorkflowPolicyPack[];
}

export function createWorkflowProExtension(
  options: WorkflowProOptions
): WorkflowExtension;
```

Pro 包只导出扩展工厂和必要配置类型，不导出内部 Compiler 类或可绕过授权的子模块。

## 7. 激活流程

```text
App Composition Root
→ EntitlementProvider.snapshot()
→ 检查 workflow.pro capability
→ createWorkflowProExtension
→ SDK HarnessBuilder 注册
→ Workflow Registry 冻结
```

授权检查发生在装配/操作边界，不在每个纯 Compiler 函数中查询 License。

如果授权变化：

- 已保存 Workflow 仍可读取和导出。
- Pro 节点 Schema 仍可展示。
- 新的 Pro authoring/publish 操作被拒绝。
- 是否允许继续运行已有发布版本由产品策略和 execution-engine-pro 决定。

## 8. Capability

示例：

```text
workflow.subflow@1
workflow.templates@1
workflow.environment-overlays@1
workflow.policy-packs@1
workflow.compatibility-analysis@1
```

Compiler 将执行期要求写入：

```ts
compiled.requiredCapabilities = [
  "workflow.subflow@1",
  "execution.subflow@1"
];
```

`workflow-pro` 不检查 execution-engine-pro 是否安装；SDK/Engine 在 Publish/Start 边界检查。

## 9. Subflow 设计边界

Subflow 在 Workflow 层负责：

- 引用和参数 Schema。
- 静态循环检查。
- 输入输出映射校验。
- Revision pinning。
- 编译为公开 Intermediate Representation 或保留 capability annotation。

Execution 行为由 execution-engine-pro 的 Handler/Planner Extension 负责。

Subflow 引用必须固定 revision/content hash，不能在运行过程中解析“latest”。

## 10. Template 与 Overlay

Template 是 authoring 输入，不进入 Compiled Workflow。实例化后产生普通 Workflow Operations。

Environment Overlay 必须：

- 使用显式可校验 patch。
- 不在 Workflow 文件中嵌入 Secret 明文。
- 产生确定的 resolved definition 和 content hash。
- 在 publish 时固定环境引用或声明 runtime requirement。

## 11. Policy Pack

```ts
interface WorkflowPolicyPack {
  id: string;
  version: string;
  rules: readonly WorkflowValidationRule[];
}
```

Policy 返回结构化 diagnostics，不直接修改 Document。自动修复必须输出 Workflow Operations，由调用方显式应用。

## 12. Compiler Pass

每个 Pass 声明：

- `id`。
- `phase`。
- `before/after` 约束。
- `provides/requires` Capability。
- 输入输出版本。

Pass 必须纯、确定、可 Golden Snapshot。重复或循环排序依赖在 Harness 构建时失败。

## 13. 数据兼容

- Pro Feature 的持久化 Schema 应在开放 node-schema/Workflow Document 中可识别。
- 私有实现可以产生公开 `extensionData`，但必须带命名空间和版本。
- 没有 Pro 的 OSS Consumer 不得丢弃未知 Pro 数据。
- Downgrade 不能静默展开或删除 Pro Feature；返回明确 diagnostics。

## 14. 当前代码迁移

可评估迁入的高级逻辑：

- `workflow-validator.ts` 中 Parallel/Join/Loop control region 验证。
- 与高级节点相关的 Compiler validation。
- 后续新增 Subflow、Template、Policy。

公开节点 Schema 和基础结构校验仍保留在 node-schema/workflow。

如果当前 Parallel/Join/Loop 代码计划闭源，必须在首次公共仓库发布前迁出。

## 15. 测试

- `runWorkflowExtensionContract()`。
- Entitlement 有/无/过期矩阵。
- Compiler Pass 确定性和排序。
- Subflow revision pinning/循环/Schema 映射。
- Template 实例化 Golden Operations。
- Overlay deterministic resolution。
- Policy diagnostics 和 fix operations。
- OSS-only 读取 Pro Workflow 的兼容测试。
- OSS N/N+1 与 Pro N 的 peer compatibility。

## 16. 安全与商业隔离

- 发布 tarball 不包含 source map、测试 fixture 中的商业算法或私有源码路径。
- Pro package 只发布到私有 Registry。
- CI 检查 OSS tarball 不包含 `packages/pro` 内容。
- License/Entitlement token 不进入 Workflow Document。
- Compiler diagnostics 不泄漏内部策略实现细节。

## 17. 验收标准

- OSS workflow 不 import workflow-pro。
- workflow-pro 不 import execution-engine-pro。
- 无授权时 Pro Extension 不注册，但文件仍可读取。
- 所有 Pro Compiler 行为有 Golden Tests。
- Capability 缺失在 Publish/Start 前明确失败。
- Pro 包可以替换版本而不修改 OSS 源码。

## 18. 重构顺序

1. OSS WorkflowExtension/Capability SPI 稳定。
2. 建立私有包和 peer compatibility tests。
3. 先迁移一个独立高级验证规则作为 Vertical Slice。
4. 接入 Entitlement activation。
5. 迁移选定的高级节点语义验证。
6. 增加 Subflow/Template 等新功能。
7. 首次公开发布前完成源码与 tarball 隔离审计。

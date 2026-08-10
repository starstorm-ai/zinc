# `@any-harness/core`

> 状态：最小基础契约已实现。Extension manifest/version 校验等增强项见 [engineering-backlog.md](../engineering-backlog.md)。

## 1. 定位

`core` 是 Monorepo 最底层、平台无关的稳定基础包。它只容纳至少两个领域包共同需要、且没有更准确领域归属的契约。

它不是通用 `shared`/`utils` 包，也不能反向吸收 Workflow、Execution、Agent 或数据库类型。

## 2. 依赖

```text
production dependencies: none
platform dependencies: none
```

禁止依赖 Node.js built-ins、Electron、React、数据库、JSON Schema validator 和 Pro 包。

## 3. 当前导出

### 3.1 JSON

```ts
type JsonPrimitive = string | number | boolean | null;
type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

type JsonObject = { readonly [key: string]: JsonValue };
type JsonSchema = Record<string, unknown>;
```

同时提供：

- `MutableJsonValue`：只用于确实需要内部构造/转换的边界。
- `isJsonObject()`：最小 runtime guard。
- `canonicalJson()`：对象 key 排序的确定性 JSON，用于 hash/idempotency 输入。

`canonicalJson()` 不承担 Schema validation，也不能用于序列化包含循环引用或非 JSON 值的对象。

### 3.2 Identity

```ts
type Brand<T, Name extends string> = T & { readonly [brand]: Name };

type WorkflowId = Brand<string, "WorkflowId">;
type WorkflowVersionId = Brand<string, "WorkflowVersionId">;
type ExecutionRunId = Brand<string, "ExecutionRunId">;
type NodeAttemptId = Brand<string, "NodeAttemptId">;
// ActivationTokenId、ExecutionScopeId、EventId 等

interface IdGenerator {
  next(prefix: string): string;
}
```

Brand 只提供编译期区分，运行时仍是字符串。具体随机实现位于 `platform-node`，确定性实现位于 `testing`。

### 3.3 Time

```ts
type Instant = string; // ISO timestamp

interface Clock {
  now(): Instant;
}
```

领域包只依赖 `Clock`；`SystemClock` 位于 `platform-node`，`FakeClock` 位于 `testing`。时长字段统一使用数值 `*Ms`。

### 3.4 Errors

```ts
interface ErrorDetails {
  readonly [key: string]: JsonValue;
}

class DomainError extends Error {
  readonly code: string;
  readonly details?: ErrorDetails;
}
```

当前 `DomainError` 不内置 `retryable`，重试语义由更具体的 `NodeOutcome`/API contract 表达。`errorMessage()` 仅用于将 unknown 转为安全字符串，不是公共错误映射器。

### 3.5 Capabilities

```ts
type CapabilityId = string;

interface ExtensionManifest {
  readonly id: string;
  readonly version: string;
  readonly capabilities: readonly CapabilityId[];
}
```

当前类型有意保持最小；`name@major` 格式、requires/provides 与 extension API version 尚未实现。架构约定的 Capability 采用：

```text
execution.parallel@1
execution.durable-resume@1
workflow.subflow@1
```

格式校验与 manifest 扩展应和 Workflow/Execution Extension SPI 同步落地。

## 4. 禁止职责

- Workflow Node、Document、Run、Agent DTO。
- Repository/Store、数据库 schema/migration。
- 文件、路径、环境变量、进程。
- UI view model。
- Entitlement、License、账号、订单。
- 只有单个包使用的 helper。
- `Result`/`Disposable` 等“可能有用”但尚无第二个稳定消费者的抽象。

## 5. 确定性规则

Workflow 和 Execution 的纯逻辑不得直接调用：

- `Date.now()` / `new Date()`；
- `Math.random()` / `crypto.randomUUID()`；
- 平台 timer 或 I/O。

时间和 ID 通过 `Clock`/`IdGenerator` 注入。Canonical serialization 必须固定 key 顺序；依赖集合输出必须显式排序。

## 6. Package Export

当前只开放根入口：

```json
{
  "exports": {
    ".": "./dist/index.js"
  }
}
```

禁止 `@any-harness/core/src/*` deep import。新增 export 前必须说明跨包消费者和稳定性。

## 7. 代码位置

```text
packages/oss/core/src/
  capability.ts
  errors.ts
  identity.ts
  json.ts
  time.ts
  index.ts
```

## 8. 测试策略

当前及后续应覆盖：

- `canonicalJson()` 的 key-order、nested object/array 与 JSON 边界。
- Brand/ID generator contract 的编译期与运行时预期。
- `DomainError` code/details 与 error message normalization。
- Clock/ID fake 对接口的 conformance。
- Capability/Extension SPI 落地后的格式、版本、依赖和错误码。
- Dependency architecture test：core 无 production dependency，且不导出领域类型。

## 9. 验收标准

- 包可在无 Node.js/Electron 的 JavaScript 环境加载。
- 导出面保持小且可完整审查。
- 每个新增抽象有至少两个真实领域消费者。
- 系统时钟、随机 ID、数据库和平台错误不进入本包。

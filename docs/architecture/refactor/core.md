# `@any-harness/core` 包设计

日期：2026-08-03

状态：已完成迁移基线；后续项见 [`todo.md`](./todo.md)。

## 1. 定位

`core` 是整个 Monorepo 最底层的稳定基础包，只提供跨领域共享、没有 Workflow、Execution、Agent 或平台含义的基础类型与可测试抽象。

它解决公共包之间对 JSON、ID、错误、时间、能力和扩展清单的重复定义问题，但不能演变成新的 `shared/types.ts`。

## 2. 依赖

```text
dependencies: none
platform dependencies: none
```

允许使用 TypeScript/JavaScript 标准能力。禁止依赖 Node.js built-ins、Electron、React、数据库、JSON Schema validator 和 Pro 包。

## 3. 公共职责

- `JsonPrimitive`、`JsonValue`、`JsonObject`。
- 品牌 ID 的类型工具，不定义具体领域记录。
- `DomainError`、`ErrorCode`、错误序列化结构。
- `Clock`、`SystemClock`。
- `IdGenerator` 接口；不提供依赖 Node `crypto` 的默认实现。
- `CapabilityId`、Capability 版本解析与比较。
- `ExtensionManifest`、Extension API 兼容性检查。
- 必要的 `Result`/`Disposable` 等小型公共协议。

## 4. 禁止职责

- Workflow、Node、Run、Agent 的实体或 DTO。
- Repository、数据库表或迁移。
- 文件、路径、环境变量、进程。
- UI View Model。
- Entitlement、License、账号、订单。
- 无明确归属的 helper 集合。
- 只被单个包使用的工具函数。

进入 `core` 的内容必须满足：至少两个领域包需要；没有更准确的领域归属；API 预计长期稳定。

## 5. 目录设计

```text
packages/oss/core/
├── package.json
├── tsconfig.json
├── src/
│   ├── json.ts
│   ├── brand.ts
│   ├── ids.ts
│   ├── errors.ts
│   ├── clock.ts
│   ├── id-generator.ts
│   ├── capabilities.ts
│   ├── extensions.ts
│   ├── disposable.ts
│   └── index.ts
└── test/
    ├── capabilities.test.ts
    ├── errors.test.ts
    └── ids.test.ts
```

不设置 `internal` 万能目录。未导出的实现与使用它的模块放在一起。

## 6. 核心接口

```ts
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

declare const brand: unique symbol;
export type Brand<T, TName extends string> = T & {
  readonly [brand]: TName;
};

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  next(namespace: string): string;
}

export type CapabilityId = `${string}@${number}`;

export interface ExtensionManifest {
  id: string;
  version: string;
  apiVersion: string;
  provides: readonly CapabilityId[];
  requires?: readonly CapabilityId[];
}
```

`CapabilityId` 使用稳定的 `name@major` 格式，例如：

```text
execution.parallel@1
execution.durable-resume@1
workflow.subflow@1
```

## 7. 错误设计

`DomainError` 是跨进程、CLI、MCP 和 SDK 的错误基础，不携带平台对象：

```ts
export interface ErrorDescriptor {
  code: string;
  message: string;
  details?: JsonValue;
  retryable?: boolean;
}

export class DomainError extends Error {
  readonly code: string;
  readonly details?: JsonValue;
  readonly retryable: boolean;
}
```

禁止把原始数据库异常、Node `Error.cause`、绝对路径或 Secret 自动序列化到公共错误详情。

## 8. 确定性要求

Workflow 和 Execution 的纯逻辑不得直接调用：

- `Date.now()`。
- `new Date()`。
- `Math.random()`。
- `crypto.randomUUID()`。

这些能力必须通过 `Clock` 和 `IdGenerator` 注入。平台默认实现由 `platform-node` 提供，测试实现由 `testing` 提供。

## 9. Package Exports

初期只开放根入口，避免消费者依赖内部目录：

```json
{
  "exports": {
    ".": "./dist/index.js"
  }
}
```

禁止 `@any-harness/core/src/*` deep import。

## 10. 当前代码迁移

从 `src/shared/types.ts` 迁入：

- `JsonPrimitive`。
- `JsonValue`。
- 通用 JSON 类型。

从 `src/main/util/id.ts` 抽取：

- `IdGenerator` 接口。
- ID namespace 约定。

现有 `createId()` 和 `nowIso()` 的 Node/系统实现迁入 `platform-node`，不进入 `core`。

Workflow、Execution、Agent Record 不得整体搬入 `core`。

## 11. 测试

- Capability ID 解析和非法格式。
- Extension `apiVersion` 兼容性。
- DomainError 序列化。
- 品牌 ID 不泄漏运行时包装。
- Fake Clock/ID 接口兼容性由 `testing` 覆盖。

## 12. 验收标准

- 包构建产物不包含 Node.js/Electron/React 依赖。
- 没有 Workflow、Execution、Agent、DB 类型。
- 所有导出均有明确的第二个消费者。
- API 文档可以在一页内列完。
- Architecture Test 阻止其他包向 `core` 回填领域类型。

## 13. 重构顺序

1. 建立包和 exports。
2. 迁移 JSON 类型。
3. 引入 `Clock`、`IdGenerator`，暂时由当前 Main 注入默认实现。
4. 引入 Capability/Extension Manifest。
5. 替换公共包中的相对 shared imports。
6. 确认 `core` 不包含任何业务 Record 后再继续拆其他包。

# `@any-harness/entitlements` 包设计

日期：2026-08-03

状态：目标设计，尚未实现。闭源商业包。

## 1. 定位

`entitlements` 是 Workflow Pro、Execution Engine Pro 和商业 App 共用的许可与权益包。它把签名 License、账号订阅或离线授权转换为只读 Capability Snapshot。

它不包含 Workflow、Execution 或 UI 业务行为。

## 2. 依赖

```text
entitlements → core
```

允许使用平台无关加密接口。文件读取、Secure Storage、HTTP 登录由 App/平台 Adapter 注入。

禁止依赖 workflow、execution-engine、Pro 业务包、Electron 和具体数据库。

## 3. 公共职责

- `EntitlementProvider`。
- `EntitlementSnapshot`。
- 签名 License 验证。
- Product/Feature/Version/Expiry 计算。
- Online/Offline entitlement source 聚合。
- Grace Period 和刷新策略。
- 将商业 Feature 映射为公开 Capability。
- 脱敏诊断和状态变化事件。

## 4. 禁止职责

- 注册 Workflow/Execution Extension。
- 决定 Workflow 语义。
- 修改 Run 状态。
- 读取项目文件。
- 在 OSS 包中暴露 Billing 细节。
- 保存私钥。
- 将 License token 写入 Workflow 或 Execution Event。

## 5. 目录设计

```text
packages/pro/entitlements/
├── src/
│   ├── model/
│   │   ├── entitlement.ts
│   │   ├── entitlement-snapshot.ts
│   │   └── license-document.ts
│   ├── provider/
│   │   ├── entitlement-provider.ts
│   │   └── composite-provider.ts
│   ├── verification/
│   │   ├── signature-verifier.ts
│   │   ├── license-validator.ts
│   │   └── key-set.ts
│   ├── sources/
│   │   ├── static-source.ts
│   │   ├── offline-license-source.ts
│   │   └── remote-source.ts
│   ├── mapping/
│   │   └── capability-mapper.ts
│   ├── events/
│   └── index.ts
└── test/
```

## 6. 核心接口

```ts
export interface EntitlementProvider {
  snapshot(): Promise<EntitlementSnapshot>;
  refresh(): Promise<EntitlementSnapshot>;
  subscribe(listener: EntitlementListener): Unsubscribe;
}

export interface EntitlementSnapshot {
  subject?: string;
  product: string;
  issuedAt: string;
  expiresAt?: string;
  graceUntil?: string;
  features: readonly EntitlementFeature[];
  capabilities: readonly CapabilityId[];
  source: "offline" | "remote" | "development";
  status: "active" | "grace" | "expired" | "invalid";
}
```

Pro 包只读取 Snapshot，不读取原始 License Document。

## 7. License Document

推荐使用签名而非可伪造布尔配置：

```ts
interface SignedLicenseDocument {
  payload: string;
  signature: string;
  keyId: string;
  algorithm: string;
}
```

Payload 至少包含：

- License schema version。
- Subject/organization。
- Product。
- Feature grants。
- Version range。
- Issued/expiry/grace 时间。
- Optional machine/installation constraints。
- Unique license ID。

私钥只存在于发行服务；客户端只携带轮换后的公钥集合。

## 8. Capability 映射

商业 Feature 与 OSS Capability 分开：

```text
commercial feature: execution_pro
→ execution.parallel@1
→ execution.loop@1
→ execution.durable-resume@1
```

映射由私有包版本化。OSS 只比较 Capability，不知道产品套餐。

## 9. Sources 和存储

Source 接口：

```ts
interface EntitlementSource {
  load(): Promise<EntitlementSourceResult>;
}
```

具体来源：

- Desktop Secure Storage。
- CLI 环境变量/License 文件。
- Remote Account Service。
- Development/Test static source。

文件、Keychain、HTTP 具体实现由 App 或 platform integration 提供。本包负责验证和合并。

## 10. Offline 和 Grace

- 已验证 Remote Snapshot 可缓存为签名文档。
- 离线只接受未过期或处于明确 Grace Period 的签名授权。
- 系统时间回退检测只能作为风险信号，不能依赖秘密本地状态作为唯一安全边界。
- Grace 状态可允许已有运行完成，但限制新 Pro Run/Publish，具体策略由产品入口配置。

## 11. 生命周期

```text
App start
→ load cached/offline document
→ verify signature/schema/time/version
→ publish initial snapshot
→ optional remote refresh
→ publish changed snapshot
```

Entitlement 变化不直接终止正在提交事务的 Run。App/SDK 在新 Command 边界应用策略。

## 12. 错误和脱敏

稳定错误示例：

```text
ENTITLEMENT_MISSING
ENTITLEMENT_INVALID_SIGNATURE
ENTITLEMENT_EXPIRED
ENTITLEMENT_VERSION_UNSUPPORTED
ENTITLEMENT_FEATURE_NOT_GRANTED
ENTITLEMENT_REFRESH_FAILED
```

公开错误不能包含完整 License、签名、Token、账号 Email 或远程响应正文。

## 13. Development/Test

提供私有测试 Source：

```ts
createStaticEntitlementProvider({
  capabilities: ["execution.parallel@1"],
  status: "active"
});
```

Development bypass 必须：

- 不进入生产 build。
- 由构建期条件而非隐藏环境变量控制。
- 在 UI/CLI 明确显示 development entitlement。

## 14. 测试

- 合法/非法签名。
- Key rotation 和未知 keyId。
- Schema/version compatibility。
- Expiry/grace 边界 Fake Clock 测试。
- Remote failure + cached offline fallback。
- Capability mapping snapshot。
- Subscribe 只在有效状态变化时触发。
- 错误脱敏。
- Production build 不包含 development bypass。

## 15. 发布与安全

- 私有 Registry。
- Tarball 不包含私钥、测试签名私钥、真实 License fixture。
- 公钥可以发布，必须支持 keyId 和轮换。
- Source map 策略由商业发布决定，但不得暴露签名测试秘密。
- License 内容不进入应用日志和遥测默认字段。

## 16. 当前实现

`packages/pro/entitlements` 当前只导出 `implemented: false` Placeholder，正式实现从零建立。

当前 Agent Profile、Workflow Node Config 中不得新增 `isPro` 字段。Pro 是否注册由 Composition Root 和 EntitlementProvider 决定。

## 17. 验收标准

- 两个 Pro 包共用同一 Snapshot/Provider。
- OSS 包不依赖 entitlement 类型。
- Entitlements 不依赖 Workflow/Engine。
- Offline 签名可独立验证。
- License/Token 不出现在 Workflow、Run Event 和普通日志。
- Production build 无测试 bypass。

## 18. 实现顺序

1. 确认商业 Feature 和 Capability 映射。
2. 定义 License schema 和签名算法。
3. 实现纯验证和 Fake Clock 测试。
4. 实现 Offline Source 和 App 注入接口。
5. 接入 Workflow Pro activation。
6. 接入 Execution Engine Pro activation。
7. 增加 Remote Source/缓存/Grace。
8. 建立生产构建和 tarball 安全检查。

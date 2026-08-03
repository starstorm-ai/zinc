# Desktop 打包与发布

> 状态：当前实现与发布约束。架构边界见 [desktop.md](../architecture/desktop.md)。`forge.config.cjs` 是打包行为的唯一事实来源，本文说明如何使用和验证它。

Any Harness uses Electron Forge for the complete desktop build pipeline:

- Electron Packager creates local `.app` and `.exe` application bundles.
- `@electron-forge/maker-dmg` creates macOS DMG images.
- `@electron-forge/maker-wix` creates per-machine Windows MSI installers.
- The Fuses plugin disables Electron runtime features that are unnecessary in production.

Forge writes packaged applications to `out/` and installers to `out/make/`.

## Requirements

- Node.js 22.12 or newer
- npm with a regular `node_modules` install
- macOS for `.app` and DMG output
- Windows x64 for `.exe` and MSI output
- WiX Toolset v3 on Windows for MSI output

DMG and MSI makers only run on their native operating system. In particular,
the MSI command must run on Windows with the WiX `candle` and `light`
executables available on `PATH`.

Install WiX from an elevated PowerShell terminal:

```powershell
choco install wixtoolset --version=3.14.0
```

## Install and verify

```sh
nvm use
npm ci
npm run verify
```

`electron-forge package` and `electron-forge make` also invoke the production
TypeScript and Vite build through Forge's `generateAssets` lifecycle hook.
This prevents stale `dist/` files from being packaged.

打包前建议先运行默认回归：

```sh
npm run verify
```

真实 Codex E2E 是 opt-in 测试，需要本机 CLI 与认证，不属于可重复的默认打包门禁：

```sh
npm run test:e2e:codex
```

## Local macOS commands

```sh
# Package both Intel and Apple Silicon .app bundles.
npm run package:mac

# Package one architecture.
npm run package:mac:x64
npm run package:mac:arm64

# Package and create DMGs for both architectures.
npm run make:mac:dmg

# Create one DMG.
npm run make:mac:dmg:x64
npm run make:mac:dmg:arm64
```

## Local Windows commands

Run these commands in a native Windows terminal:

```powershell
# Create the unpacked x64 application bundle.
npm run package:win

# Create the per-machine x64 MSI.
npm run make:win:msi
```

The MSI has a stable UpgradeCode:
`55470E52-947D-4478-A0A8-685FF8F20BA7`. Do not change it after distributing
the first MSI, or Windows Installer will treat future versions as unrelated
products.

For unattended enterprise deployment:

```powershell
msiexec /i "Any Harness.msi" /quiet /norestart
msiexec /x "Any Harness.msi" /quiet /norestart
```

## Checksums

After creating a DMG or MSI:

```sh
npm run checksums
```

The command writes `out/make/SHA256SUMS.txt`.

## Signing and notarization

Local macOS packages receive a deep ad-hoc signature in Forge's `postPackage`
hook so the application and embedded Electron frameworks can be launched for
testing. Publicly distributed artifacts should use a trusted certificate and
be signed on the native build host.

For macOS, install a Developer ID Application certificate in the build
keychain and set:

```text
MACOS_SIGN=true
```

To notarize after signing, also set:

```text
APPLE_ID
APPLE_APP_SPECIFIC_PASSWORD
APPLE_TEAM_ID
```

For Windows Authenticode signing, set:

```text
WINDOWS_CERTIFICATE_FILE
WINDOWS_CERTIFICATE_PASSWORD
```

When those Windows variables are present, Forge signs the packaged executable
and the MSI. Keep certificates and passwords outside the repository.

## Configuration notes

- `forge.config.cjs` is the single source of packaging configuration.
- Runtime dependencies stay in `dependencies`; build and renderer-only
  dependencies stay in `devDependencies` so Forge can prune them.
- npm workspace packages are development-time symlinks. Forge's
  `packageAfterPrune` hook replaces `node_modules/@any-harness/*` symlinks with
  each runtime package's `package.json` and built `dist/`, so the ASAR never
  depends on `packages/oss/*` paths that are excluded from the bundle.
- The runtime workspace allowlist currently contains `core`, `node-schema`,
  `workflow`, `execution-engine`, `sdk`, and `platform-node`. Adding a runtime
  package requires updating this allowlist and the packaged-app smoke test in
  the same change.
- `packages/pro`, `packages/oss` source trees, CLI/MCP placeholder apps, tests,
  source maps and repository documentation are excluded from the desktop ASAR.
- The app is stored in ASAR and uses embedded ASAR integrity validation.
- The SQL.js WASM asset is copied to Electron's resources directory and loaded
  via `process.resourcesPath` in packaged builds.
- Application data is stored in Electron's user-data directory; packaged
  workflow runs default to the user's Documents directory rather than the
  application bundle.

## Packaged-app verification

不要只验证 `npm run build`。至少检查：

1. `app.asar` 中存在 `apps/desktop/dist` 和六个 materialized runtime packages。
2. `node_modules/@any-harness/*` 不是指向仓库 `packages/oss/*` 的 symlink。
3. SQL.js WASM 位于 Electron resources，并可被 packaged main process 加载。
4. 应用可启动、创建简单 Workflow，并从 Agent 或 Shell 节点发起一次执行。
5. macOS ad-hoc/trusted signature 或 Windows Authenticode verification 成功。

若出现 `ENOENT, packages/oss/... not found in app.asar`，说明 workspace package
没有在 `packageAfterPrune` 中物化，或 runtime allowlist 与实际依赖已漂移；不要通过把整个源码 workspace 塞进 ASAR 来规避。

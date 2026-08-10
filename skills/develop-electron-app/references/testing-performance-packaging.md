# Testing, Performance, and Packaging

Use this reference when selecting verification, adding cross-process behavior, optimizing startup/runtime, changing dependencies/resources, or preparing distribution.

## Risk-based verification matrix

| Change | Minimum verification |
|---|---|
| Pure schema/selector/reducer/formatter | Unit tests + typecheck |
| Zustand store | Actions/selectors/reset/error/stale-response tests |
| Main service/repository | Unit/integration test with fake ports + lifecycle/cancel tests |
| IPC/preload | Contract, sender rejection, invalid input, error, unsubscribe tests |
| Renderer component/feature | Interaction, loading/empty/error, keyboard/accessibility tests |
| Window/session/navigation | Electron integration/E2E + security audit |
| Utility process | Protocol, crash, timeout, restart, backpressure, shutdown tests |
| Runtime dependency/native module/resource | Build + packaged smoke on target OS |
| Fuse/signing/updater/installer | Native package/make + signature/update verification |

Start with targeted tests, then run repository typecheck/lint/build/verify scripts. Do not claim cross-platform validation from a single OS.

## Unit and contract tests

- Extract deterministic transformations from components/handlers.
- Create fresh stores/services per test; avoid shared singletons.
- Test Zod contracts with malicious/oversized/unknown input.
- Test stable error mapping rather than provider-specific messages.
- Test listener/timer/worker cleanup and idempotent close.
- Test stale revisions/requests, duplicate events, cancel races, and retry boundaries.

## Electron integration and E2E

Test real process boundaries for critical journeys: app launch, first window, preload availability, request/response IPC, Main-to-Renderer events, lifecycle, navigation blocking, and packaged resources.

Playwright Electron support is experimental. Native Electron dialogs are not browser dialogs; stub them in the Main process for deterministic tests or test the underlying service separately. Keep a small packaged smoke suite even when dev-mode E2E passes.

## Performance

- Measure startup, idle CPU/memory, interaction latency, long-task traces, and package size before optimizing.
- Keep Main free of synchronous I/O, synchronous IPC, and CPU-heavy loops.
- Defer nonessential startup modules/services.
- Bundle appropriately for Electron's distinct Node/browser contexts.
- Use Utility Process/worker threads for sustained Node computation and Web Workers for renderer computation.
- Virtualize large lists/logs and apply backpressure/batching to high-volume event streams.
- Clean up subscriptions and avoid invisible background polling.

## Packaging

- Detect and preserve the existing packager (Forge, electron-builder, etc.).
- Separate runtime and development dependencies correctly for that tool.
- Verify Main, Preload, Renderer, workers, native modules, WASM/assets, licenses, and source-map policy in the package.
- Rebuild native modules for Electron ABI and test on each supported OS/architecture.
- Keep signing/notarization credentials outside source control.
- Review entitlements, fuses, ASAR integrity, protocol registration, installer upgrade identity, auto-update publisher/channel, rollback, and checksums.
- Smoke-test the actual artifact, not only the development server or unpackaged build.

## Release evidence

Record commands, target OS/architecture, artifact version/hash, signature/notarization result, startup smoke, core journey result, updater result where applicable, skipped checks, and known warnings.

## Official sources

- [Electron performance](https://www.electronjs.org/docs/latest/tutorial/performance)
- [Electron packaging](https://www.electronjs.org/docs/latest/tutorial/tutorial-packaging)
- [Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses)
- [Electron native modules](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)
- [Playwright Electron](https://playwright.dev/docs/api/class-electron)


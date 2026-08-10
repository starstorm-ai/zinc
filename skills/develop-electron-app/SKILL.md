---
name: develop-electron-app
description: Design, build, refactor, debug, review, test, secure, and package TypeScript Electron applications. Use for Electron main, preload, renderer, shared contracts, IPC, multi-window architecture, utility processes, React UI organization, Zustand state management, Zod validation, desktop testing, performance, signing, updates, and distribution.
---

# Develop Electron App

Build Electron applications around explicit process boundaries, typed contracts, narrow privileges, feature-oriented code, and risk-based verification. Adapt to the repository before prescribing structure; do not rewrite a working stack merely to match examples in this skill.

## Start with discovery

1. Read repository instructions and the root/package-level `package.json` files.
2. Identify the Electron version, package manager, build/packaging tool, entrypoints, renderer framework, state library, validation library, test tools, and current directory conventions.
3. Run `node scripts/inspect-electron-app.mjs <project-root>` when entrypoints or tooling are unclear.
4. Match Electron documentation to the installed major version. Do not assume the latest APIs or upgrade dependencies without scope.
5. Preserve unrelated working-tree changes.

## Classify the change

Map every responsibility before editing:

| Responsibility | Preferred owner |
|---|---|
| App lifecycle, windows, menus, protocol, sessions | Main |
| Files, database, keychain, updater, native APIs | Main service or repository |
| CPU-heavy, crash-prone, or long-running Node work | Utility process or worker |
| Minimal renderer privilege bridge | Preload |
| Cross-process DTO, Zod schema, channel, error | Shared contract |
| View, interaction, local UI state | Renderer feature |
| Cross-component renderer state | Feature-scoped Zustand store |
| Reusable visual primitive | Renderer UI component |

Read [electron-architecture.md](references/electron-architecture.md) for process ownership and multi-window/background-work decisions. Read [code-organization.md](references/code-organization.md) when deciding between feature, service, repository, client, store, hook, or component.

## Design contracts before implementation

1. Name the user capability and its authoritative state owner.
2. Identify every trust boundary, side effect, permission, cancellation path, and resource lifecycle.
3. Define structured-clone-safe request, result, event, and error contracts.
4. Validate untrusted inputs at the receiving boundary; infer TypeScript types from schemas when Zod is present.
5. Keep IPC handlers thin: authorize, parse, invoke a use case/service, map the result.
6. Expose one purpose-specific preload method per capability. Never expose raw or channel-parameterized IPC.
7. Return an unsubscribe function for every event subscription.

Read [ipc-and-security.md](references/ipc-and-security.md) before changing IPC, BrowserWindow, navigation, remote content, permissions, secrets, deep links, protocol, or preload. Read [zod-contracts.md](references/zod-contracts.md) when Zod is installed or runtime validation is needed.

## Organize by feature without inventing layers

Use process-first directories and feature-first modules within each process. Follow an existing coherent layout when present.

- Treat a **feature** as a user-visible vertical capability.
- Treat a **service** as a reusable capability with side effects, policy, or lifecycle.
- Treat a **repository** as persistence only.
- Treat a **client/gateway** as an external or cross-process adapter.
- Treat a **store** as client-side state, not a business-service substitute.
- Keep pure functions as functions; do not create classes solely for architectural symmetry.
- Avoid dumping grounds named `utils`, `helpers`, `common`, or `services` without a bounded responsibility.

## Manage renderer state deliberately

Prefer derived values, component state, and reducers before Zustand. Use Zustand when state is shared across a meaningful renderer subtree, must be consumed outside React, or benefits from a testable store boundary.

- Prefer one store per bounded feature over one application mega-store.
- Subscribe with selectors; do not subscribe components to the whole store.
- Keep state normalized and free of contradictory or redundant fields.
- Persist only intentional, non-sensitive preferences with `partialize`, `version`, and `migrate`.
- Do not persist secrets, live tasks, subscriptions, Electron objects, DOM nodes, promises, or abort controllers.
- Use store factories for multi-window, dependency injection, or test isolation.
- Keep Main authoritative state in Main; project snapshots/events into renderer state rather than creating a competing source of truth.

Read [zustand-state.md](references/zustand-state.md) when Zustand is present or requested. Do not add Zustand to a repository that already has a coherent alternative unless the user asks for migration.

## Build maintainable renderer UI

1. Detect and reuse the existing design system and styling approach.
2. Keep application bootstrap/providers/layouts in `app`, user capabilities in `features`, and business-free primitives in `components/ui`.
3. Keep IPC calls behind feature clients/hooks rather than inside reusable components.
4. Colocate feature-specific components, hooks, store, model, styles, and tests.
5. Model loading, empty, error, disabled, offline, and cancellation states explicitly.
6. Preserve keyboard access, focus, accessible names, system scaling, reduced motion, and platform conventions.
7. Avoid introducing a second component library or global styling system without an explicit migration decision.

Read [react-ui.md](references/react-ui.md) for component boundaries, state placement, accessibility, and performance.

## Keep privileged processes secure and responsive

Treat these as low-freedom invariants unless a documented, reviewed exception is required:

- Keep `contextIsolation` and renderer sandboxing enabled.
- Keep Node integration disabled in renderers.
- Validate every privileged IPC sender and input.
- Restrict navigation, new windows, permissions, external URLs, and remote content.
- Use a restrictive Content Security Policy.
- Avoid synchronous IPC, synchronous I/O in Main, and `@electron/remote`.
- Move CPU-heavy or failure-prone work off Main; measure before optimizing.
- Review Electron fuses, ASAR integrity, signing, native modules, and update trust before release.

Run `node scripts/audit-electron-security.mjs <project-root>` after security-sensitive changes. Treat its output as a heuristic review aid; inspect every `WARN` and `UNKNOWN` instead of claiming a clean audit.

## Verify in proportion to risk

Start narrow and expand:

1. Run unit tests for changed schemas, stores, reducers, selectors, services, and pure projections.
2. Run typechecking and relevant lint/build commands.
3. Test IPC contracts, sender rejection, validation errors, subscription cleanup, cancellation, and lifecycle behavior for cross-process changes.
4. Exercise renderer loading/error/keyboard flows for UI changes.
5. Run Electron E2E for complete cross-process journeys; stub native dialogs deterministically when necessary.
6. Package and smoke-test the distributable when changing runtime dependencies, native modules, resources, preload/main bundling, fuses, signing, updater, or packaging configuration.

Read [testing-performance-packaging.md](references/testing-performance-packaging.md) for the verification matrix and release checks.

## Review before handoff

- Confirm that no renderer gained unnecessary privilege.
- Confirm that shared contracts contain data definitions rather than process implementations.
- Confirm that services have a real side effect, policy, or lifecycle responsibility.
- Confirm that Zustand did not duplicate authoritative state or derived values.
- Confirm that Zod errors and secrets are not leaked across IPC or logs.
- Confirm that listeners, timers, workers, windows, and services are disposed.
- Report checks run, checks skipped, remaining warnings, and platform-specific validation still required.


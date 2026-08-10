# Electron Architecture

Use this reference when placing code across Main, Preload, Renderer, Shared, windows, or background processes.

## Process ownership

### Main

Own application lifecycle, window creation, menus, tray, protocol, session policy, native dialogs, privileged filesystem/database/keychain access, automatic updates, and service composition. Keep Main responsive and make resource initialization and shutdown explicit.

### Preload

Expose the smallest typed capability surface required by a renderer. Keep it declarative: map named methods and subscriptions to fixed channels, remove Electron event objects, and avoid business logic or mutable state.

### Renderer

Treat the renderer as a web application with no ambient Node privilege. Own rendering, interaction, local view state, feature stores, and projection of authoritative snapshots/events.

### Shared

Keep shared code pure and structured-clone-safe: schemas, DTOs, discriminated unions, channel constants, stable error envelopes, and version identifiers. Do not place Electron objects, React, filesystem calls, database handles, services, mutable singletons, or secrets here.

### Utility process / worker

Move CPU-heavy, crash-prone, plugin, parsing, indexing, or long-running Node work away from Main. Prefer Electron `utilityProcess` when Node capabilities and Chromium-managed process lifecycle/MessagePorts are useful; prefer Web Workers for renderer-only computation. Define startup, health, cancellation, restart, backpressure, and shutdown semantics.

## Recommended adaptable layout

```text
src/
  main/
    app/                 # lifecycle, dependency composition, errors
    windows/             # BrowserWindow factories and registry
    features/<feature>/  # IPC adapter + capability-specific application code
    services/            # truly cross-feature privileged services
    index.ts
  preload/
    bridges/<feature>.bridge.ts
    index.ts
  renderer/
    app/                 # bootstrap, providers, router, layouts
    features/<feature>/
    components/ui/
    lib/
    main.tsx
  shared/
    contracts/
    errors/
    constants/
  utility/
    workers/
```

Do not create every directory in advance. Preserve an existing coherent layout and introduce a directory only with a real owner and dependency rule.

## Dependency direction

```text
Renderer feature -> typed preload bridge -> Main IPC adapter
Main IPC adapter -> application service -> repository / OS / external client
Main/Preload/Renderer -> Shared contracts
Shared -> no process-specific code
UI primitive -> no feature, store, IPC, or Electron dependency
```

Avoid Main importing Renderer, Shared importing a process implementation, or reusable UI importing a product feature.

## Multi-window rules

- Give each window a clear capability and preload surface; do not automatically expose the full application bridge.
- Scope renderer stores per window unless state is intentionally shared.
- Keep shared authoritative state in Main or an external service and synchronize with versioned snapshots/events.
- Track windows in a registry and remove listeners when each window closes.
- Validate the sender window/frame for every privileged operation.
- Do not assume an event is processed exactly once; include identity/version where duplicates matter.

## Lifecycle checklist

- Initialize privileged services after Electron is ready when required.
- Avoid import-time side effects.
- Make service `start`/`close` behavior explicit and idempotent.
- Dispose listeners, timers, file watchers, workers, sockets, sessions, and child processes.
- Handle second-instance, activate, all-windows-closed, before-quit, and crash/relaunch behavior intentionally.
- Keep a failed partial initialization recoverable or terminal; do not leave hidden half-started resources.

## Background work decisions

| Work | Preferred location |
|---|---|
| Small OS call or async file operation | Main service |
| CPU-heavy parsing/indexing | Utility process or worker thread |
| Renderer-only transformation | Web Worker when sustained/heavy |
| Untrusted/crash-prone plugin | Isolated utility process with narrow protocol |
| Long external CLI | Main/utility service with cancellation and bounded output |

Never block Main with synchronous IPC, synchronous filesystem calls, or CPU loops. Profile before introducing process complexity.

## Official sources

- [Electron process model](https://www.electronjs.org/docs/latest/tutorial/process-model)
- [Electron utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)
- [Electron performance](https://www.electronjs.org/docs/latest/tutorial/performance)


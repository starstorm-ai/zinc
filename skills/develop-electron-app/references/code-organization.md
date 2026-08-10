# Code Organization: Feature vs Service

Use this reference when deciding whether code belongs in a feature, service, repository, client, store, hook, component, or pure module.

## Core distinction

A **feature** is a vertical user capability. A **service** is a reusable capability with a stable API that owns side effects, policy, or lifecycle. Features consume services; services do not exist merely to hold miscellaneous functions.

| Kind | Question it answers | Examples |
|---|---|---|
| Feature | What can the user accomplish? | Search, settings, file import, update flow |
| Service | What reusable capability performs side effects or owns lifecycle? | FileService, UpdaterService, AuthService |
| Repository | How is state persisted or loaded? | SettingsRepository, ProjectRepository |
| Client/Gateway | How is another process/system called? | DesktopBridgeClient, GitHubClient |
| Store | What renderer state must be shared? | EditorStore, SelectionStore |
| Hook | How does React bind lifecycle/state to a capability? | `useOpenFile`, `useUpdateStatus` |
| Component | How is state rendered and interacted with? | SettingsPanel, FileList |
| Contract | What crosses a trust/process boundary? | OpenFileInput, UpdateEvent |
| Pure module | What deterministic transformation is performed? | reducer, selector, formatter |

## Decision rules

Use a feature when several layers collaborate to deliver recognizable user value. Keep feature-specific components, hooks, store, models, clients, styles, and tests together.

Use a service when at least one is true:

- It wraps OS, database, network, updater, watcher, socket, keychain, or long-lived resource behavior.
- Multiple handlers/features need a stable capability interface.
- It owns retry, caching, concurrency, policy, transaction, cancellation, or lifecycle.
- It benefits from dependency injection and isolated tests.

Do not create a service when the code is a pure transformation, a single component's local behavior, or a one-line wrapper with no boundary. Prefer functions until state/lifecycle justifies an object.

Use a repository only for persistence. Keep business decisions in an application/feature service and provider-specific transport in a client/gateway.

## Typical vertical slice

```text
main/features/open-file/
  open-file.ipc.ts        # parse/authorize/map only
  open-file.service.ts    # use-case orchestration
  open-file.service.test.ts

preload/bridges/
  files.bridge.ts

shared/contracts/
  files.contract.ts

renderer/features/files/
  components/open-file-button.tsx
  hooks/use-open-file.ts
  model/file-view.ts
  index.ts
```

If `FileService` later serves many features, move it to `main/services/files/`. Do not centralize it preemptively.

## Service shape

```ts
export interface FileService {
  open(input: OpenFileInput, signal?: AbortSignal): Promise<OpenFileResult>;
}

export class DefaultFileService implements FileService {
  constructor(
    private readonly dialogs: DialogPort,
    private readonly files: FileRepository,
  ) {}

  async open(input: OpenFileInput, signal?: AbortSignal) {
    // Coordinate capability; return a serializable application DTO.
  }
}
```

- Inject dependencies instead of importing mutable globals.
- Avoid work at module import time.
- Make `start`/`close` explicit when resources are owned.
- Accept `AbortSignal` for cancelable work.
- Define duplicate-call and idempotency behavior.
- Return application DTOs, not Electron/driver objects.

## Naming and boundary smells

- `utils.ts` or `helpers.ts` growing unrelated exports: split by concept.
- `services/` containing pure formatting or React state: move closer to its feature/component.
- Feature importing another feature's internals: expose a narrow public API or extract a shared capability.
- Repository deciding user policy: move policy to a service/use case.
- IPC handler containing SQL, filesystem orchestration, retries, and UI messages: extract a service.
- Zustand action directly using Electron or Node: call a typed bridge/client instead.
- Shared module importing React/Electron/database: split contract from implementation.

## Public APIs

Use feature `index.ts` files only to expose intentional public surface. Avoid broad barrels that introduce cycles or hide ownership. Internal modules should import siblings directly; other features should import only the public feature API.


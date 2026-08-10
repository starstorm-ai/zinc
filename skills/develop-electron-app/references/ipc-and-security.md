# IPC and Security

Read this reference before changing BrowserWindow, Preload, IPC, navigation, remote content, permissions, protocol, deep links, external URLs, secrets, updates, or plugins.

## Security invariants

- Keep `contextIsolation: true`, `nodeIntegration: false`, renderer `sandbox: true`, and `webSecurity` enabled.
- Load local or HTTPS/WSS content only. Prefer a restricted custom protocol over broad `file://` privileges for new applications.
- Apply a restrictive Content Security Policy; do not weaken it to fix a bundling problem without root-cause analysis.
- Deny permissions by default and allow only required origins/capabilities.
- Restrict `will-navigate`, `setWindowOpenHandler`, webviews, downloads, external URLs, and protocol handlers.
- Validate the sending frame/window for every privileged IPC message.
- Never expose raw `ipcRenderer`, Electron modules, Node primitives, or channel-parameterized send/invoke/on APIs.
- Never pass the `IpcRendererEvent` object to page callbacks.
- Avoid `@electron/remote`, synchronous IPC, and untrusted `shell.openExternal` targets.
- Keep secrets and filesystem authority out of Renderer and persisted client stores.

## Contract-first IPC recipe

1. Define versioned, structured-clone-safe Zod request/result/error/event schemas.
2. Register a fixed channel name such as `files:open`.
3. Validate sender identity/origin before reading data or causing side effects.
4. Parse raw arguments in Main and map failures to a stable error envelope.
5. Call a service/use case; keep handler logic thin.
6. Validate provider/external data before returning it.
7. Expose a named preload method with typed arguments and result.
8. Wrap Main-to-Renderer listeners so callbacks receive payload only.
9. Return an idempotent unsubscribe function.
10. Test authorized success, invalid payload, untrusted sender, error mapping, duplicate requests, cancellation, and listener cleanup.

## Safe shape

```ts
// preload
contextBridge.exposeInMainWorld("desktop", {
  openFile: (input: OpenFileInput) => ipcRenderer.invoke(Channels.openFile, input),
  onUpdate: (callback: (event: UpdateEvent) => void) => {
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      const parsed = updateEventSchema.safeParse(payload);
      if (parsed.success) callback(parsed.data);
    };
    ipcRenderer.on(Channels.updateEvent, listener);
    return () => ipcRenderer.off(Channels.updateEvent, listener);
  },
});
```

Do not expose this:

```ts
contextBridge.exposeInMainWorld("desktop", {
  send: ipcRenderer.send,
  invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
  on: ipcRenderer.on,
});
```

## Sender validation

Validate with a URL parser and an allowlist appropriate to the application protocol/dev server. For multi-window apps, also verify the sender's expected window/capability. Do not rely on a caller-provided window ID.

Treat iframes, child windows, embedded remote content, plugins, and compromised renderer code as potentially hostile.

## Paths and external URLs

- Prefer native dialogs, bookmarks, scoped roots, or opaque handles over accepting arbitrary absolute paths from Renderer.
- Canonicalize and constrain paths in Main before access; account for symlinks and traversal.
- Allowlist `https:` origins before opening an external URL; reject credentials and unexpected protocols.
- Never interpolate untrusted input into a shell command. Use executable plus argument arrays with `shell: false`.

## Errors and secrets

Use a serializable error envelope such as `{ code, message, details?, correlationId? }`. Do not return raw Error/ZodError/provider stderr/stacks to Renderer in production. Redact tokens, cookies, authorization headers, filesystem secrets, environment variables, and sensitive user content from logs and telemetry.

## Remote content and plugins

Do not grant a remote page the application's privileged preload. Use an isolated session/partition and a capability-specific bridge—or no bridge. Treat plugins as separate principals with manifests, permissions, resource limits, cancellation, and narrow message schemas; prefer an isolated utility process for untrusted/crash-prone Node plugins.

## Distribution hardening

- Keep Electron current within the project's supported release policy.
- Review fuses such as RunAsNode, NodeOptions, inspector, cookie encryption, ASAR integrity, and only-load-from-ASAR.
- Sign code and updates; protect signing keys outside the repository.
- Verify update metadata, download transport, publisher identity, rollback, and staged rollout.
- Rebuild and package-test native modules against Electron's ABI.

## Official sources

- [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security)
- [Electron context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation)
- [Electron IPC](https://www.electronjs.org/docs/latest/tutorial/ipc)
- [Electron process sandboxing](https://www.electronjs.org/docs/latest/tutorial/sandbox)
- [Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses)


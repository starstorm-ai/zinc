# Zustand State Management

Use this reference when Zustand is installed or the user explicitly requests it. Do not introduce Zustand into a repository with a coherent alternative unless migration is in scope.

## When to use Zustand

Use Zustand for renderer state shared across a meaningful component subtree, state consumed outside React, feature state that benefits from a testable store, or coordinated UI state that would otherwise require excessive prop threading.

Prefer derived values, `useState`, or `useReducer` for narrower state. Do not use Zustand as a substitute for Main services, persistence repositories, a query cache, or cross-process authority.

## Store boundaries

- Prefer one store per bounded feature.
- Use an application store only for genuinely cross-feature UI/session state.
- Use store factories (`createStore`) for multi-window instances, dependency injection, reusable components, or isolated tests.
- Keep Main/backend state authoritative; store only renderer projections, cache metadata, selection, drafts, and view state.
- Normalize large entity collections as `byId` plus ordered IDs.

## State shape

- Store the minimal source state; derive the rest with selectors.
- Replace contradictory booleans with a discriminated status such as `idle | loading | ready | error`.
- Keep actions near their state; separate action modules only when size/testability improves.
- Update arrays/objects immutably.
- Keep non-serializable resources such as subscriptions, Electron events, DOM nodes, promises, workers, and abort controllers outside persisted state.

## Component subscriptions

Select only what the component renders or invokes:

```ts
const selectedId = useEditorStore((state) => state.selectedId);
const selectNode = useEditorStore((state) => state.selectNode);
```

Avoid subscribing to the entire store:

```ts
const state = useEditorStore(); // avoid in application components
```

Use stable selectors. Use `useShallow` when a computed object/array should rerender only on shallow changes; do not apply it reflexively to hide an unstable state design. Do not call `getState()` during render to bypass React subscriptions.

## Async actions and clients

Zustand actions may orchestrate async renderer work, but call an injected typed client/bridge rather than Electron or Node directly. Track request identity/cancellation when stale responses can win. Keep domain policy and privileged side effects in Main/services.

```ts
export const createDocumentStore = (client: DocumentClient) =>
  createStore<DocumentState>()((set, get) => ({
    status: "idle",
    document: undefined,
    load: async (id) => {
      const requestId = crypto.randomUUID();
      set({ status: "loading", requestId });
      const document = await client.get(id);
      if (get().requestId === requestId) set({ status: "ready", document });
    },
  }));
```

Handle errors/cancellation in real code; the example only shows stale-response protection.

## Slices

Use slices only when one coordinated store has become large enough to need modular ownership. Apply middleware to the combined store rather than individual slices. Keep cross-slice actions explicit and avoid circular slice dependencies.

## Persistence

Persist only intentional non-sensitive preferences or recoverable drafts. Always define:

- `partialize` to allowlist fields.
- `version` for the persisted shape.
- `migrate` for version changes.
- Hydration/error behavior where startup depends on persisted data.

Do not persist secrets, authentication tokens, raw Main data, live tasks, subscriptions, functions, or large transient responses. For sensitive/durable data, use a Main-owned repository and OS-backed secure storage as appropriate.

## Testing

- Create a fresh store per test.
- Test actions and selectors without React when possible.
- Test persistence migration and partialization.
- Test stale request, reset, error, and hydration behavior.
- Test multi-window stores for accidental singleton leakage.

## Official sources

- [Zustand introduction](https://zustand.docs.pmnd.rs/)
- [Zustand slices pattern](https://zustand.docs.pmnd.rs/learn/guides/slices-pattern)
- [Zustand useShallow](https://zustand.docs.pmnd.rs/learn/guides/prevent-rerenders-with-use-shallow)
- [Zustand persist](https://zustand.docs.pmnd.rs/reference/middlewares/persist)


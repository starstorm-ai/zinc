# React Renderer UI

Use this reference for React component placement, state ownership, feature UI, accessibility, and renderer performance. Reuse the repository's existing framework, design system, and styling approach; do not introduce React or a second component library solely because examples use it.

## Recommended layers

```text
renderer/
  app/
    bootstrap.tsx
    providers.tsx
    router.tsx
    layouts/
  features/<feature>/
    components/
    hooks/
    model/
    store/
    <feature>.client.ts
    index.ts
  components/ui/
  hooks/                 # only truly cross-feature hooks
  lib/                   # small, named pure infrastructure helpers
```

### App

Own renderer bootstrap, providers, routing, top-level error boundaries, window-specific layout, and application composition. Avoid accumulating feature implementation in the root component.

### Feature

Own a user-visible capability's components, hooks, state, view models, clients, styles, and tests. A feature may compose UI primitives and typed clients but should not expose internals to unrelated features.

### UI components

Own business-free primitives and reusable presentation: buttons, inputs, dialogs, list shells, loading/empty/error states, layout primitives, and design-system wrappers. They must not call IPC, access product stores, or import features.

## State placement

Choose the narrowest owner:

1. Derive values during render/selectors when possible.
2. Use component state for local interaction.
3. Use a reducer for complex local transitions.
4. Lift state to the nearest shared owner.
5. Use a feature store when state crosses a meaningful subtree or non-React code.
6. Use an app-wide store only for genuinely cross-feature state.
7. Keep Main/server state authoritative and project snapshots/events into Renderer.

Avoid contradictory booleans, duplicated derived values, mirrored props, and deeply nested mutable shapes. Prefer status unions and normalized entities.

## Component rules

- Let a component own local UI state; do not split every component into artificial container/presentational pairs.
- Move side-effect orchestration into feature hooks/actions/clients when it is reused or obscures rendering.
- Keep data transformation pure and separately testable.
- Use stable keys and selectors for event streams and large collections.
- Colocate styles and tests with the owning feature/component.
- Expose intentional feature APIs through `index.ts`; avoid broad barrels and import cycles.
- Do not create one-line wrappers unless they enforce a real design, accessibility, or API constraint.

## UX states

Model and test loading, empty, partial, error, disabled, offline, reconnecting, canceling, and stale-data states where relevant. Prevent duplicate submissions and stale async responses from overwriting newer state. Provide explicit retry/cancel affordances for long work.

## Accessibility and desktop behavior

- Give icon-only controls an accessible name and tooltip where useful.
- Do not encode status only with color.
- Preserve visible focus and keyboard navigation.
- Use semantic roles and live regions intentionally, not indiscriminately.
- Associate validation messages with fields.
- Respect OS scaling, high contrast, reduced motion, locale, keyboard conventions, and native menu shortcuts.
- Keep window resize/minimum-size behavior usable; put scrolling inside owned panels rather than accidental page overflow.

## Performance

- Measure with React/Chromium profiling before memoizing broadly.
- Virtualize genuinely large lists/logs and incrementally project high-volume events.
- Avoid storing derived arrays/objects when selectors can compute them.
- Offload sustained renderer CPU work to a Web Worker.
- Lazy-load expensive routes/features not needed at startup.
- Clean up event subscriptions, observers, timers, and workers.

## Official sources

- [React: choosing the state structure](https://react.dev/learn/choosing-the-state-structure)
- [React: sharing state between components](https://react.dev/learn/sharing-state-between-components)
- [Electron performance](https://www.electronjs.org/docs/latest/tutorial/performance)


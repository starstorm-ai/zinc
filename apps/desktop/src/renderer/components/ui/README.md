# Desktop UI components

This directory is the extraction boundary for renderer UI that can be reused by another Electron or React host.

## Dependency rule

Files in `components/ui` may depend on React, Fluent UI, and colocated CSS only. They must not import:

- `@any-harness/*` domain packages;
- Electron preload APIs such as `window.anyHarness`;
- files from `app` or `features`.

Host-specific behavior belongs in `features`. A feature converts workflow and execution state into the props and slots consumed by shared UI.

## Public surface

Import reusable components from `components/ui/index.ts`:

- `ChatCard`: message viewport plus a controlled or uncontrolled composer; message rendering is a slot.
- `NavigationPanel`: optionally open inline navigation shell with header, body, footer, and selection callbacks.
- `InspectorPanel`: optionally open detail shell with configurable side, header action, body, and footer slots.

The current Desktop app consumes these through:

- `features/node-interaction/components/agent-node-chat.tsx`;
- `features/projects/components/project-navigation-panel.tsx`;
- `features/inspector/components/selection-inspector-panel.tsx`.

If cross-repository source sharing becomes necessary, move this directory unchanged into a small React UI package. Keep the feature adapters in each host repository so workflow, IPC, and product-specific behavior do not leak into that package.

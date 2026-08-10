# Zod Contracts

Use this reference when Zod is installed or runtime validation is required. Inspect the installed Zod major version and use its matching API; do not silently upgrade Zod 3 to Zod 4.

## Boundary placement

Use Zod at untrusted or versioned boundaries:

- Renderer-to-Main IPC requests.
- Main-to-Renderer events and externally derived results.
- Deep links, command-line input, environment/config files.
- HTTP/WebSocket/plugin/provider payloads.
- Imported user files and persisted schema upgrades.
- Update metadata and extension manifests.

Do not repeatedly parse already trusted internal values without a boundary reason.

## Schema as source of type

Define the runtime schema and infer TypeScript types instead of duplicating interfaces:

```ts
import { z } from "zod";

export const openFileInputSchema = z.strictObject({
  requestId: z.string().min(1),
  extensions: z.array(z.string().min(1)).max(20),
});

export type OpenFileInput = z.infer<typeof openFileInputSchema>;
```

Use the equivalent strict-object API for the installed version.

## Contract design

- Use strict objects for security-sensitive commands so unexpected authority-bearing fields are rejected.
- Use discriminated unions for commands, events, results, and state machines.
- Bound strings, arrays, recursion, and payload sizes before expensive work.
- Keep DTOs structured-clone-safe and explicit about optional/null semantics.
- Add schema/document version fields for persisted data, public events, plugins, and long-lived IPC protocols.
- Use `.passthrough()` only when lossless forward compatibility is an explicit requirement.
- Use transforms for boundary normalization, not hidden business policy.

## Parse and errors

Use `safeParse` for expected validation branches and `parse` where a local invariant violation should throw. Use async variants for async refinement/transform.

Map validation failures to a stable serializable envelope:

```ts
type AppError = {
  code: "BAD_REQUEST" | "UNAUTHORIZED" | "INTERNAL";
  message: string;
  details?: unknown;
  correlationId?: string;
};
```

Do not send raw `ZodError`, stack traces, secrets, authorization values, or the complete rejected payload across IPC/logs. Return field-safe diagnostics only when the UI needs them.

## Input/output divergence

When coercion/transforms make schema input differ from output, use `z.input<typeof schema>` and `z.output<typeof schema>` intentionally. Store and pass the parsed output, not the original unknown input.

## Shared schema cautions

Shared contracts must remain process-neutral. If a sandboxed preload is not bundled and cannot load Zod at runtime, keep validation in Main and expose type-only DTOs to Preload; do not disable sandboxing to import a package. Detect the project's preload bundling model before choosing runtime imports.

## Tests

- Valid request/result/event fixtures.
- Missing, extra, wrong-type, oversized, and malicious fields.
- Every discriminated union variant.
- Version upgrade and future-version behavior.
- Redacted error mapping.
- Input/output transform behavior.
- Compatibility tests when more than one app version may communicate.

## Official sources

- [Zod basic usage, safeParse, and inferred types](https://zod.dev/basics)
- [Zod schema API](https://zod.dev/api)


# Code architecture

Use this reference when creating or reorganizing package source, defining public APIs, or choosing runtime-specific entry points.

## Start from the contract

1. Enumerate supported imports such as `pkg`, `pkg/node`, or `pkg/plugin`.
2. Define the runtime and type surface of each import.
3. Map each public entry to one cohesive source module.
4. Keep implementation-only modules behind that boundary.

Do not infer that every source directory needs a public subpath. Export the smallest stable surface consumers need.

## Organize source

Prefer a recognizable separation such as:

```text
src/          authored runtime code
test/         tests or consumer fixtures
dist/         generated publish output
examples/     executable usage examples, when valuable
```

Adapt names to the repository. Within `src`, group files by capability or domain. A feature folder may contain its implementation, helpers, and focused tests. Avoid top-level `utils/`, `types/`, and `services/` buckets when the files belong to specific capabilities.

Use `index` modules as deliberate public façades, not as recursive export collectors. Internal modules should import their concrete dependencies rather than importing back through a public barrel; this reduces cycles and makes boundaries visible.

## Choose module formats

- Prefer ESM-only for new packages when the supported consumer set allows it.
- Publish CommonJS only when real consumers require `require()` or the host ecosystem requires it.
- For dual packages, produce both formats from one implementation and test both. Avoid separate mutable singleton state across import and require paths.
- Use explicit file extensions and the package `type` consistently with emitted files.
- Keep environment-specific implementations behind explicit conditional or subpath exports. Supply a safe `default` condition where appropriate.

Do not add a `browser` build merely because the source compiles. Check Node built-ins, globals, conditional code, bundle side effects, and target syntax.

## Design types

- Generate declarations from the same public source that produces runtime exports.
- Ensure every exported runtime symbol and subpath has a matching type surface.
- Avoid exposing private classes or internal third-party types through inferred declarations unintentionally.
- Use type-only imports where required by the compiler configuration.
- Test declarations from a consumer project; successful declaration emission alone is insufficient.

## Design CLI packages

- Keep command parsing and process I/O in a thin executable adapter.
- Put reusable behavior in importable modules that can be tested without spawning a process.
- Verify the `bin` target exists in the tarball, starts with a portable Node shebang when applicable, and exits with meaningful status codes.
- Do not run substantive work when the library entry is imported.

## Refactor existing packages

- Inventory documented entry points and repository-wide imports before moving files.
- Preserve stable entry points with adapters when feasible.
- Separate a breaking API change from unrelated cleanup so the compatibility impact is reviewable.
- Treat newly restricting `exports`, renaming subpaths, changing module format, or changing singleton identity as potential breaking changes.
- Prefer narrow internal improvements over imposing a universal folder template on a mature package.

# Compatibility and testing

Use this reference when verifying entry points, declarations, module formats, runtime support, binaries, workspaces, or packed artifacts.

## Layer the checks

1. Run focused tests for changed behavior.
2. Run static analysis, typecheck, lint, and the package build.
3. Inspect the manifest and output paths with `scripts/inspect-package.mjs`.
4. Inspect the packlist with `npm pack --dry-run --json`.
5. Create the tarball and install it into isolated consumer fixtures.
6. Run the full supported compatibility matrix when the change affects packaging or shared behavior.

Use the repository's package manager for repository tasks. Use npm's pack command when validating what npm would publish.

## Test the public surface

For every documented export or executable, verify as applicable:

- ESM static import and dynamic import
- CommonJS require when promised
- TypeScript resolution and type checking
- browser or worker bundling when promised
- supported Node.js versions
- default and named exports
- public subpaths
- CLI invocation, arguments, stdout/stderr, and exit codes
- behavior with optional peers present and absent

Import the package by its package name from a consumer fixture. Avoid relative imports into `src` or `dist`, which bypass package resolution.

## Verify a tarball consumer

- Build the package using the same path CI or release automation uses.
- Run `npm pack --json` and record the resulting tarball path.
- Create a temporary project outside the package tree.
- Install the tarball without relying on workspace links or hoisted dependencies.
- Run minimal JavaScript and TypeScript consumers for every promised module system.
- Inspect failures for missing files, undeclared runtime dependencies, incorrect conditions, declaration mismatches, and accidental dependence on repository state.
- Remove the temporary fixture and tarball after recording results when they were created only for validation.

Do not use `npm link` as the only consumer test; symlinks and workspace resolution can hide packaging defects.

## Inspect packed contents

Confirm that the tarball contains all exported runtime files, declarations, source maps intended for consumers, README, and license. Confirm that it excludes source secrets, credentials, environment files, fixtures with private data, caches, coverage, local configuration, and unrelated build artifacts.

Check install size and unexpected bundled dependencies when package size matters. Treat `files` as the primary allowlist; use ignore files as an additional control rather than the only safety boundary.

## Interpret failures

- A build failure is an implementation or configuration failure.
- An import failure after a successful build is a package-contract failure.
- A declaration failure in the fixture is a consumer type-surface failure.
- A test that only passes inside the workspace may indicate undeclared or hoisted dependencies.
- A difference between source behavior and tarball behavior is release-blocking.

Report commands, runtime versions, supported paths exercised, and any matrix cells not tested.

# Package configuration

Use this reference when editing `package.json`, TypeScript or build configuration, dependencies, module outputs, or workspace metadata.

## Package manager and workspace

- Detect the package manager from `packageManager`, lockfiles, workspace configuration, and repository instructions.
- Use the pinned version when available. Do not generate a second lockfile.
- Run commands from the workspace root when the tool expects root resolution; scope commands to the target package when supported.
- Use the repository's workspace dependency protocol and versioning convention.

## Manifest contract

Keep these fields mutually consistent:

- `name`, `version`, `private`, `description`, `license`, and `repository`
- `type` and emitted file extensions
- `main` only for required legacy compatibility
- `types` for the main declaration entry when consumers or tools need it
- `exports` for the complete supported public surface
- `bin` for executable entry points
- `files` for a positive publish allowlist
- `engines` for actual runtime support
- `sideEffects` only when its tree-shaking claim is accurate
- `publishConfig` for intentional access, registry, or tag policy

For new packages targeting maintained Node.js versions, prefer `exports`. For an existing package, inventory deep imports before adding it because unlisted paths become inaccessible.

Example shape; adapt conditions and extensions to actual output:

```json
{
  "type": "module",
  "files": ["dist"],
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    },
    "./feature": {
      "types": "./dist/feature.d.ts",
      "import": "./dist/feature.js"
    }
  }
}
```

Do not copy this shape blindly. Some tools require a `default` condition or legacy fields, and CommonJS output needs a compatible extension and condition strategy.

## Dependency classification

- Put packages imported by published runtime code in `dependencies`, unless the package is intentionally supplied by the host.
- Put build, test, lint, documentation, and local development tools in `devDependencies`.
- Use `peerDependencies` when consumers must provide a compatible shared host or framework instance. Add the same package to `devDependencies` when local tests need an installation.
- Mark a peer optional only when the package works without it and gates the integration at runtime.
- Use `optionalDependencies` for install-time dependencies whose absence is handled correctly.
- Keep dependency ranges no broader than tested compatibility and no narrower than required.

Check generated declarations for leaked third-party types; a type-only dependency can still be required by consumers.

## Build configuration

- Use plain `tsc` when declaration emission and unbundled modules meet the contract.
- Use the existing bundler when bundling, syntax lowering, multiple formats, or asset handling is required.
- Keep build outputs deterministic and disposable. Generate them from authored source rather than editing them directly.
- Align TypeScript module resolution with the runtime and bundler. Do not silence resolution errors using unrelated path aliases.
- Include source maps when they materially improve consumer debugging and do not expose unwanted source.

## Package scripts

Provide predictable scripts through existing repository conventions, commonly `build`, `test`, `typecheck`, `lint`, and a release gate such as `prepack`. Keep lifecycle scripts minimal: install-time scripts execute on consumer machines and increase supply-chain and portability risk.

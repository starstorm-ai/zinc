---
name: develop-js-package
description: Design, create, implement, refactor, debug, test, package, and prepare releases for JavaScript or TypeScript npm packages. Use for package source architecture, public API boundaries, package.json and exports configuration, ESM/CommonJS interoperability, declaration files, dependency classification, CLI or browser libraries, workspace packages, consumer testing, tarball inspection, SemVer analysis, and npm release preparation. Apply to new or existing standalone packages and packages inside monorepos; do not use for ordinary application-only work that does not expose a reusable package boundary.
---

# Develop JS Package

Develop npm packages from the consumer-facing contract inward. Preserve repository conventions unless the task requires changing them, and treat the packed tarball—not the source tree—as the delivered product.

## Follow the workflow

### 1. Discover constraints

- Read repository instructions and inspect the relevant package, workspace configuration, lockfile, CI, supported runtimes, and dirty worktree before editing.
- Infer the existing package manager and invoke it through the repository's pinned version or Corepack when configured. Do not migrate package managers or replace the build/test stack without a task-driven reason.
- Determine whether the target is a library, CLI, plugin, build-time tool, or mixed package; whether it targets Node.js, browsers, workers, or multiple environments; and whether it is public, private, or unpublished.
- Identify current consumers and compatibility promises before reorganizing existing source or adding `exports`.

### 2. Define the package contract

- List supported import paths, runtime environments, module formats, type surfaces, side effects, and minimum runtime versions.
- Design the public API before choosing folders. Keep implementation details unexported and avoid accidental public barrels.
- Prefer one canonical implementation. Add CommonJS, browser, or other output variants only when consumer requirements justify their cost.
- Read [references/code-architecture.md](references/code-architecture.md) for source layout, public-boundary, CLI, browser, and refactoring decisions.

### 3. Configure the package

- Make `package.json`, build output, declarations, and actual files agree. Treat `exports` as an allowlist of supported entry points.
- Classify dependencies by consumer responsibility and runtime usage; do not move packages between dependency groups mechanically.
- Keep workspace-local conventions consistent and avoid introducing a second tool that solves the same job.
- Read [references/package-configuration.md](references/package-configuration.md) when changing manifests, module formats, TypeScript, build tools, dependency groups, or workspaces.

### 4. Implement by stable boundaries

- Organize code around cohesive capabilities and stable public entry points, not around generic file types.
- Keep internal imports directed toward lower-level modules; avoid cycles introduced by public barrel files.
- Preserve observable behavior unless the user requests a breaking change. Separate compatibility work from unrelated cleanup.
- Add or update tests with each changed contract. Test public imports rather than reaching through internal paths.

### 5. Verify the deliverable

- Run the narrowest relevant repository checks first, then the full required build, typecheck, lint, and test commands.
- For an existing package, run `node <skill-directory>/scripts/inspect-package.mjs <package-directory>` and resolve findings that are relevant to the task. The script is read-only and uses exit code 1 for structural errors.
- Inspect `npm pack --dry-run --json` or the package manager's equivalent before release-related work. Install the generated tarball into temporary consumer fixtures when entry points, declarations, module formats, or binaries changed.
- Exercise every supported public entry point from the environments and module systems promised by the package.
- Read [references/compatibility-and-testing.md](references/compatibility-and-testing.md) for the verification matrix and consumer-fixture procedure.

### 6. Prepare releases safely

- Derive the SemVer recommendation from the consumer-visible diff, not the size of the source change.
- Report the proposed version, release notes, packed-file inventory, compatibility results, and remaining risks.
- Treat `npm publish`, registry authentication, dist-tag changes, deprecation, unpublish, Git tags, pushes, and releases as external mutations. Perform them only when the user explicitly authorizes the specific action.
- Prefer current npm trusted publishing and provenance guidance over long-lived automation tokens when the hosting environment supports it; verify current requirements rather than hardcoding tool versions.
- Read [references/release-and-security.md](references/release-and-security.md) for release gates, supply-chain checks, and authorization boundaries.

## Apply these decision rules

- Prefer ESM-only for a new package when confirmed consumers support it; otherwise choose compatibility deliberately. Do not default to dual publishing.
- Preserve documented or widely used deep imports when adding `exports`, or identify their removal as a breaking change.
- Keep source, generated output, tests, and examples distinguishable. Do not edit generated output by hand when a source-controlled build produces it.
- Make each public subpath independently usable, typed, tested, and present in the tarball.
- Avoid runtime dependencies for development-only tooling. Use `peerDependencies` only when the consumer must supply and share a compatible host instance.
- Do not claim compatibility from a successful build alone. Validate the consumer-facing tarball.
- Do not broaden a package's public API merely to make internal tests convenient.

## Report completion

Summarize the public-contract changes, implementation structure, validation commands and results, consumer compatibility, packed contents, and any release action that remains intentionally unperformed.

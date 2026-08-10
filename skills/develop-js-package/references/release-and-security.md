# Release and security

Use this reference for SemVer decisions, release preparation, npm publishing, provenance, package access, dist-tags, deprecation, or unpublishing.

## Enforce authorization boundaries

Release analysis and local packing are reversible preparation. Publishing, changing registry state, authenticating, creating or pushing Git tags, pushing commits, creating hosted releases, changing dist-tags, deprecating, and unpublishing are external mutations.

Perform an external mutation only when the user explicitly requests that action and the exact package, version, registry, access level, and source revision are known. Never infer publish authorization from requests such as “prepare a release,” “make it publishable,” or “check the package.”

## Determine SemVer from consumers

- Recommend `major` for removed or incompatible public behavior, entry points, types, runtime requirements, module loading, or peer requirements.
- Recommend `minor` for backward-compatible public capabilities.
- Recommend `patch` for backward-compatible fixes and internal changes.
- Treat prerelease identifiers and `0.x` policies according to the repository's documented convention; state the convention used.

Include JavaScript behavior, TypeScript declarations, CLI output and exit status, package exports, supported runtimes, and side-effect behavior in the compatibility analysis.

## Apply release gates

Before an authorized publish:

1. Confirm a clean, intended source revision and correct package workspace.
2. Confirm package name ownership, registry, access, and target dist-tag.
3. Run the complete build, tests, types, lint, and supported runtime matrix.
4. Inspect `npm pack --dry-run --json` and install the actual tarball in clean fixtures.
5. Check the tarball for secrets, private data, unwanted source, and missing license or documentation.
6. Verify the proposed version is not already published and release notes match the consumer-visible diff.
7. Prefer npm trusted publishing through a supported CI identity; verify current official npm requirements at execution time.
8. Use provenance for eligible public packages and ensure repository metadata matches the source repository.
9. Require strong account protection and least-privilege credentials when trusted publishing is unavailable.
10. Publish once, verify registry metadata and installation, then report the immutable result.

Avoid long-lived write tokens in repository secrets when OIDC trusted publishing is available. Never print tokens, copy authentication files into fixtures, or expose environment values in logs.

## Handle lifecycle scripts carefully

Treat `preinstall`, `install`, and `postinstall` as code executed on consumer machines. Retain or introduce them only when essential, make them cross-platform and deterministic, avoid network access where possible, and document failure behavior. Review `prepack`, `prepare`, and publish workflows for commands that mutate source or include uncommitted output.

## Treat destructive registry actions separately

Deprecation, dist-tag reassignment, and unpublish affect existing consumers and require explicit, action-specific approval. Prefer publishing a corrective version or deprecating a bad version over unpublishing when policy and circumstances allow. Verify current registry rules immediately before acting.

## Report the release state

Report the proposed or published version, registry, access, dist-tag, source revision, verification evidence, provenance status, and any action deliberately left pending. Never imply that preparation means publication occurred.

import { DomainError } from "@any-harness/core";
import type { NodeDefinition, VersionedNodeInput, VersionedNodeOutput } from "../model";

export function upgradeNodeSchema(input: VersionedNodeInput, definition: NodeDefinition): VersionedNodeOutput {
  if (input.kindVersion < definition.oldestSupportedVersion) {
    throw new DomainError("NODE_VERSION_TOO_OLD", `Node ${input.kind} version ${input.kindVersion} is no longer supported`);
  }
  if (input.kindVersion > definition.latestVersion) {
    throw new DomainError("NODE_VERSION_TOO_NEW", `Node ${input.kind} version ${input.kindVersion} is newer than ${definition.latestVersion}`);
  }
  let current = structuredClone(input);
  while (current.kindVersion < definition.latestVersion) {
    const upgrade = definition.upgrades.find((candidate) => candidate.fromVersion === current.kindVersion);
    if (!upgrade || upgrade.toVersion !== current.kindVersion + 1) {
      throw new DomainError("NODE_UPGRADE_MISSING", `Missing ${input.kind} upgrade from version ${current.kindVersion}`);
    }
    current = upgrade.upgrade(current);
    if (current.kindVersion !== upgrade.toVersion) {
      throw new DomainError("NODE_UPGRADE_INVALID", `Node upgrade did not produce version ${upgrade.toVersion}`);
    }
  }
  return current;
}

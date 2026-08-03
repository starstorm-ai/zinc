export type CapabilityId = string;

export interface ExtensionManifest {
  readonly id: string;
  readonly version: string;
  readonly capabilities: readonly CapabilityId[];
}

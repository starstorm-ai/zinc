import type { CapabilityId, JsonSchema, JsonValue } from "@any-harness/core";

export type NodeKind = `${string}:${string}`;

export const BUILTIN_NODE_KINDS = {
  agent: "any-harness:agent",
  shell: "any-harness:shell",
  if: "any-harness:if",
  parallel: "any-harness:parallel",
  join: "any-harness:join",
  loop: "any-harness:loop",
  approval: "any-harness:approval",
} as const satisfies Record<string, NodeKind>;

export type BuiltinNodeKind = typeof BUILTIN_NODE_KINDS[keyof typeof BUILTIN_NODE_KINDS];

export function parseNodeKind(input: string): NodeKind {
  if (!/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/.test(input)) {
    throw new Error(`INVALID_NODE_KIND: ${input}`);
  }
  return input as NodeKind;
}

export type BindingValue =
  | { kind: "literal"; value: JsonValue }
  | { kind: "path"; source: string }
  | { kind: "expression"; language: "javascript"; source: string }
  | { kind: "template"; source: string }
  | { kind: "default" };

export interface FieldBinding {
  target: string;
  value: BindingValue;
  optional?: boolean;
}

export interface StateWriteBinding {
  channel: string;
  value: BindingValue;
  when?: { language: "javascript"; source: string };
  applyOn?: Array<"success" | "failure">;
}

export interface NodeIoContract {
  inputSchema: JsonSchema;
  bindings: FieldBinding[];
  outputSchema: JsonSchema;
  stateWrites?: StateWriteBinding[];
}

export interface TimeoutPolicy {
  durationMs: number;
}

export interface RetryPolicy {
  maxAttempts: number;
  backoffMs?: number;
  backoffMultiplier?: number;
  retryOnExitCodes?: number[];
  retryOnErrorCodes?: string[];
}

export interface WorkflowNodeSpec {
  id: string;
  kind: NodeKind;
  kindVersion: number;
  name: string;
  config: Record<string, unknown>;
  io: NodeIoContract;
  timeout?: TimeoutPolicy;
  retry?: RetryPolicy;
}

export interface NodePresentation {
  displayName: string;
  description?: string;
  category: string;
  iconKey?: string;
}

export interface NodeDiagnostic {
  code: string;
  message: string;
  nodeId: string;
  path?: string;
}

export interface VersionedNodeInput {
  kind: NodeKind;
  kindVersion: number;
  config: Record<string, unknown>;
}

export type VersionedNodeOutput = VersionedNodeInput;

export interface NodeSchemaUpgrade {
  readonly fromVersion: number;
  readonly toVersion: number;
  upgrade(input: VersionedNodeInput): VersionedNodeOutput;
}

export interface NodeDefinition {
  readonly kind: NodeKind;
  readonly oldestSupportedVersion: number;
  readonly latestVersion: number;
  readonly presentation: NodePresentation;
  readonly upgrades: readonly NodeSchemaUpgrade[];
  configSchema(version: number): JsonSchema;
  normalizeConfig(config: Record<string, unknown>, version?: number): Record<string, unknown>;
  defaultIo(config: Record<string, unknown>): NodeIoContract;
  inputSchema(config: Record<string, unknown>): JsonSchema;
  outputSchema(config: Record<string, unknown>): JsonSchema;
  outlets(config: Record<string, unknown>): readonly string[];
  requiredCapabilities(config: Record<string, unknown>): readonly CapabilityId[];
  validate(node: WorkflowNodeSpec): readonly NodeDiagnostic[];
}

export interface NodeDefinitionRegistryPort {
  get(kind: NodeKind): NodeDefinition;
  has(kind: NodeKind): boolean;
  list(): readonly NodeDefinition[];
  normalize(node: Omit<WorkflowNodeSpec, "io"> & { io?: NodeIoContract }): WorkflowNodeSpec;
}

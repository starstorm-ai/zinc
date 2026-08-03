import type { JsonSchema } from "@any-harness/core";

export type CodexApprovalPolicy = "untrusted" | "on-failure" | "on-request" | "never";
export type CodexSandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export interface AgentProfile {
  id: string;
  type: "codex" | "fake" | "custom";
  runtimeKind: string;
  name: string;
  commandPath: string;
  defaultModel?: string;
  appServerArgs: string[];
  defaultEnv: Record<string, string>;
  supportedModes: Array<"oneshot" | "interactive">;
  approvalPolicy?: CodexApprovalPolicy;
  sandboxMode?: CodexSandboxMode;
  networkAccess?: boolean;
  connectorConfig?: Record<string, unknown>;
}

export type AgentReportedOutcome = "pass" | "failure" | "partial" | "blocked" | "unknown";

export interface AgentResultContract {
  submission: "disabled" | "optional" | "required";
  resultSchema?: JsonSchema;
  maxBytes: number;
  allowRevisions: boolean;
  evidence: { artifacts: boolean; metrics: boolean; issues: boolean };
}

export interface AgentDetection {
  profile: AgentProfile;
  installed: boolean;
  modes: string[];
}

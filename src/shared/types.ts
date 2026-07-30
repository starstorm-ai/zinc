export type NodeStatus =
  | "pending"
  | "ready"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "skipped"
  | "canceling"
  | "canceled";

export type RunStatus =
  | "created"
  | "preparing"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "canceling"
  | "canceled";

export type WorkflowNodeType =
  | "agent"
  | "shell"
  | "if"
  | "parallel"
  | "join"
  | "loop"
  | "approval";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonSchema = Record<string, unknown>;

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

export interface StateChannelContract {
  schema: JsonSchema;
  initial?: JsonValue;
  scope: "run" | "controlScope";
  reducer:
    | { kind: "replace" }
    | { kind: "append"; input: "item" | "items" }
    | { kind: "sum" }
    | { kind: "min" | "max" }
    | { kind: "mergeObject"; collision: "reject" | "first" | "last" }
    | { kind: "setByKey"; key: string; collision: "reject" | "first" | "last" };
}

export interface WorkflowStateContract {
  channels: Record<string, StateChannelContract>;
}

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  name: string;
  config: Record<string, unknown>;
  io: NodeIoContract;
  timeoutSec?: number;
  retry?: {
    maxAttempts: number;
    backoffMs?: number;
    backoffMultiplier?: number;
    retryOnExitCodes?: number[];
    retryOnErrorCodes?: string[];
  };
}

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  outlet: string;
}

export interface WorkflowDsl {
  schemaVersion: "0.3";
  version: number;
  id: string;
  name: string;
  description: string;
  status: WorkflowStatus;
  createdAt: string;
  updatedAt: string;
  state?: WorkflowStateContract;
  nodes: Array<WorkflowNode & { x: number; y: number }>;
  edges: WorkflowEdge[];
  settings: {
    maxConcurrency: number;
    defaultTimeoutSec: number;
    workspaceMode: "shared" | "isolatedPerRun" | "isolatedPerBranch";
  };
}

export interface UiWorkflowGraph {
  id: string;
  name: string;
  nodes: Array<WorkflowNode & { x: number; y: number }>;
  edges: WorkflowEdge[];
  state?: WorkflowStateContract;
  settings: WorkflowDsl["settings"];
}

export type WorkflowStatus = "draft" | "published" | "archived";

export interface WorkflowRecord {
  id: string;
  dslVersion: number;
  name: string;
  description?: string;
  status: WorkflowStatus;
  draftGraphJson: UiWorkflowGraph;
  projectId?: string;
  filePath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  workflowIds: string[];
  issues: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowVersionRecord {
  id: string;
  workflowId: string;
  version: number;
  dslJson: WorkflowDsl;
  validationJson: WorkflowValidationResult;
  createdAt: string;
}

export interface WorkflowValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface RunRecord {
  id: string;
  workflowId: string;
  workflowVersionId: string;
  startNodeId: string;
  status: RunStatus;
  initialInputJson: JsonValue;
  workspaceRoot: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  resultJson?: unknown;
  errorJson?: unknown;
  terminalExecutionIds?: string[];
}

export interface RunNodeRecord {
  id: string;
  runId: string;
  workflowNodeId: string;
  name: string;
  type: WorkflowNodeType;
  status: NodeStatus;
  attempt: number;
  latestExecutionId?: string;
  processStatus?: "completed" | "failed" | "canceled" | "timed_out";
  agentReportedOutcome?: "success" | "partial" | "blocked" | "failed" | "unknown";
  qualityStatus?: "passed" | "failed" | "needs_review" | "unknown";
  outputJson?: unknown;
  errorJson?: unknown;
  startedAt?: string;
  endedAt?: string;
}

export interface RunEvent {
  id: string;
  runId: string;
  nodeId?: string;
  type: string;
  payload: unknown;
  sequence: number;
  createdAt: string;
}

export interface RunGraphSnapshot {
  run: RunRecord;
  nodes: RunNodeRecord[];
  events: RunEvent[];
  workflow: WorkflowDsl;
  executions: NodeExecutionRecord[];
  tokens: FlowTokenRecord[];
  scopes: ControlScopeRecord[];
  joinArrivals: JoinArrivalRecord[];
  packets: DataPacketRecord[];
  stateSnapshots: StateSnapshotRecord[];
  stateUpdates: StateUpdateRecord[];
}

export type NodeExecutionStatus =
  | "pending"
  | "ready"
  | "running"
  | "waiting"
  | "retrying"
  | "succeeded"
  | "failed"
  | "skipped"
  | "canceling"
  | "canceled";

export interface NodeExecutionRecord {
  id: string;
  runId: string;
  workflowNodeId: string;
  inputTokenId?: string;
  inputPacketId: string;
  outputPacketId?: string;
  activationKey: string;
  scopeId: string;
  branchId?: string;
  iteration?: number;
  attempt: number;
  stateSnapshotId: string;
  outputStateSnapshotId?: string;
  selectedOutlets?: string[];
  failureDisposition?: "routed" | "unhandled";
  status: NodeExecutionStatus;
  outputJson?: unknown;
  errorJson?: unknown;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
}

export type FlowTokenStatus = "available" | "claimed" | "consumed" | "canceled";

export interface FlowTokenRecord {
  id: string;
  runId: string;
  workflowVersionId: string;
  targetNodeId: string;
  scopeId: string;
  branchId?: string;
  loopIteration?: number;
  sourceExecutionId: string;
  sourceOutlet: string;
  edgeId: string;
  stateSnapshotId: string;
  status: FlowTokenStatus;
  attempt: number;
  claimedByExecutionId?: string;
  createdAt: string;
  claimedAt?: string;
  consumedAt?: string;
}

export interface DataPacketRecord {
  id: string;
  runId: string;
  executionId: string;
  scopeId: string;
  port: "nodeInput" | "nodeOutput";
  valueJson: JsonValue;
  schemaHash: string;
  metadataJson?: Record<string, JsonValue>;
  createdAt: string;
}

export interface StateSnapshotRecord {
  id: string;
  runId: string;
  scopeId: string;
  version: number;
  valueJson: Record<string, JsonValue>;
  parentSnapshotId?: string;
  createdByExecutionId?: string;
  createdAt: string;
}

export interface StateUpdateRecord {
  id: string;
  runId: string;
  scopeId: string;
  executionId: string;
  channel: string;
  valueJson: JsonValue;
  previousSnapshotId: string;
  nextSnapshotId: string;
  createdAt: string;
}

export type ControlScopeKind = "root" | "parallel" | "loop";
export type ControlScopeStatus = "open" | "closing" | "completed" | "failed" | "canceled";

export interface ControlScopeRecord {
  id: string;
  runId: string;
  parentScopeId?: string;
  kind: ControlScopeKind;
  gatewayNodeId?: string;
  joinNodeId?: string;
  status: ControlScopeStatus;
  branchIds?: string[];
  iteration?: number;
  maxIterations?: number;
  metadataJson?: Record<string, unknown>;
  createdAt: string;
  endedAt?: string;
}

export interface JoinArrivalRecord {
  id: string;
  runId: string;
  scopeId: string;
  joinNodeId: string;
  branchId: string;
  tokenId: string;
  sourceExecutionId?: string;
  stateSnapshotId: string;
  status: "succeeded" | "failed" | "canceled";
  outputJson?: unknown;
  arrivedAt: string;
}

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

export interface RepositoryInfo {
  repoPath: string;
  gitRoot: string;
  currentBranch: string;
  headSha: string;
  isDirty: boolean;
}

export type CodexApprovalPolicy = "untrusted" | "on-failure" | "on-request" | "never";
export type CodexSandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type AgentSessionStatus = "created" | "running" | "completed" | "failed" | "canceled" | "timed_out";

export interface AgentSessionRecord {
  id: string;
  runId: string;
  nodeId: string;
  executionId: string;
  profileId: string;
  runtimeKind: string;
  protocolSessionId?: string;
  threadId?: string;
  turnId?: string;
  status: AgentSessionStatus;
  workspaceRoot: string;
  model?: string;
  metadataJson?: Record<string, unknown>;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
}

export type AgentMessageRole = "user" | "agent" | "system" | "tool";

export interface AgentMessageRecord {
  id: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  threadId?: string;
  turnId?: string;
  itemId?: string;
  role: AgentMessageRole;
  content: string;
  phase?: "commentary" | "final_answer";
  sequence: number;
  metadataJson?: Record<string, unknown>;
  createdAt: string;
}

export type AgentCallStatus = "inProgress" | "completed" | "failed" | "declined" | "canceled";

export interface AgentToolCallRecord {
  id: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  threadId: string;
  turnId: string;
  itemId: string;
  itemType: string;
  name: string;
  status: AgentCallStatus;
  inputJson?: unknown;
  outputJson?: unknown;
  errorJson?: unknown;
  sequence: number;
  createdAt: string;
  endedAt?: string;
}

export interface AgentMcpCallRecord {
  id: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  threadId: string;
  turnId: string;
  itemId: string;
  serverName: string;
  toolName: string;
  status: AgentCallStatus;
  inputJson?: unknown;
  outputJson?: unknown;
  errorJson?: unknown;
  sequence: number;
  createdAt: string;
  endedAt?: string;
}

export interface AgentProtocolEventRecord {
  id: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  threadId?: string;
  turnId?: string;
  direction: "client" | "server";
  kind: "request" | "response" | "notification" | "diagnostic";
  method: string;
  paramsJson: unknown;
  sequence: number;
  createdAt: string;
}

export type AgentServerRequestStatus = "pending" | "resolved" | "rejected" | "canceled";

export interface AgentServerRequestRecord {
  id: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  threadId?: string;
  turnId?: string;
  rpcRequestId: string | number;
  method: string;
  paramsJson: unknown;
  responseJson?: unknown;
  errorJson?: unknown;
  status: AgentServerRequestStatus;
  sequence: number;
  createdAt: string;
  resolvedAt?: string;
}

export type AgentReportedOutcome = "pass" | "failure" | "partial" | "blocked" | "unknown";

export interface AgentResultContract {
  submission: "disabled" | "optional" | "required";
  resultSchema?: Record<string, unknown>;
  maxBytes: number;
  allowRevisions: boolean;
  evidence: {
    artifacts: boolean;
    metrics: boolean;
    issues: boolean;
  };
}

export interface AgentStructuredResult {
  submissionId: string;
  revision: number;
  status: Exclude<AgentReportedOutcome, "unknown">;
  summary: string;
  result?: unknown;
  error?: { code: string; message: string; retryable: boolean };
  blocking?: { reason: string; requiredAction?: string };
  submittedAt: string;
}

export interface AgentResultDiagnostics {
  acceptedCount: number;
  rejectedCount: number;
  lastRejection?: { code: string; message: string; details?: unknown };
}

export type AgentRuntimeBindingStatus = "created" | "active" | "finalized" | "closed" | "expired";

export interface AgentRuntimeBindingRecord {
  id: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  attempt: number;
  status: AgentRuntimeBindingStatus;
  expiresAt: string;
  capabilitiesJson: Record<string, boolean>;
  createdAt: string;
  closedAt?: string;
}

export type AgentResultSubmissionStatus = "accepted" | "rejected" | "superseded" | "finalized" | "orphaned";

export interface AgentResultSubmissionRecord {
  id: string;
  bindingId: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  idempotencyKey: string;
  revision: number;
  status: AgentResultSubmissionStatus;
  resultStatus?: Exclude<AgentReportedOutcome, "unknown">;
  summary?: string;
  resultJson?: unknown;
  resultErrorJson?: unknown;
  blockingJson?: unknown;
  payloadHash: string;
  errorJson?: unknown;
  createdAt: string;
  finalizedAt?: string;
}

export interface AgentResultMetricRecord {
  id: string;
  bindingId: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  idempotencyKey: string;
  name: string;
  value: string | number | boolean;
  unit?: string;
  createdAt: string;
}

export interface AgentResultIssueRecord {
  id: string;
  bindingId: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  idempotencyKey: string;
  severity: "info" | "warning" | "error";
  code?: string;
  message: string;
  detailsJson?: unknown;
  createdAt: string;
}

export interface AgentResultArtifactRecord {
  id: string;
  bindingId: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  idempotencyKey: string;
  kind: "patch" | "markdown" | "json" | "text" | "binary" | "other";
  path: string;
  label?: string;
  mediaType?: string;
  createdAt: string;
}

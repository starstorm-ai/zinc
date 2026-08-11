import type { JsonValue } from "@any-harness/core";
import type { NodeKind } from "@any-harness/node-schema";
import type { CompiledWorkflow } from "@any-harness/workflow";

export type NodeRunStatus = "pending" | "ready" | "running" | "waiting" | "succeeded" | "failed" | "skipped" | "canceling" | "canceled";
export type ExecutionRunStatus = "created" | "preparing" | "running" | "waiting" | "succeeded" | "failed" | "canceling" | "canceled";
export type NodeAttemptStatus = "pending" | "ready" | "running" | "waiting" | "retrying" | "succeeded" | "failed" | "skipped" | "canceling" | "canceled";

export type ExecutionControlMode = "continuous" | "pause_requested" | "paused" | "stepping";

export interface ExecutionStepCohort {
  id: string;
  status: "dispatching" | "running" | "blocked";
  frontierAttemptIds: string[];
  pendingAttemptIds: string[];
  startedAt: string;
}

export interface ExecutionControlState {
  mode: ExecutionControlMode;
  requestedAt?: string;
  step?: ExecutionStepCohort;
}

export interface ExecutionEntry {
  nodeId: string;
  inputSource: "manual" | "node";
  submittedInput?: JsonValue;
  resolvedInput: JsonValue;
}

export interface ExecutionLineage {
  creationMode: "start" | "rerun" | "fork";
  sourceRunId?: string;
  sourceAttemptId?: string;
  rootRunId: string;
}

export interface ExecutionRun {
  id: string;
  revision: number;
  workflowId: string;
  workflowVersionId: string;
  startNodeId: string;
  agentThreadIds?: Record<string, string>;
  /** @deprecated Use agentThreadIds keyed by workflow node id. */
  agentThreadId?: string;
  status: ExecutionRunStatus;
  initialInput: JsonValue;
  workspaceRoot: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  result?: JsonValue;
  error?: JsonValue;
  terminalAttemptIds?: string[];
  control?: ExecutionControlState;
  entry?: ExecutionEntry;
  lineage?: ExecutionLineage;
}

export interface NodeExecutionActions {
  start: { enabled: boolean; reason?: string };
  retry: { enabled: boolean; attemptId?: string; reason?: string };
}

export interface NodeRunSummary {
  id: string;
  runId: string;
  workflowNodeId: string;
  name: string;
  kind: NodeKind;
  status: NodeRunStatus;
  attemptCount: number;
  activeAttemptCount: number;
  latestAttemptId?: string;
  processStatus?: "completed" | "failed" | "canceled" | "timed_out";
  agentReportedOutcome?: "success" | "partial" | "blocked" | "failed" | "unknown";
  qualityStatus?: "passed" | "failed" | "needs_review" | "unknown";
  latestOutput?: JsonValue;
  latestError?: JsonValue;
  startedAt?: string;
  endedAt?: string;
}

export interface ExecutionEvent {
  id: string;
  runId: string;
  nodeId?: string;
  type: string;
  payload: JsonValue;
  sequence: number;
  createdAt: string;
}

export interface NodeAttempt {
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
  failureDisposition?: "routed" | "unhandled" | "superseded";
  status: NodeAttemptStatus;
  output?: JsonValue;
  error?: JsonValue;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
}

export type ActivationTokenStatus = "available" | "claimed" | "consumed" | "canceled";

export interface ActivationToken {
  id: string;
  runId: string;
  workflowVersionId: string;
  targetNodeId: string;
  scopeId: string;
  branchId?: string;
  loopIteration?: number;
  sourceAttemptId: string;
  sourceOutlet: string;
  edgeId: string;
  stateSnapshotId: string;
  status: ActivationTokenStatus;
  attempt: number;
  claimedByAttemptId?: string;
  createdAt: string;
  claimedAt?: string;
  consumedAt?: string;
}

export interface DataPacket {
  id: string;
  runId: string;
  attemptId: string;
  scopeId: string;
  port: "nodeInput" | "nodeOutput";
  value: JsonValue;
  schemaHash: string;
  metadata?: Record<string, JsonValue>;
  createdAt: string;
}

export interface StateSnapshot {
  id: string;
  runId: string;
  scopeId: string;
  version: number;
  value: Record<string, JsonValue>;
  parentSnapshotId?: string;
  createdByAttemptId?: string;
  createdAt: string;
}

export interface StateUpdate {
  id: string;
  runId: string;
  scopeId: string;
  attemptId: string;
  channel: string;
  value: JsonValue;
  previousSnapshotId: string;
  nextSnapshotId: string;
  createdAt: string;
}

export type ExecutionScopeKind = "root" | "parallel" | "loop";
export type ExecutionScopeStatus = "open" | "closing" | "completed" | "failed" | "canceled";

export interface ExecutionScope {
  id: string;
  runId: string;
  parentScopeId?: string;
  kind: ExecutionScopeKind;
  gatewayNodeId?: string;
  joinNodeId?: string;
  status: ExecutionScopeStatus;
  branchIds?: string[];
  iteration?: number;
  maxIterations?: number;
  metadata?: Record<string, JsonValue>;
  createdAt: string;
  endedAt?: string;
}

export interface JoinArrival {
  id: string;
  runId: string;
  scopeId: string;
  joinNodeId: string;
  branchId: string;
  tokenId: string;
  sourceAttemptId?: string;
  stateSnapshotId: string;
  status: "succeeded" | "failed" | "canceled";
  output?: JsonValue;
  arrivedAt: string;
}

export interface ExecutionSnapshot {
  run: ExecutionRun;
  nodeSummaries: NodeRunSummary[];
  events: ExecutionEvent[];
  workflow: CompiledWorkflow;
  attempts: NodeAttempt[];
  tokens: ActivationToken[];
  scopes: ExecutionScope[];
  joinArrivals: JoinArrival[];
  packets: DataPacket[];
  stateSnapshots: StateSnapshot[];
  stateUpdates: StateUpdate[];
}

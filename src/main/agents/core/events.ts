import { z } from "zod";

const callStatusSchema = z.enum(["inProgress", "completed", "failed", "declined", "canceled"]);

export const agentRuntimeEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("protocol"),
    direction: z.enum(["client", "server"]),
    kind: z.enum(["request", "response", "notification", "diagnostic"]),
    method: z.string(),
    payload: z.unknown(),
    threadId: z.string().optional(),
    turnId: z.string().optional(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("message"),
    itemId: z.string().optional(),
    role: z.enum(["user", "agent", "system", "tool"]),
    content: z.string(),
    phase: z.enum(["commentary", "final_answer"]).optional(),
    threadId: z.string().optional(),
    turnId: z.string().optional(),
    metadata: z.record(z.unknown()).optional(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("tool_call"),
    itemId: z.string(),
    itemType: z.string(),
    name: z.string(),
    status: callStatusSchema,
    input: z.unknown().optional(),
    output: z.unknown().optional(),
    error: z.unknown().optional(),
    threadId: z.string(),
    turnId: z.string(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("mcp_call"),
    itemId: z.string(),
    serverName: z.string(),
    toolName: z.string(),
    status: callStatusSchema,
    input: z.unknown().optional(),
    output: z.unknown().optional(),
    error: z.unknown().optional(),
    threadId: z.string(),
    turnId: z.string(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("server_request"),
    requestId: z.string(),
    rpcRequestId: z.union([z.string(), z.number()]),
    method: z.string(),
    params: z.unknown(),
    threadId: z.string().optional(),
    turnId: z.string().optional(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("diagnostic"),
    level: z.enum(["info", "warning", "error"]),
    message: z.string(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    details: z.unknown().optional(),
    threadId: z.string().optional(),
    turnId: z.string().optional(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("result_submission"),
    status: z.enum(["accepted", "rejected", "finalized", "orphaned"]),
    submissionId: z.string(),
    revision: z.number(),
    resultStatus: z.enum(["pass", "failure", "partial", "blocked"]).optional(),
    summary: z.string().optional(),
    result: z.unknown().optional(),
    error: z.unknown().optional(),
    executionId: z.string(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("result_metric"),
    metricId: z.string(),
    name: z.string(),
    value: z.union([z.string(), z.number(), z.boolean()]),
    unit: z.string().optional(),
    executionId: z.string(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("result_issue"),
    issueId: z.string(),
    severity: z.enum(["info", "warning", "error"]),
    code: z.string().optional(),
    message: z.string(),
    details: z.unknown().optional(),
    executionId: z.string(),
    ts: z.string()
  }),
  z.object({
    type: z.literal("result_artifact"),
    artifactId: z.string(),
    kind: z.string(),
    path: z.string(),
    label: z.string().optional(),
    mediaType: z.string().optional(),
    executionId: z.string(),
    ts: z.string()
  })
]);

export const agentRuntimeResultSchema = z.object({
  processStatus: z.enum(["completed", "failed", "canceled", "timed_out"]),
  protocolSessionId: z.string().optional(),
  threadId: z.string().optional(),
  turnId: z.string().optional(),
  outputText: z.string(),
  errorText: z.string().optional(),
  structuredResult: z.object({
    submissionId: z.string(),
    revision: z.number(),
    status: z.enum(["pass", "failure", "partial", "blocked"]),
    summary: z.string(),
    result: z.unknown().optional(),
    error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }).optional(),
    blocking: z.object({ reason: z.string(), requiredAction: z.string().optional() }).optional(),
    submittedAt: z.string()
  }).optional(),
  structuredResultDiagnostics: z.object({
    acceptedCount: z.number(),
    rejectedCount: z.number(),
    lastRejection: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }).optional()
  }).optional(),
  evidence: z.object({
    artifactIds: z.array(z.string()),
    metricIds: z.array(z.string()),
    issueIds: z.array(z.string())
  }).optional(),
  metadata: z.record(z.unknown()).optional()
});

export type AgentRuntimeEvent = z.infer<typeof agentRuntimeEventSchema>;
export type AgentRuntimeResult = z.infer<typeof agentRuntimeResultSchema>;

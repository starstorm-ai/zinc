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
  })
]);

export const agentRuntimeResultSchema = z.object({
  processStatus: z.enum(["completed", "failed", "canceled", "timed_out"]),
  protocolSessionId: z.string().optional(),
  threadId: z.string().optional(),
  turnId: z.string().optional(),
  outputText: z.string(),
  errorText: z.string().optional(),
  metadata: z.record(z.unknown()).optional()
});

export type AgentRuntimeEvent = z.infer<typeof agentRuntimeEventSchema>;
export type AgentRuntimeResult = z.infer<typeof agentRuntimeResultSchema>;

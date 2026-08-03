import { z } from "zod";

export const rpcIdSchema = z.union([z.string(), z.number()]);

export const rpcRequestSchema = z.object({
  id: rpcIdSchema,
  method: z.string().min(1),
  params: z.unknown()
}).passthrough();

export const rpcNotificationSchema = z.object({
  method: z.string().min(1),
  params: z.unknown()
}).passthrough();

export const rpcErrorSchema = z.object({
  code: z.number(),
  message: z.string(),
  data: z.unknown().optional()
}).passthrough();

export const rpcResponseSchema = z.object({
  id: rpcIdSchema,
  result: z.unknown().optional(),
  error: rpcErrorSchema.optional()
}).passthrough().refine((value) => value.error !== undefined || Object.prototype.hasOwnProperty.call(value, "result"), {
  message: "JSON-RPC response requires result or error"
});

export const initializeResponseSchema = z.object({
  userAgent: z.string().optional()
}).passthrough();

export const threadStartResponseSchema = z.object({
  thread: z.object({
    id: z.string(),
    sessionId: z.string().optional()
  }).passthrough(),
  model: z.string().optional(),
  modelProvider: z.string().optional(),
  cwd: z.string().optional(),
  instructionSources: z.array(z.string()).optional()
}).passthrough();

export const turnStatusSchema = z.enum(["inProgress", "completed", "interrupted", "failed"]);

export const turnSchema = z.object({
  id: z.string(),
  status: turnStatusSchema,
  items: z.array(z.unknown()).optional(),
  error: z.object({
    message: z.string(),
    codexErrorInfo: z.unknown().optional(),
    additionalDetails: z.string().nullable().optional()
  }).nullable().optional()
}).passthrough();

export const turnStartResponseSchema = z.object({ turn: turnSchema }).passthrough();

const itemBaseSchema = z.object({ id: z.string(), type: z.string() }).passthrough();

export const userMessageItemSchema = itemBaseSchema.extend({
  type: z.literal("userMessage"),
  content: z.array(z.unknown())
}).passthrough();

export const agentMessageItemSchema = itemBaseSchema.extend({
  type: z.literal("agentMessage"),
  text: z.string(),
  phase: z.enum(["commentary", "final_answer"]).nullable().optional()
}).passthrough();

export const commandExecutionItemSchema = itemBaseSchema.extend({
  type: z.literal("commandExecution"),
  command: z.string(),
  cwd: z.string(),
  status: z.enum(["inProgress", "completed", "failed", "declined"]),
  commandActions: z.array(z.unknown()).optional(),
  aggregatedOutput: z.string().nullable().optional(),
  exitCode: z.number().nullable().optional(),
  durationMs: z.number().nullable().optional()
}).passthrough();

export const fileChangeItemSchema = itemBaseSchema.extend({
  type: z.literal("fileChange"),
  changes: z.array(z.unknown()),
  status: z.enum(["inProgress", "completed", "failed", "declined"])
}).passthrough();

export const mcpToolCallItemSchema = itemBaseSchema.extend({
  type: z.literal("mcpToolCall"),
  server: z.string(),
  tool: z.string(),
  status: z.enum(["inProgress", "completed", "failed"]),
  arguments: z.unknown(),
  result: z.unknown().nullable().optional(),
  error: z.unknown().nullable().optional(),
  durationMs: z.number().nullable().optional()
}).passthrough();

export const toolItemSchema = itemBaseSchema.extend({
  type: z.enum(["dynamicToolCall", "collabAgentToolCall", "webSearch", "imageView", "imageGeneration"]),
  status: z.enum(["inProgress", "completed", "failed", "declined"]).optional()
}).passthrough();

export const itemLifecycleParamsSchema = z.object({
  threadId: z.string(),
  turnId: z.string(),
  item: itemBaseSchema
}).passthrough();

export const agentMessageDeltaParamsSchema = z.object({
  threadId: z.string(),
  turnId: z.string(),
  itemId: z.string(),
  delta: z.string()
}).passthrough();

export const turnCompletedParamsSchema = z.object({
  threadId: z.string(),
  turn: turnSchema
}).passthrough();

export const codexServerRequestMethodSchema = z.enum([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/tool/requestUserInput",
  "mcpServer/elicitation/request",
  "item/permissions/requestApproval",
  "item/tool/call",
  "account/chatgptAuthTokens/refresh",
  "attestation/generate"
]);

export const commandApprovalResponseSchema = z.object({
  decision: z.union([
    z.enum(["accept", "acceptForSession", "decline", "cancel"]),
    z.object({ acceptWithExecpolicyAmendment: z.object({ execpolicy_amendment: z.array(z.string()) }) }),
    z.object({ applyNetworkPolicyAmendment: z.object({ network_policy_amendment: z.unknown() }) })
  ])
});

export const fileApprovalResponseSchema = z.object({
  decision: z.enum(["accept", "acceptForSession", "decline", "cancel"])
});

export const mcpElicitationResponseSchema = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.unknown().nullable(),
  _meta: z.unknown().nullable().optional()
});

export const userInputResponseSchema = z.object({ answers: z.record(z.unknown()) });

export const permissionsResponseSchema = z.object({
  permissions: z.object({ network: z.unknown().optional(), fileSystem: z.unknown().optional() }),
  scope: z.enum(["turn", "session"]),
  strictAutoReview: z.boolean().optional()
});

export type RpcId = z.infer<typeof rpcIdSchema>;
export type RpcRequest = z.infer<typeof rpcRequestSchema>;
export type RpcNotification = z.infer<typeof rpcNotificationSchema>;
export type RpcResponse = z.infer<typeof rpcResponseSchema>;
export type CodexTurn = z.infer<typeof turnSchema>;
export type CodexThreadItem = z.infer<typeof itemBaseSchema>;

export function parseServerRequestResponse(method: string, response: unknown) {
  switch (method) {
    case "item/commandExecution/requestApproval":
      return commandApprovalResponseSchema.parse(response);
    case "item/fileChange/requestApproval":
      return fileApprovalResponseSchema.parse(response);
    case "mcpServer/elicitation/request":
      return mcpElicitationResponseSchema.parse(response);
    case "item/tool/requestUserInput":
      return userInputResponseSchema.parse(response);
    case "item/permissions/requestApproval":
      return permissionsResponseSchema.parse(response);
    default:
      return response;
  }
}

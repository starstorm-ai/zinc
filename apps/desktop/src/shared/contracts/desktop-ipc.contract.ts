import { z } from "zod";

export const DesktopIpcChannels = {
  workflows: {
    list: "workflows:list",
    get: "workflows:get",
    updateDraft: "workflows:updateDraft",
    addNode: "workflows:addNode",
    updateNode: "workflows:updateNode",
    deleteNode: "workflows:deleteNode",
    addEdge: "workflows:addEdge",
    updateEdge: "workflows:updateEdge",
    deleteEdge: "workflows:deleteEdge",
    rename: "workflows:rename",
    duplicate: "workflows:duplicate",
    archive: "workflows:archive",
    delete: "workflows:delete",
    validate: "workflows:validate",
    validateDraft: "workflows:validateDraft",
  },
  projects: {
    list: "projects:list",
    add: "projects:add",
    refresh: "projects:refresh",
    createWorkflow: "projects:createWorkflow",
    importWorkflow: "projects:importWorkflow",
    remove: "projects:remove",
    selectDirectory: "projects:selectDirectory",
    selectWorkflowFile: "projects:selectWorkflowFile",
  },
  executions: {
    start: "executions:start",
    list: "executions:list",
    get: "executions:get",
    nodeActions: "executions:nodeActions",
    pause: "executions:pause",
    continueRun: "executions:continue",
    step: "executions:step",
    rerun: "executions:rerun",
    retryAttempt: "executions:retryAttempt",
    retry: "executions:retry",
    resume: "executions:resume",
    cancel: "executions:cancel",
    resolveApproval: "executions:resolveApproval",
    event: "executions:event",
    updated: "executions:updated",
  },
  agents: {
    detect: "agents:detect",
    resolveRequest: "agents:resolveRequest",
  },
  system: {
    selectDirectory: "system:selectDirectory",
  },
} as const;

const idSchema = z.string().trim().min(1).max(512);
const pathSchema = z.string().max(32_768);
const revisionSchema = z.number().int().positive();
const nodeKindSchema = z.string().regex(/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/);

export const workflowNodeDraftSchema = z.object({
  id: idSchema,
  kind: nodeKindSchema,
  kindVersion: z.number().int().positive().optional(),
  name: z.string().min(1).max(512),
  config: z.record(z.unknown()).optional(),
  io: z.unknown().optional(),
  timeout: z.object({ durationMs: z.number().int().positive() }).strict().optional(),
  retry: z.object({
    maxAttempts: z.number().int().positive(),
    backoffMs: z.number().nonnegative().optional(),
    backoffMultiplier: z.number().positive().optional(),
    retryOnExitCodes: z.array(z.number()).max(100).optional(),
    retryOnErrorCodes: z.array(z.string().max(256)).max(100).optional(),
  }).strict().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
}).strict();

export const workflowEdgeDraftSchema = z.object({
  id: idSchema.optional(),
  from: idSchema,
  to: idSchema,
  outlet: z.string().min(1).max(256).default("default"),
}).strict();

export const workflowIpcSchemas = {
  list: z.tuple([z.object({ includeArchived: z.boolean().optional() }).strict().optional()]),
  get: z.tuple([idSchema]),
  updateDraft: z.tuple([idSchema, revisionSchema, z.unknown()]),
  addNode: z.tuple([idSchema, revisionSchema, workflowNodeDraftSchema]),
  updateNode: z.tuple([idSchema, revisionSchema, idSchema, workflowNodeDraftSchema.partial()]),
  deleteNode: z.tuple([idSchema, revisionSchema, idSchema]),
  addEdge: z.tuple([idSchema, revisionSchema, workflowEdgeDraftSchema]),
  updateEdge: z.tuple([idSchema, revisionSchema, idSchema, workflowEdgeDraftSchema.partial()]),
  deleteEdge: z.tuple([idSchema, revisionSchema, idSchema]),
  rename: z.tuple([idSchema, revisionSchema, z.object({
    name: z.string().max(512).optional(),
    description: z.string().max(20_000).optional(),
  }).strict()]),
  duplicate: z.tuple([idSchema]),
  archive: z.tuple([idSchema, revisionSchema]),
  delete: z.tuple([idSchema]),
  validate: z.tuple([z.unknown()]),
  validateDraft: z.tuple([idSchema]),
} as const;

export const projectIpcSchemas = {
  list: z.tuple([]),
  add: z.tuple([pathSchema.min(1)]),
  refresh: z.tuple([idSchema]),
  createWorkflow: z.tuple([idSchema, z.object({
    name: z.string().max(512).optional(),
    description: z.string().max(20_000).optional(),
  }).strict().optional()]),
  importWorkflow: z.tuple([idSchema, pathSchema.min(1)]),
  remove: z.tuple([idSchema]),
  selectDirectory: z.tuple([]),
  selectWorkflowFile: z.tuple([pathSchema]),
} as const;

export const executionIpcSchemas = {
  start: z.tuple([z.object({
    workflowId: idSchema,
    startNodeId: idSchema,
    payload: z.unknown(),
    submittedInput: z.unknown().optional(),
    inputSource: z.enum(["manual", "node"]).optional(),
    agentThreadId: idSchema.optional(),
  }).strict()]),
  list: z.tuple([]),
  get: z.tuple([idSchema]),
  nodeActions: z.tuple([z.object({ workflowId: idSchema, nodeId: idSchema, runId: idSchema.optional() }).strict()]),
  pause: z.tuple([z.object({ runId: idSchema }).strict()]),
  continueRun: z.tuple([z.object({ runId: idSchema }).strict()]),
  step: z.tuple([z.object({ runId: idSchema }).strict()]),
  rerun: z.tuple([z.object({
    runId: idSchema,
    clearedAgentThreadIds: z.record(idSchema).optional(),
  }).strict()]),
  retryAttempt: z.tuple([z.object({ runId: idSchema, attemptId: idSchema }).strict()]),
  retry: z.tuple([z.object({ runId: idSchema, nodeId: idSchema }).strict()]),
  resume: z.tuple([z.object({ runId: idSchema, nodeId: idSchema }).strict()]),
  cancel: z.tuple([z.object({ runId: idSchema, reason: z.string().max(2_000).optional() }).strict()]),
  resolveApproval: z.tuple([z.object({
    runId: idSchema,
    nodeId: idSchema,
    decision: z.enum(["approved", "rejected"]),
  }).strict()]),
} as const;

export const agentIpcSchemas = {
  detect: z.tuple([]),
  resolveRequest: z.tuple([z.object({ requestId: idSchema, response: z.unknown() }).strict()]),
} as const;

export const systemIpcSchemas = {
  selectDirectory: z.tuple([pathSchema]),
} as const;

export const executionEventSchema = z.object({
  id: idSchema,
  runId: idSchema,
  nodeId: idSchema.optional(),
  type: z.string().min(1).max(256),
  payload: z.unknown(),
  sequence: z.number().int().nonnegative(),
  createdAt: z.string().min(1).max(128),
}).strict();

export const executionUpdatedSchema = idSchema;

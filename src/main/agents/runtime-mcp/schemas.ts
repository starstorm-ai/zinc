import { z } from "zod";

const idempotencyKeySchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/);

export const submitResultInputSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  status: z.enum(["pass", "failure", "partial", "blocked"]),
  summary: z.string().trim().min(1).max(4000),
  result: z.unknown().optional(),
  error: z.object({ code: z.string().min(1), message: z.string().min(1), retryable: z.boolean() }).optional(),
  blocking: z.object({ reason: z.string().min(1), requiredAction: z.string().optional() }).optional()
});

export const registerArtifactInputSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  kind: z.enum(["patch", "markdown", "json", "text", "binary", "other"]),
  path: z.string().trim().min(1).max(4096),
  label: z.string().trim().min(1).max(256).optional(),
  mediaType: z.string().trim().min(1).max(256).optional()
});

export const reportMetricInputSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  name: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/),
  value: z.union([z.string().max(4000), z.number().finite(), z.boolean()]),
  unit: z.string().trim().min(1).max(64).optional()
});

export const reportIssueInputSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  severity: z.enum(["info", "warning", "error"]),
  code: z.string().trim().min(1).max(128).optional(),
  message: z.string().trim().min(1).max(4000),
  details: z.unknown().optional()
});

export type SubmitResultInput = z.infer<typeof submitResultInputSchema>;
export type RegisterArtifactInput = z.infer<typeof registerArtifactInputSchema>;
export type ReportMetricInput = z.infer<typeof reportMetricInputSchema>;
export type ReportIssueInput = z.infer<typeof reportIssueInputSchema>;

import { createHash } from "node:crypto";
import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
import type { JsonSchema, JsonValue } from "../../../shared/types";

const ajv = new Ajv2020({ allErrors: true, strict: false, useDefaults: true, allowUnionTypes: true });
const validators = new Map<string, ValidateFunction>();

export class DataValidationError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly errors: ErrorObject[] = []
  ) {
    super(message);
  }
}

export function schemaHash(schema: JsonSchema) {
  return createHash("sha256").update(canonicalJson(schema)).digest("hex");
}

export function validateJsonValue(schema: JsonSchema, value: JsonValue, code: string): JsonValue {
  const copy = structuredClone(value);
  const hash = schemaHash(schema);
  let validate = validators.get(hash);
  if (!validate) {
    validate = ajv.compile(schema);
    validators.set(hash, validate);
  }
  if (!validate(copy)) {
    const details = validate.errors ?? [];
    const message = details.map((item) => `${item.instancePath || "/"} ${item.message}`).join("; ");
    throw new DataValidationError(code, message || "JSON Schema validation failed", details);
  }
  return copy;
}

export function assertValidSchema(schema: JsonSchema) {
  ajv.compile(schema);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

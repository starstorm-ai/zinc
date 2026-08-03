import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
import { canonicalJson, type JsonSchema, type JsonValue } from "@any-harness/core";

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
  const input = canonicalJson(schema);
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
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

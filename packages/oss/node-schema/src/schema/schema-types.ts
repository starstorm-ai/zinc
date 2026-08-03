import type { JsonSchema } from "@any-harness/core";

export type SchemaValueType = "string" | "number" | "integer" | "boolean" | "object" | "array" | "null" | "unknown";

const knownTypes = new Set<SchemaValueType>(["string", "number", "integer", "boolean", "object", "array", "null"]);

export function schemaValueTypes(schema: JsonSchema | unknown): SchemaValueType[] {
  if (!isRecord(schema)) return ["unknown"];
  const explicit = Array.isArray(schema.type) ? schema.type : schema.type === undefined ? [] : [schema.type];
  const types = explicit.filter((value): value is SchemaValueType => typeof value === "string" && knownTypes.has(value as SchemaValueType));
  if (types.length) return [...new Set(types)];
  if (Array.isArray(schema.enum) && schema.enum.length) {
    const inferred = schema.enum.map(jsonValueType);
    return inferred.includes("unknown") ? ["unknown"] : [...new Set(inferred)];
  }
  if (isRecord(schema.properties)) return ["object"];
  if (schema.items !== undefined) return ["array"];
  return ["unknown"];
}

export function schemaTypesCompatible(target: SchemaValueType[], source: SchemaValueType[]) {
  if (target.includes("unknown")) return true;
  if (source.includes("unknown")) return false;
  return source.some((sourceType) => target.some((targetType) => targetType === sourceType || targetType === "number" && sourceType === "integer"));
}

export function formatSchemaValueTypes(types: SchemaValueType[]) {
  const labels: Record<SchemaValueType, string> = {
    string: "Text",
    number: "Number",
    integer: "Whole number",
    boolean: "Yes / No",
    object: "Object",
    array: "List",
    null: "Null",
    unknown: "Unknown"
  };
  return types.map((type) => labels[type]).join(" | ");
}

function jsonValueType(value: unknown): SchemaValueType {
  if (value === null) return "null";
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  if (Array.isArray(value)) return "array";
  if (isRecord(value)) return "object";
  return "unknown";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

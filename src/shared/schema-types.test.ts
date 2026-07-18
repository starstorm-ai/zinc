import { describe, expect, it } from "vitest";
import { formatSchemaValueTypes, schemaTypesCompatible, schemaValueTypes } from "./schema-types";

describe("schema type helpers", () => {
  it("infers display types from schemas and enum values", () => {
    expect(schemaValueTypes({ type: "string" })).toEqual(["string"]);
    expect(schemaValueTypes({ type: ["integer", "null"] })).toEqual(["integer", "null"]);
    expect(schemaValueTypes({ enum: ["pass", "failure"] })).toEqual(["string"]);
    expect(schemaValueTypes({ properties: { message: { type: "string" } } })).toEqual(["object"]);
    expect(formatSchemaValueTypes(["string", "null"])).toBe("Text | Null");
  });

  it("allows only compatible source types", () => {
    expect(schemaTypesCompatible(["string"], ["string"])).toBe(true);
    expect(schemaTypesCompatible(["string"], ["object"])).toBe(false);
    expect(schemaTypesCompatible(["number"], ["integer"])).toBe(true);
    expect(schemaTypesCompatible(["integer"], ["number"])).toBe(false);
    expect(schemaTypesCompatible(["unknown"], ["object"])).toBe(true);
  });
});

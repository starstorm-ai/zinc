import { describe, expect, it } from "vitest";
import { committedIntegerValue } from "./inspector-values";

const timeoutBounds = { min: 1, max: 86_400 };

describe("inspector committedIntegerValue", () => {
  it("uses the numeric value emitted by SpinButton controls", () => {
    expect(committedIntegerValue(3_605, undefined, timeoutBounds)).toBe(3_605);
  });

  it("parses direct keyboard input from displayValue", () => {
    expect(committedIntegerValue(undefined, "3600", timeoutBounds)).toBe(3_600);
  });

  it.each(["", "1.5", "seconds", "86401"])("rejects invalid timeout input %j", (value) => {
    expect(committedIntegerValue(undefined, value, timeoutBounds)).toBeUndefined();
  });
});

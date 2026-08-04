import { describe, expect, it } from "vitest";
import { messageToSubmit } from "./chat-card";

describe("chat card submission", () => {
  it("normalizes a message before handing it to the host", () => {
    expect(messageToSubmit("  hello\n", false)).toBe("hello");
  });

  it("does not submit empty input or input while active", () => {
    expect(messageToSubmit("   ", false)).toBeUndefined();
    expect(messageToSubmit("hello", true)).toBeUndefined();
  });
});

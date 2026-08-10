import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { safeHandle } from "./safe-handle";

const event = {} as Electron.IpcMainInvokeEvent;

describe("safeHandle", () => {
  it("rejects an untrusted sender before invoking the handler", async () => {
    const handler = vi.fn();
    const invoke = safeHandle(z.tuple([z.string()]), () => false, handler);
    await expect(invoke(event, "value")).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("maps invalid input to a redacted error", async () => {
    const invoke = safeHandle(z.tuple([z.string().min(1)]), () => true, vi.fn());
    await expect(invoke(event, "")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Invalid IPC payload",
    });
  });

  it("passes parsed arguments to a trusted handler", async () => {
    const handler = vi.fn(([value]: [number]) => value * 2);
    const invoke = safeHandle(z.tuple([z.number().int()]), () => true, handler);
    await expect(invoke(event, 21)).resolves.toBe(42);
    expect(handler).toHaveBeenCalledWith([21], event);
  });
});


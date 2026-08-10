import { describe, expect, it, vi } from "vitest";
import { DesktopIpcChannels } from "../../shared/contracts/desktop-ipc.contract";
import { createExecutionsBridge } from "./executions.bridge";

describe("executions preload bridge", () => {
  it("uses fixed channels and removes the exact subscription listener", () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const ipc = {
      invoke: vi.fn(),
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        listeners.set(channel, listener);
        return ipc as never;
      }),
      off: vi.fn(() => ipc as never),
    };
    const bridge = createExecutionsBridge(ipc as never);
    const callback = vi.fn();
    const unsubscribe = bridge.onExecutionEvent(callback);
    const listener = listeners.get(DesktopIpcChannels.executions.event);

    listener?.({}, { invalid: true });
    expect(callback).not.toHaveBeenCalled();

    const payload = {
      id: "event-1",
      runId: "run-1",
      type: "node.started",
      payload: {},
      sequence: 1,
      createdAt: "2026-08-10T00:00:00.000Z",
    };
    listener?.({}, payload);
    expect(callback).toHaveBeenCalledWith(payload);

    unsubscribe();
    expect(ipc.off).toHaveBeenCalledWith(DesktopIpcChannels.executions.event, listener);
  });
});

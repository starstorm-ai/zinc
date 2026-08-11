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
    void bridge.pauseRun({ runId: "run-1" });
    void bridge.continueRun({ runId: "run-1" });
    void bridge.stepRun({ runId: "run-1" });
    void bridge.rerun({ runId: "run-1", clearedAgentThreadIds: { agent: "thread-1" } });
    void bridge.retryAttempt({ runId: "run-1", attemptId: "attempt-1" });
    expect(ipc.invoke).toHaveBeenCalledWith(DesktopIpcChannels.executions.pause, { runId: "run-1" });
    expect(ipc.invoke).toHaveBeenCalledWith(DesktopIpcChannels.executions.continueRun, { runId: "run-1" });
    expect(ipc.invoke).toHaveBeenCalledWith(DesktopIpcChannels.executions.step, { runId: "run-1" });
    expect(ipc.invoke).toHaveBeenCalledWith(DesktopIpcChannels.executions.rerun, {
      runId: "run-1",
      clearedAgentThreadIds: { agent: "thread-1" },
    });
    expect(ipc.invoke).toHaveBeenCalledWith(DesktopIpcChannels.executions.retryAttempt, { runId: "run-1", attemptId: "attempt-1" });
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

import type { IpcRenderer } from "electron";
import type { JsonValue } from "@any-harness/core";
import type { ExecutionEvent } from "@any-harness/execution-engine";
import {
  DesktopIpcChannels,
  executionEventSchema,
  executionUpdatedSchema,
} from "../../shared/contracts/desktop-ipc.contract";

export function createExecutionsBridge(ipc: Pick<IpcRenderer, "invoke" | "on" | "off">) {
  const channels = DesktopIpcChannels.executions;
  return {
    startRun: (input: {
      workflowId: string;
      startNodeId: string;
      payload: JsonValue;
      agentThreadId?: string;
    }) => ipc.invoke(channels.start, input),
    listRuns: () => ipc.invoke(channels.list),
    getRunSnapshot: (runId: string) => ipc.invoke(channels.get, runId),
    retryNode: (input: { runId: string; nodeId: string }) => ipc.invoke(channels.retry, input),
    resumeFromNode: (input: { runId: string; nodeId: string }) => ipc.invoke(channels.resume, input),
    cancelRun: (input: { runId: string; reason?: string }) => ipc.invoke(channels.cancel, input),
    resolveApproval: (input: { runId: string; nodeId: string; decision: "approved" | "rejected" }) => ipc.invoke(channels.resolveApproval, input),
    onExecutionEvent: (callback: (event: ExecutionEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        const parsed = executionEventSchema.safeParse(payload);
        if (parsed.success) callback(parsed.data as ExecutionEvent);
      };
      ipc.on(channels.event, listener);
      return () => ipc.off(channels.event, listener);
    },
    onRunUpdated: (callback: (runId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        const parsed = executionUpdatedSchema.safeParse(payload);
        if (parsed.success) callback(parsed.data);
      };
      ipc.on(channels.updated, listener);
      return () => ipc.off(channels.updated, listener);
    },
  };
}

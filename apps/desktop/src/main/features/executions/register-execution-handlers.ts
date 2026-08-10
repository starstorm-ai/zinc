import type { IpcMain } from "electron";
import type { JsonValue } from "@any-harness/core";
import type { NodeHarness } from "@any-harness/platform-node";
import { DesktopIpcChannels, executionIpcSchemas } from "../../../shared/contracts/desktop-ipc.contract";
import { safeHandle, type TrustedIpcSender } from "../../ipc/safe-handle";

export function registerExecutionHandlers(
  ipc: IpcMain,
  harness: NodeHarness,
  isTrustedSender: TrustedIpcSender,
) {
  const channels = DesktopIpcChannels.executions;
  ipc.handle(channels.start, safeHandle(executionIpcSchemas.start, isTrustedSender, ([input]) =>
    harness.executions.start({ ...input, payload: input.payload as JsonValue })));
  ipc.handle(channels.list, safeHandle(executionIpcSchemas.list, isTrustedSender, () => harness.executions.list()));
  ipc.handle(channels.get, safeHandle(executionIpcSchemas.get, isTrustedSender, ([runId]) => harness.executions.get({ runId })));
  ipc.handle(channels.retry, safeHandle(executionIpcSchemas.retry, isTrustedSender, ([input]) => harness.executions.retry(input)));
  ipc.handle(channels.resume, safeHandle(executionIpcSchemas.resume, isTrustedSender, ([input]) => harness.executions.resume(input)));
  ipc.handle(channels.cancel, safeHandle(executionIpcSchemas.cancel, isTrustedSender, ([input]) => harness.executions.cancel(input)));
  ipc.handle(channels.resolveApproval, safeHandle(executionIpcSchemas.resolveApproval, isTrustedSender, ([input]) => harness.executions.resolveWait(input)));

  return () => Object.values(channels)
    .filter((channel) => channel !== channels.event && channel !== channels.updated)
    .forEach((channel) => ipc.removeHandler(channel));
}

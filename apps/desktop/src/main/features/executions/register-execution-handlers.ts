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
    harness.executions.start({ ...input, payload: input.payload as JsonValue, submittedInput: input.submittedInput as JsonValue | undefined })));
  ipc.handle(channels.list, safeHandle(executionIpcSchemas.list, isTrustedSender, () => harness.executions.list()));
  ipc.handle(channels.get, safeHandle(executionIpcSchemas.get, isTrustedSender, ([runId]) => harness.executions.get({ runId })));
  ipc.handle(channels.nodeActions, safeHandle(executionIpcSchemas.nodeActions, isTrustedSender, ([input]) => harness.executions.getNodeActions(input)));
  ipc.handle(channels.pause, safeHandle(executionIpcSchemas.pause, isTrustedSender, ([input]) => harness.executions.pause(input)));
  ipc.handle(channels.continueRun, safeHandle(executionIpcSchemas.continueRun, isTrustedSender, ([input]) => harness.executions.continueRun(input)));
  ipc.handle(channels.step, safeHandle(executionIpcSchemas.step, isTrustedSender, ([input]) => harness.executions.step(input)));
  ipc.handle(channels.rerun, safeHandle(executionIpcSchemas.rerun, isTrustedSender, ([input]) => harness.executions.rerun(input)));
  ipc.handle(channels.retryAttempt, safeHandle(executionIpcSchemas.retryAttempt, isTrustedSender, ([input]) => harness.executions.retryAttempt(input)));
  ipc.handle(channels.retry, safeHandle(executionIpcSchemas.retry, isTrustedSender, ([input]) => harness.executions.retry(input)));
  ipc.handle(channels.resume, safeHandle(executionIpcSchemas.resume, isTrustedSender, ([input]) => harness.executions.resume(input)));
  ipc.handle(channels.cancel, safeHandle(executionIpcSchemas.cancel, isTrustedSender, ([input]) => harness.executions.cancel(input)));
  ipc.handle(channels.resolveApproval, safeHandle(executionIpcSchemas.resolveApproval, isTrustedSender, ([input]) => harness.executions.resolveWait(input)));

  return () => Object.values(channels)
    .filter((channel) => channel !== channels.event && channel !== channels.updated)
    .forEach((channel) => ipc.removeHandler(channel));
}

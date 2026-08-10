import type { IpcMain } from "electron";
import type { NodeHarness } from "@any-harness/platform-node";
import { agentIpcSchemas, DesktopIpcChannels } from "../../../shared/contracts/desktop-ipc.contract";
import { safeHandle, type TrustedIpcSender } from "../../ipc/safe-handle";

export function registerAgentHandlers(ipc: IpcMain, harness: NodeHarness, isTrustedSender: TrustedIpcSender) {
  const channels = DesktopIpcChannels.agents;
  ipc.handle(channels.detect, safeHandle(agentIpcSchemas.detect, isTrustedSender, () => harness.platform.agents.detectAgents()));
  ipc.handle(channels.resolveRequest, safeHandle(agentIpcSchemas.resolveRequest, isTrustedSender, ([input]) =>
    harness.platform.agents.resolveRequest(input.requestId, input.response)));
  return () => Object.values(channels).forEach((channel) => ipc.removeHandler(channel));
}

import type { IpcRenderer } from "electron";
import { DesktopIpcChannels } from "../../shared/contracts/desktop-ipc.contract";

export function createAgentsBridge(ipc: Pick<IpcRenderer, "invoke">) {
  const channels = DesktopIpcChannels.agents;
  return {
    detectAgents: () => ipc.invoke(channels.detect),
    resolveAgentRequest: (input: { requestId: string; response: unknown }) => ipc.invoke(channels.resolveRequest, input),
  };
}

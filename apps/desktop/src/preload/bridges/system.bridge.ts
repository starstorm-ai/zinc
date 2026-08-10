import type { IpcRenderer } from "electron";
import { DesktopIpcChannels } from "../../shared/contracts/desktop-ipc.contract";

export function createSystemBridge(ipc: Pick<IpcRenderer, "invoke">) {
  return {
    selectDirectory: (defaultPath = "") => ipc.invoke(DesktopIpcChannels.system.selectDirectory, defaultPath),
  };
}

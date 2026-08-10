import type { IpcMain } from "electron";
import { DesktopIpcChannels, systemIpcSchemas } from "../../../shared/contracts/desktop-ipc.contract";
import type { FileDialogService } from "../../dialogs/file-dialog-service";
import { safeHandle, type TrustedIpcSender } from "../../ipc/safe-handle";

export function registerSystemHandlers(ipc: IpcMain, dialogs: FileDialogService, isTrustedSender: TrustedIpcSender) {
  const channels = DesktopIpcChannels.system;
  ipc.handle(channels.selectDirectory, safeHandle(systemIpcSchemas.selectDirectory, isTrustedSender, ([defaultPath], event) =>
    dialogs.selectDirectory(event.sender, { title: "Select working directory", defaultPath: defaultPath || undefined })));
  return () => Object.values(channels).forEach((channel) => ipc.removeHandler(channel));
}

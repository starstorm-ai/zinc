import { BrowserWindow, session, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function configureSessionSecurity(): void {
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
}

export function createRendererTrust({
  rendererEntryPath,
  devServerUrl,
  getMainWindow,
}: {
  rendererEntryPath: string;
  devServerUrl?: string;
  getMainWindow: () => BrowserWindow | undefined;
}) {
  const isTrustedUrl = (rawUrl: string) => isTrustedRendererUrl(rawUrl, rendererEntryPath, devServerUrl);
  const isTrustedSender = (event: IpcMainInvokeEvent) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed() || BrowserWindow.fromWebContents(event.sender) !== window) return false;
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false;
    return isTrustedUrl(event.senderFrame.url);
  };
  return { isTrustedUrl, isTrustedSender };
}

export function isTrustedRendererUrl(rawUrl: string, rendererEntryPath: string, devServerUrl?: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (devServerUrl) return url.origin === new URL(devServerUrl).origin;
    return url.protocol === "file:" && path.normalize(fileURLToPath(url)) === path.normalize(rendererEntryPath);
  } catch {
    return false;
  }
}


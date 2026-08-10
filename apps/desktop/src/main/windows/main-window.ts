import { BrowserWindow } from "electron";

export async function createMainWindow({
  preloadPath,
  rendererEntryPath,
  devServerUrl,
  isTrustedRendererUrl,
  smokeTest,
  onCreated,
}: {
  preloadPath: string;
  rendererEntryPath: string;
  devServerUrl?: string;
  isTrustedRendererUrl: (url: string) => boolean;
  smokeTest: boolean;
  onCreated: (window: BrowserWindow) => void;
}) {
  const window = new BrowserWindow({
    show: false,
    width: 1440,
    height: 940,
    minWidth: 1120,
    minHeight: 760,
    title: "Any Harness",
    backgroundColor: "#10141b",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedRendererUrl(url)) event.preventDefault();
  });
  if (!smokeTest) window.once("ready-to-show", () => window.show());
  onCreated(window);

  if (devServerUrl) await window.loadURL(devServerUrl);
  else await window.loadFile(rendererEntryPath);
  return window;
}

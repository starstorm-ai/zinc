import { app, BrowserWindow, dialog, ipcMain } from "electron";
import path from "node:path";
import { createDesktopServices, type DesktopServices } from "./app/desktop-services";
import { FileDialogService } from "./dialogs/file-dialog-service";
import { registerDesktopIpc } from "./ipc/register-desktop-ipc";
import { configureSessionSecurity, createRendererTrust } from "./security/renderer-security";
import { createMainWindow } from "./windows/main-window";
import { DesktopIpcChannels } from "../shared/contracts/desktop-ipc.contract";

let mainWindow: BrowserWindow | undefined;
let servicesPromise: Promise<DesktopServices> | undefined;
let disposeIpc: (() => void) | undefined;
let unsubscribeHarnessEvents: (() => void) | undefined;
let shutdownStarted = false;
let shutdownComplete = false;

const smokeTest = process.env.ANY_HARNESS_SMOKE_TEST === "1";
const devServerUrl = process.env.VITE_DEV_SERVER_URL;
const rendererEntryPath = path.join(__dirname, "../renderer/index.html");
const preloadPath = path.join(__dirname, "../preload/preload.js");
const rendererTrust = createRendererTrust({
  rendererEntryPath,
  devServerUrl,
  getMainWindow: () => mainWindow,
});
const fileDialogs = new FileDialogService(() => mainWindow);

async function initializeServices(): Promise<DesktopServices> {
  servicesPromise ??= createDesktopServices({
    documentsPath: app.getPath("documents"),
    userDataPath: app.getPath("userData"),
    dependenciesRoot: process.cwd(),
    sqlJsWasmPath: app.isPackaged
      ? path.join(process.resourcesPath, "sql-wasm.wasm")
      : path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
  }).then((services) => {
    disposeIpc = registerDesktopIpc({
      ipc: ipcMain,
      harness: services.harness,
      projects: services.projects,
      dialogs: fileDialogs,
      documentsPath: app.getPath("documents"),
      isTrustedSender: rendererTrust.isTrustedSender,
    });
    unsubscribeHarnessEvents = services.harness.subscribe((event) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (event.type === "execution.event") {
        mainWindow.webContents.send(DesktopIpcChannels.executions.event, event.event);
      }
      if (event.type === "execution.updated") {
        mainWindow.webContents.send(DesktopIpcChannels.executions.updated, event.runId);
      }
    });
    return services;
  });
  return servicesPromise;
}

async function openMainWindow(): Promise<void> {
  await initializeServices();
  if (mainWindow && !mainWindow.isDestroyed()) {
    focusMainWindow();
    return;
  }

  await createMainWindow({
    preloadPath,
    rendererEntryPath,
    devServerUrl,
    isTrustedRendererUrl: rendererTrust.isTrustedUrl,
    smokeTest,
    onCreated(createdWindow) {
      mainWindow = createdWindow;
      createdWindow.once("closed", () => {
        if (mainWindow === createdWindow) mainWindow = undefined;
      });
    },
  });

  if (smokeTest) {
    const preloadReady = await mainWindow?.webContents.executeJavaScript(
      "Boolean(window.anyHarness && typeof window.anyHarness.listWorkflows === 'function' && typeof window.anyHarness.onExecutionEvent === 'function')",
      true,
    );
    if (!preloadReady) throw new Error("Preload API was not exposed to the renderer");
    console.log(`ANY_HARNESS_SMOKE_TEST_OK ${process.platform} ${process.arch}`);
    app.quit();
  }
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function reportStartupError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Any Harness startup failed", error);
  dialog.showErrorBox("Any Harness could not start", message);
}

app.enableSandbox();
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", focusMainWindow);
  app.whenReady()
    .then(async () => {
      if (process.platform === "win32") app.setAppUserModelId("com.anyharness.desktop");
      configureSessionSecurity();
      await openMainWindow();
    })
    .catch((error: unknown) => {
      reportStartupError(error);
      app.quit();
    });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) void openMainWindow().catch(reportStartupError);
});
app.on("before-quit", (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  void (async () => {
    unsubscribeHarnessEvents?.();
    disposeIpc?.();
    const services = await servicesPromise;
    await services?.close();
  })().finally(() => {
    shutdownComplete = true;
    app.quit();
  });
});

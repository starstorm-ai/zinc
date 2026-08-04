import { app, BrowserWindow, dialog, ipcMain, session } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { JsonValue } from "@any-harness/core";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import { createNodeHarness, defaultWorkspaceRoot, type NodeHarness } from "@any-harness/platform-node";
import { ProjectWorkspaceService } from "./projects/project-workspace-service";

let mainWindow: BrowserWindow | undefined;
let directoryDialogRequest: Promise<string | undefined> | undefined;
let workflowFileDialogRequest: Promise<string | undefined> | undefined;
let initialization: Promise<void> | undefined;
let harness: NodeHarness | undefined;
let projects: ProjectWorkspaceService | undefined;
let unsubscribeHarnessEvents: (() => void) | undefined;
let shutdownStarted = false;
let shutdownComplete = false;

const smokeTest = process.env.ANY_HARNESS_SMOKE_TEST === "1";
const rendererEntryPath = path.join(__dirname, "../renderer/index.html");
const nodeKindSchema = z.string().regex(/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/);

const workflowNodeDraftSchema = z.object({
  id: z.string().min(1),
  kind: nodeKindSchema,
  kindVersion: z.number().int().positive().optional(),
  name: z.string().min(1),
  config: z.record(z.unknown()).optional(),
  io: z.unknown().optional(),
  timeout: z.object({ durationMs: z.number().int().positive() }).optional(),
  retry: z.object({
    maxAttempts: z.number().int().positive(),
    backoffMs: z.number().nonnegative().optional(),
    backoffMultiplier: z.number().positive().optional(),
    retryOnExitCodes: z.array(z.number()).optional(),
    retryOnErrorCodes: z.array(z.string()).optional(),
  }).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
});
const workflowEdgeDraftSchema = z.object({ id: z.string().optional(), from: z.string(), to: z.string(), outlet: z.string().default("default") });

async function initializeServices(): Promise<void> {
  initialization ??= (async () => {
    const workspaceRoot = defaultWorkspaceRoot(app.getPath("documents"));
    harness = await createNodeHarness({
      dataDir: app.getPath("userData"),
      workspaceRoot,
      dependenciesRoot: process.cwd(),
      sqlJsWasmPath: app.isPackaged
        ? path.join(process.resourcesPath, "sql-wasm.wasm")
        : path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
    });
    projects = new ProjectWorkspaceService(harness.workflows, () => path.join(app.getPath("userData"), "projects-v1.json"));
    await projects.initialize(workspaceRoot);
    unsubscribeHarnessEvents = harness.subscribe((event) => {
      if (event.type === "execution.event") mainWindow?.webContents.send("executions:event", event.event);
      if (event.type === "execution.updated") mainWindow?.webContents.send("executions:updated", event.runId);
    });
  })();
  return initialization;
}

function requireHarness(): NodeHarness {
  if (!harness) throw new Error("Harness is not initialized");
  return harness;
}

function requireProjects(): ProjectWorkspaceService {
  if (!projects) throw new Error("Project workspace is not initialized");
  return projects;
}

async function createWindow(): Promise<void> {
  await initializeServices();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  mainWindow = new BrowserWindow({
    show: false,
    width: 1440,
    height: 940,
    minWidth: 1120,
    minHeight: 760,
    title: "Any Harness",
    backgroundColor: "#10141b",
    webPreferences: {
      preload: path.join(__dirname, "../preload/preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.once("closed", () => { mainWindow = undefined; });
  mainWindow.webContents.on("will-navigate", (event, url) => { if (!isTrustedRendererUrl(url)) event.preventDefault(); });
  if (!smokeTest) mainWindow.once("ready-to-show", () => mainWindow?.show());

  if (process.env.VITE_DEV_SERVER_URL) await mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  else await mainWindow.loadFile(rendererEntryPath);

  if (smokeTest) {
    console.log(`ANY_HARNESS_SMOKE_TEST_OK ${process.platform} ${process.arch}`);
    app.quit();
  }
}

app.enableSandbox();
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(async () => {
    if (process.platform === "win32") app.setAppUserModelId("com.anyharness.desktop");
    configureSessionSecurity();
    await createWindow();
  }).catch((error: unknown) => {
    dialog.showErrorBox("Any Harness could not start", error instanceof Error ? error.stack ?? error.message : String(error));
    app.quit();
  });
}

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) void createWindow(); });
app.on("before-quit", (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  void (async () => {
    unsubscribeHarnessEvents?.();
    await harness?.close();
  })().finally(() => {
    shutdownComplete = true;
    app.quit();
  });
});

ipcMain.handle("workflows:list", safeHandle(z.tuple([z.object({ includeArchived: z.boolean().optional() }).optional()]), ([query]) => requireHarness().workflows.list(query)));
ipcMain.handle("workflows:get", safeHandle(z.tuple([z.string()]), ([workflowId]) => requireHarness().workflows.get({ workflowId })));
ipcMain.handle("workflows:updateDraft", safeHandle(z.tuple([z.string(), z.number().int().positive(), z.unknown()]), async ([workflowId, expectedRevision, graph]) => {
  const updated = await requireHarness().workflows.apply({ workflowId, expectedRevision, operations: [{ type: "graph.replace", graph: graph as EditableWorkflowGraph }] });
  return updated.projectId ? requireProjects().persistWorkflow(updated.id) : updated;
}));
ipcMain.handle("workflows:addNode", safeHandle(z.tuple([z.string(), z.number().int().positive(), workflowNodeDraftSchema]), ([workflowId, expectedRevision, node]) =>
  requireHarness().workflows.apply({ workflowId, expectedRevision, operations: [{ type: "node.add", node: node as never }] })));
ipcMain.handle("workflows:updateNode", safeHandle(z.tuple([z.string(), z.number().int().positive(), z.string(), workflowNodeDraftSchema.partial()]), ([workflowId, expectedRevision, nodeId, patch]) =>
  requireHarness().workflows.apply({ workflowId, expectedRevision, operations: [{ type: "node.update", nodeId, patch: patch as never }] })));
ipcMain.handle("workflows:deleteNode", safeHandle(z.tuple([z.string(), z.number().int().positive(), z.string()]), ([workflowId, expectedRevision, nodeId]) =>
  requireHarness().workflows.apply({ workflowId, expectedRevision, operations: [{ type: "node.remove", nodeId }] })));
ipcMain.handle("workflows:addEdge", safeHandle(z.tuple([z.string(), z.number().int().positive(), workflowEdgeDraftSchema]), ([workflowId, expectedRevision, edge]) =>
  requireHarness().workflows.apply({ workflowId, expectedRevision, operations: [{ type: "edge.add", edge }] })));
ipcMain.handle("workflows:updateEdge", safeHandle(z.tuple([z.string(), z.number().int().positive(), z.string(), workflowEdgeDraftSchema.partial()]), ([workflowId, expectedRevision, edgeId, patch]) =>
  requireHarness().workflows.apply({ workflowId, expectedRevision, operations: [{ type: "edge.update", edgeId, patch }] })));
ipcMain.handle("workflows:deleteEdge", safeHandle(z.tuple([z.string(), z.number().int().positive(), z.string()]), ([workflowId, expectedRevision, edgeId]) =>
  requireHarness().workflows.apply({ workflowId, expectedRevision, operations: [{ type: "edge.remove", edgeId }] })));
ipcMain.handle("workflows:rename", safeHandle(z.tuple([z.string(), z.number().int().positive(), z.object({ name: z.string().optional(), description: z.string().optional() })]), async ([workflowId, expectedRevision, input]) => {
  const updated = await requireHarness().workflows.rename({ workflowId, expectedRevision, ...input });
  return updated.projectId ? requireProjects().persistWorkflow(updated.id) : updated;
}));
ipcMain.handle("workflows:duplicate", safeHandle(z.tuple([z.string()]), ([workflowId]) => requireHarness().workflows.duplicate({ workflowId })));
ipcMain.handle("workflows:archive", safeHandle(z.tuple([z.string(), z.number().int().positive()]), ([workflowId, expectedRevision]) => requireHarness().workflows.archive({ workflowId, expectedRevision })));
ipcMain.handle("workflows:delete", safeHandle(z.tuple([z.string()]), ([workflowId]) => requireProjects().deleteWorkflow(workflowId)));
ipcMain.handle("workflows:validate", safeHandle(z.tuple([z.unknown()]), ([graph]) => requireHarness().workflows.validateGraph({ graph: graph as EditableWorkflowGraph })));
ipcMain.handle("workflows:validateDraft", safeHandle(z.tuple([z.string()]), ([workflowId]) => requireHarness().workflows.validate({ workflowId })));

ipcMain.handle("projects:list", safeHandle(z.tuple([]), () => requireProjects().listProjects()));
ipcMain.handle("projects:add", safeHandle(z.tuple([z.string().min(1)]), ([projectPath]) => requireProjects().addProject(projectPath)));
ipcMain.handle("projects:refresh", safeHandle(z.tuple([z.string()]), ([projectId]) => requireProjects().refreshProject(projectId)));
ipcMain.handle("projects:createWorkflow", safeHandle(z.tuple([z.string(), z.object({ name: z.string().optional(), description: z.string().optional() }).optional()]), ([projectId, input]) => requireProjects().createWorkflow(projectId, input)));
ipcMain.handle("projects:importWorkflow", safeHandle(z.tuple([z.string(), z.string().min(1)]), ([projectId, workflowPath]) => requireProjects().importWorkflow(projectId, workflowPath)));
ipcMain.handle("projects:remove", safeHandle(z.tuple([z.string()]), ([projectId]) => requireProjects().removeProject(projectId)));
ipcMain.handle("projects:selectDirectory", safeHandle(z.tuple([]), (_args, event) => selectDirectory(event.sender, { title: "Add project", defaultPath: defaultWorkspaceRoot(app.getPath("documents")) })));
ipcMain.handle("projects:selectWorkflowFile", safeHandle(z.tuple([z.string()]), ([defaultPath], event) => selectWorkflowFile(event.sender, defaultPath)));

ipcMain.handle("executions:start", safeHandle(z.tuple([z.object({ workflowId: z.string(), startNodeId: z.string().min(1), payload: z.unknown(), agentThreadId: z.string().min(1).optional() })]), ([input]) =>
  requireHarness().executions.start({ ...input, payload: input.payload as JsonValue })));
ipcMain.handle("executions:list", safeHandle(z.tuple([]), () => requireHarness().executions.list()));
ipcMain.handle("executions:get", safeHandle(z.tuple([z.string()]), ([runId]) => requireHarness().executions.get({ runId })));
ipcMain.handle("executions:retry", safeHandle(z.tuple([z.object({ runId: z.string(), nodeId: z.string() })]), ([input]) => requireHarness().executions.retry(input)));
ipcMain.handle("executions:resume", safeHandle(z.tuple([z.object({ runId: z.string(), nodeId: z.string() })]), ([input]) => requireHarness().executions.resume(input)));
ipcMain.handle("executions:cancel", safeHandle(z.tuple([z.object({ runId: z.string(), reason: z.string().optional() })]), ([input]) => requireHarness().executions.cancel(input)));
ipcMain.handle("executions:resolveWait", safeHandle(z.tuple([z.object({ runId: z.string(), nodeId: z.string(), decision: z.enum(["approved", "rejected"]) })]), ([input]) => requireHarness().executions.resolveWait(input)));
ipcMain.handle("agents:detect", safeHandle(z.tuple([]), () => requireHarness().platform.agents.detectAgents()));
ipcMain.handle("agents:resolveRequest", safeHandle(z.tuple([z.object({ requestId: z.string(), response: z.unknown() })]), ([input]) => requireHarness().platform.agents.resolveRequest(input.requestId, input.response)));
ipcMain.handle("system:selectDirectory", safeHandle(z.tuple([z.string()]), ([defaultPath], event) => selectDirectory(event.sender, { title: "Select working directory", defaultPath: defaultPath || undefined })));

function selectDirectory(sender: Electron.WebContents, options: Pick<Electron.OpenDialogOptions, "title" | "defaultPath">): Promise<string | undefined> {
  if (directoryDialogRequest) return directoryDialogRequest;
  const ownerWindow = BrowserWindow.fromWebContents(sender) ?? mainWindow;
  if (ownerWindow && !ownerWindow.isDestroyed()) ownerWindow.focus();
  const dialogOptions: Electron.OpenDialogOptions = {
    ...options,
    properties: process.platform === "darwin" ? ["openDirectory", "createDirectory"] : ["openDirectory"],
  };
  const request = (ownerWindow && !ownerWindow.isDestroyed() ? dialog.showOpenDialog(ownerWindow, dialogOptions) : dialog.showOpenDialog(dialogOptions))
    .then((result) => result.canceled ? undefined : result.filePaths[0])
    .finally(() => { if (directoryDialogRequest === request) directoryDialogRequest = undefined; });
  directoryDialogRequest = request;
  return request;
}

function selectWorkflowFile(sender: Electron.WebContents, defaultPath: string): Promise<string | undefined> {
  if (workflowFileDialogRequest) return workflowFileDialogRequest;
  const ownerWindow = BrowserWindow.fromWebContents(sender) ?? mainWindow;
  if (ownerWindow && !ownerWindow.isDestroyed()) ownerWindow.focus();
  const dialogOptions: Electron.OpenDialogOptions = {
    title: "Choose workflow",
    defaultPath: defaultPath || undefined,
    properties: ["openFile"],
    filters: [
      { name: "Any Harness workflows", extensions: ["json"] },
      { name: "All files", extensions: ["*"] }
    ]
  };
  const request = (ownerWindow && !ownerWindow.isDestroyed() ? dialog.showOpenDialog(ownerWindow, dialogOptions) : dialog.showOpenDialog(dialogOptions))
    .then((result) => result.canceled ? undefined : result.filePaths[0])
    .finally(() => { if (workflowFileDialogRequest === request) workflowFileDialogRequest = undefined; });
  workflowFileDialogRequest = request;
  return request;
}

function safeHandle<TArgs extends unknown[], TResult>(
  schema: z.ZodType<TArgs>,
  handler: (args: TArgs, event: Electron.IpcMainInvokeEvent) => Promise<TResult> | TResult,
) {
  return async (event: Electron.IpcMainInvokeEvent, ...rawArgs: unknown[]) => {
    if (!isTrustedRendererUrl(event.senderFrame?.url ?? "")) throw Object.assign(new Error("Untrusted IPC sender"), { code: "UNAUTHORIZED" });
    const parsed = schema.safeParse(rawArgs);
    if (!parsed.success) throw Object.assign(new Error("Invalid IPC payload"), { code: "BAD_REQUEST", details: parsed.error.flatten() });
    return handler(parsed.data, event);
  };
}

function configureSessionSecurity(): void {
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
}

function isTrustedRendererUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl) return url.origin === new URL(devServerUrl).origin;
    return url.protocol === "file:" && path.normalize(fileURLToPath(url)) === path.normalize(rendererEntryPath);
  } catch {
    return false;
  }
}

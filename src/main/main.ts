import { app, BrowserWindow, dialog, ipcMain, session } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JsonStore } from "./store/json-store";
import { WorkflowService } from "./workflows/workflow-service";
import { AgentRuntimeService } from "./agents/agent-runtime-service";
import { RunService } from "./runs/run-service";
import { ShellRunnerService } from "./shell/shell-runner-service";
import { NodeExecutorRegistry } from "./nodes/core/node-executor-registry";
import { AgentNodeExecutor } from "./nodes/agent/agent-node-executor";
import { ShellNodeExecutor } from "./nodes/shell/shell-node-executor";
import { z } from "zod";
import type { UiWorkflowGraph } from "../shared/types";
import { defaultWorkspaceRoot } from "./util/runtime-paths";
import { ProjectWorkspaceService } from "./projects/project-workspace-service";

let mainWindow: BrowserWindow | undefined;
let directoryDialogRequest: Promise<string | undefined> | undefined;
let servicesReady: Promise<void> | undefined;
let shutdownStarted = false;
let shutdownComplete = false;
const smokeTest = process.env.ANY_HARNESS_SMOKE_TEST === "1";
const rendererEntryPath = path.join(__dirname, "../renderer/index.html");

const store = new JsonStore();
const workflowService = new WorkflowService(store);
const projectService = new ProjectWorkspaceService(
  workflowService,
  () => path.join(app.getPath("userData"), "projects.json")
);
const agentService = new AgentRuntimeService(store);
const shellService = new ShellRunnerService();
const nodeExecutors = new NodeExecutorRegistry([
  new AgentNodeExecutor(agentService),
  new ShellNodeExecutor(shellService)
]);
const runService = new RunService(store, workflowService, nodeExecutors, defaultWorkspaceRoot);

const workflowNodeTypeSchema = z.enum(["agent", "shell", "if", "parallel", "join", "loop", "approval"]);
const workflowNodeDraftSchema = z.object({
  id: z.string(),
  type: workflowNodeTypeSchema,
  name: z.string(),
  config: z.record(z.unknown()).optional(),
  timeoutSec: z.number().optional(),
  retry: z
    .object({
      maxAttempts: z.number(),
      backoffMs: z.number().optional(),
      backoffMultiplier: z.number().optional(),
      retryOnExitCodes: z.array(z.number()).optional(),
      retryOnErrorCodes: z.array(z.string()).optional()
    })
    .optional(),
  x: z.number().optional(),
  y: z.number().optional()
});
const workflowNodePatchSchema = workflowNodeDraftSchema.partial();
const workflowEdgeDraftSchema = z.object({
  id: z.string().optional(),
  from: z.string(),
  to: z.string(),
  outlet: z.string().default("default")
});
const workflowEdgePatchSchema = workflowEdgeDraftSchema.partial();

async function createWindow() {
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
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.once("closed", () => {
    mainWindow = undefined;
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedRendererUrl(url)) event.preventDefault();
  });
  if (!smokeTest) mainWindow.once("ready-to-show", () => mainWindow?.show());

  if (process.env.VITE_DEV_SERVER_URL) {
    await mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    await mainWindow.loadFile(rendererEntryPath);
  }

  if (smokeTest) {
    console.log(`ANY_HARNESS_SMOKE_TEST_OK ${process.platform} ${process.arch}`);
    app.quit();
  }
}

function initializeServices() {
  servicesReady ??= (async () => {
    await workflowService.ensureSeed();
    await projectService.initialize(defaultWorkspaceRoot());
    await runService.recoverActiveRuns();
  })();
  return servicesReady;
}

app.enableSandbox();

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady()
    .then(async () => {
      if (process.platform === "win32") app.setAppUserModelId("com.anyharness.desktop");
      configureSessionSecurity();
      await createWindow();
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      dialog.showErrorBox("Any Harness could not start", message);
      app.quit();
    });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});

app.on("before-quit", (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  void (async () => {
    await Promise.allSettled([runService.shutdown("Application is quitting")]);
    await Promise.allSettled([
      agentService.close("Application is quitting"),
      shellService.close("Application is quitting")
    ]);
  })().finally(() => {
    shutdownComplete = true;
    app.quit();
  });
});

ipcMain.handle("workflows:list", safeHandle(z.tuple([z.object({ includeArchived: z.boolean().optional() }).optional()]), ([query]) => workflowService.listWorkflows(query)));
ipcMain.handle("workflows:get", safeHandle(z.tuple([z.string()]), ([workflowId]) => workflowService.getWorkflow(workflowId)));
ipcMain.handle(
  "workflows:updateDraft",
  safeHandle(z.tuple([z.string(), z.unknown()]), async ([workflowId, graph]) => {
    const updated = await workflowService.updateDraft(workflowId, graph as UiWorkflowGraph);
    return updated.projectId ? projectService.persistWorkflow(updated.id) : updated;
  })
);
ipcMain.handle("workflows:addNode", safeHandle(z.tuple([z.string(), workflowNodeDraftSchema]), ([workflowId, input]) => workflowService.addNode(workflowId, input)));
ipcMain.handle(
  "workflows:updateNode",
  safeHandle(z.tuple([z.string(), z.string(), workflowNodePatchSchema]), ([workflowId, nodeId, patch]) => workflowService.updateNode(workflowId, nodeId, patch))
);
ipcMain.handle("workflows:deleteNode", safeHandle(z.tuple([z.string(), z.string()]), ([workflowId, nodeId]) => workflowService.deleteNode(workflowId, nodeId)));
ipcMain.handle("workflows:addEdge", safeHandle(z.tuple([z.string(), workflowEdgeDraftSchema]), ([workflowId, input]) => workflowService.addEdge(workflowId, input)));
ipcMain.handle(
  "workflows:updateEdge",
  safeHandle(z.tuple([z.string(), z.string(), workflowEdgePatchSchema]), ([workflowId, edgeId, patch]) => workflowService.updateEdge(workflowId, edgeId, patch))
);
ipcMain.handle("workflows:deleteEdge", safeHandle(z.tuple([z.string(), z.string()]), ([workflowId, edgeId]) => workflowService.deleteEdge(workflowId, edgeId)));
ipcMain.handle(
  "workflows:rename",
  safeHandle(z.tuple([z.string(), z.object({ name: z.string().optional(), description: z.string().optional() })]), async ([workflowId, input]) => {
    const updated = await workflowService.renameWorkflow(workflowId, input);
    return updated.projectId ? projectService.persistWorkflow(updated.id) : updated;
  })
);
ipcMain.handle("workflows:duplicate", safeHandle(z.tuple([z.string()]), ([workflowId]) => workflowService.duplicate(workflowId)));
ipcMain.handle("workflows:archive", safeHandle(z.tuple([z.string()]), ([workflowId]) => workflowService.archive(workflowId)));
ipcMain.handle("workflows:delete", safeHandle(z.tuple([z.string()]), ([workflowId]) => projectService.deleteWorkflow(workflowId)));
ipcMain.handle("workflows:validate", safeHandle(z.tuple([z.unknown()]), ([graph]) => workflowService.validateGraph(graph as UiWorkflowGraph)));
ipcMain.handle("workflows:validateDraft", safeHandle(z.tuple([z.string()]), ([workflowId]) => workflowService.validateDraft(workflowId)));
ipcMain.handle("projects:list", safeHandle(z.tuple([]), () => projectService.listProjects()));
ipcMain.handle("projects:add", safeHandle(z.tuple([z.string().min(1)]), ([projectPath]) => projectService.addProject(projectPath)));
ipcMain.handle("projects:refresh", safeHandle(z.tuple([z.string()]), ([projectId]) => projectService.refreshProject(projectId)));
ipcMain.handle(
  "projects:createWorkflow",
  safeHandle(
    z.tuple([z.string(), z.object({ name: z.string().optional(), description: z.string().optional() }).optional()]),
    ([projectId, input]) => projectService.createWorkflow(projectId, input)
  )
);
ipcMain.handle(
  "projects:selectDirectory",
  safeHandle(z.tuple([]), async (_args, event) => selectDirectory(event.sender, {
    title: "Add project",
    defaultPath: defaultWorkspaceRoot()
  }))
);
ipcMain.handle(
  "runs:createAndStart",
  safeHandle(
    z.tuple([z.object({ workflowId: z.string(), startNodeId: z.string().min(1), payload: z.unknown() })]),
    ([input]) => runService.createAndStart({
      workflowId: input.workflowId,
      startNodeId: input.startNodeId,
      payload: input.payload as import("../shared/types").JsonValue
    })
  )
);
ipcMain.handle("runs:list", safeHandle(z.tuple([]), () => runService.listRuns()));
ipcMain.handle("runs:getGraph", safeHandle(z.tuple([z.string()]), ([runId]) => runService.getRunGraph(runId)));
ipcMain.handle("runs:retryNode", safeHandle(z.tuple([z.object({ runId: z.string(), nodeId: z.string() })]), ([input]) => runService.retryNode(input.runId, input.nodeId)));
ipcMain.handle(
  "runs:resumeFromNode",
  safeHandle(z.tuple([z.object({ runId: z.string(), nodeId: z.string() })]), ([input]) => runService.resumeFromNode(input.runId, input.nodeId))
);
ipcMain.handle("runs:cancel", safeHandle(z.tuple([z.object({ runId: z.string(), reason: z.string().optional() })]), ([input]) => runService.cancelRun(input.runId, input.reason)));
ipcMain.handle(
  "runs:resolveApproval",
  safeHandle(z.tuple([z.object({ runId: z.string(), nodeId: z.string(), decision: z.enum(["approved", "rejected"]) })]), ([input]) =>
    runService.resolveApproval(input.runId, input.nodeId, input.decision)
  )
);
ipcMain.handle("agents:detect", safeHandle(z.tuple([]), () => agentService.detectAgents()));
ipcMain.handle(
  "agents:resolveRequest",
  safeHandle(z.tuple([z.object({ requestId: z.string(), response: z.unknown() })]), ([input]) => agentService.resolveRequest(input.requestId, input.response))
);
ipcMain.handle(
  "system:selectDirectory",
  safeHandle(z.tuple([z.string()]), async ([defaultPath], event) =>
    selectDirectory(event.sender, {
      title: "Select working directory",
      defaultPath: defaultPath || undefined
    })
  )
);
runService.events.on("event", (event) => {
  mainWindow?.webContents.send("runs:event", event);
});

runService.events.on("updated", (runId) => {
  mainWindow?.webContents.send("runs:updated", runId);
});

function selectDirectory(sender: Electron.WebContents, options: Pick<Electron.OpenDialogOptions, "title" | "defaultPath">) {
  if (directoryDialogRequest) return directoryDialogRequest;
  const ownerWindow = BrowserWindow.fromWebContents(sender) ?? mainWindow;
  if (ownerWindow && !ownerWindow.isDestroyed()) ownerWindow.focus();
  const dialogOptions: Electron.OpenDialogOptions = {
    ...options,
    properties: process.platform === "darwin" ? ["openDirectory", "createDirectory"] : ["openDirectory"]
  };
  const request = (ownerWindow && !ownerWindow.isDestroyed()
    ? dialog.showOpenDialog(ownerWindow, dialogOptions)
    : dialog.showOpenDialog(dialogOptions))
    .then((result) => result.canceled ? undefined : result.filePaths[0])
    .finally(() => {
      if (directoryDialogRequest === request) directoryDialogRequest = undefined;
    });
  directoryDialogRequest = request;
  return request;
}

function safeHandle<TArgs extends unknown[], TResult>(
  schema: z.ZodType<TArgs>,
  handler: (args: TArgs, event: Electron.IpcMainInvokeEvent) => Promise<TResult> | TResult
) {
  return async (event: Electron.IpcMainInvokeEvent, ...rawArgs: unknown[]) => {
    if (!isTrustedRendererUrl(event.senderFrame?.url ?? "")) {
      return Promise.reject(Object.assign(new Error("Untrusted IPC sender"), { code: "UNAUTHORIZED" }));
    }
    const parsed = schema.safeParse(rawArgs);
    if (!parsed.success) {
      return Promise.reject(Object.assign(new Error("Invalid IPC payload"), { code: "BAD_REQUEST", details: parsed.error.flatten() }));
    }
    try {
      return await handler(parsed.data, event);
    } catch (error) {
      if (error instanceof Error) throw error;
      throw new Error(String(error));
    }
  };
}

function configureSessionSecurity() {
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
}

function isTrustedRendererUrl(rawUrl: string) {
  try {
    const url = new URL(rawUrl);
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl) return url.origin === new URL(devServerUrl).origin;
    if (url.protocol !== "file:") return false;
    return path.normalize(fileURLToPath(url)) === path.normalize(rendererEntryPath);
  } catch {
    return false;
  }
}

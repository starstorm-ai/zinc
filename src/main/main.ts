import { app, BrowserWindow, ipcMain } from "electron";
import path from "node:path";
import { JsonStore } from "./store/json-store";
import { WorkflowService } from "./workflows/workflow-service";
import { AgentAdapterService } from "./agents/agent-adapter-service";
import { GitService } from "./git/git-service";
import { RunService } from "./runs/run-service";

let mainWindow: BrowserWindow | undefined;

const store = new JsonStore();
const workflowService = new WorkflowService(store);
const agentService = new AgentAdapterService(store);
const gitService = new GitService();
const runService = new RunService(store, workflowService, agentService, gitService);

async function createWindow() {
  await workflowService.ensureSeed();
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1120,
    minHeight: 760,
    title: "Any Harness",
    backgroundColor: "#10141b",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    await mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    await mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});

ipcMain.handle("workflows:list", () => workflowService.listWorkflows());
ipcMain.handle("workflows:updateDraft", (_event, workflowId: string, graph) => workflowService.updateDraft(workflowId, graph));
ipcMain.handle("workflows:validate", (_event, graph) => workflowService.validateGraph(graph));
ipcMain.handle("workflows:publish", (_event, workflowId: string) => workflowService.publish(workflowId));
ipcMain.handle("runs:createAndStart", (_event, input) => runService.createAndStart(input));
ipcMain.handle("runs:list", () => runService.listRuns());
ipcMain.handle("runs:getGraph", (_event, runId: string) => runService.getRunGraph(runId));
ipcMain.handle("runs:retryNode", (_event, input: { runId: string; nodeId: string }) => runService.retryNode(input.runId, input.nodeId));
ipcMain.handle("runs:resumeFromNode", (_event, input: { runId: string; nodeId: string }) => runService.resumeFromNode(input.runId, input.nodeId));
ipcMain.handle("runs:cancel", (_event, input: { runId: string; reason?: string }) => runService.cancelRun(input.runId, input.reason));
ipcMain.handle("runs:resolveApproval", (_event, input: { runId: string; nodeId: string; decision: "approved" | "rejected" }) =>
  runService.resolveApproval(input.runId, input.nodeId, input.decision)
);
ipcMain.handle("agents:detect", () => agentService.detectAgents());
ipcMain.handle("git:inspect", (_event, repoPath: string) => gitService.inspectRepository(repoPath));
ipcMain.handle("git:exportPatch", (_event, input: { repoPath: string; outputPath: string }) => gitService.exportPatch(input));
ipcMain.handle("git:applyPatch", (_event, input: { repoPath: string; patchPath: string; check?: boolean }) => gitService.applyPatch(input));
ipcMain.handle("git:mergeWorktree", (_event, input: { targetRepoPath: string; worktreePath: string; strategy?: "gitMerge" | "applyPatch" }) =>
  gitService.mergeWorktree(input)
);

runService.events.on("event", (event) => {
  mainWindow?.webContents.send("runs:event", event);
});

runService.events.on("updated", (runId) => {
  mainWindow?.webContents.send("runs:updated", runId);
});

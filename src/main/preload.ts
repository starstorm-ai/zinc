import { contextBridge, ipcRenderer } from "electron";

const api = {
  listWorkflows: () => ipcRenderer.invoke("workflows:list"),
  updateWorkflowDraft: (workflowId: string, graph: unknown) => ipcRenderer.invoke("workflows:updateDraft", workflowId, graph),
  validateWorkflow: (graph: unknown) => ipcRenderer.invoke("workflows:validate", graph),
  publishWorkflow: (workflowId: string) => ipcRenderer.invoke("workflows:publish", workflowId),
  createAndStartRun: (input: unknown) => ipcRenderer.invoke("runs:createAndStart", input),
  listRuns: () => ipcRenderer.invoke("runs:list"),
  getRunGraph: (runId: string) => ipcRenderer.invoke("runs:getGraph", runId),
  retryNode: (input: unknown) => ipcRenderer.invoke("runs:retryNode", input),
  resumeFromNode: (input: unknown) => ipcRenderer.invoke("runs:resumeFromNode", input),
  cancelRun: (input: unknown) => ipcRenderer.invoke("runs:cancel", input),
  resolveApproval: (input: unknown) => ipcRenderer.invoke("runs:resolveApproval", input),
  detectAgents: () => ipcRenderer.invoke("agents:detect"),
  inspectGit: (repoPath: string) => ipcRenderer.invoke("git:inspect", repoPath),
  exportPatch: (input: unknown) => ipcRenderer.invoke("git:exportPatch", input),
  applyPatch: (input: unknown) => ipcRenderer.invoke("git:applyPatch", input),
  mergeWorktree: (input: unknown) => ipcRenderer.invoke("git:mergeWorktree", input),
  onRunEvent: (callback: (event: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
    ipcRenderer.on("runs:event", listener);
    return () => ipcRenderer.off("runs:event", listener);
  },
  onRunUpdated: (callback: (runId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: string) => callback(payload);
    ipcRenderer.on("runs:updated", listener);
    return () => ipcRenderer.off("runs:updated", listener);
  }
};

contextBridge.exposeInMainWorld("anyHarness", api);

export type AnyHarnessApi = typeof api;

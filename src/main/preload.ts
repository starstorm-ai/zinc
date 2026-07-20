import { contextBridge, ipcRenderer } from "electron";

const api = {
  listWorkflows: (query?: unknown) => ipcRenderer.invoke("workflows:list", query),
  createWorkflow: (input?: unknown) => ipcRenderer.invoke("workflows:create", input),
  getWorkflow: (workflowId: string) => ipcRenderer.invoke("workflows:get", workflowId),
  updateWorkflowDraft: (workflowId: string, graph: unknown) => ipcRenderer.invoke("workflows:updateDraft", workflowId, graph),
  addWorkflowNode: (workflowId: string, input: unknown) => ipcRenderer.invoke("workflows:addNode", workflowId, input),
  updateWorkflowNode: (workflowId: string, nodeId: string, patch: unknown) => ipcRenderer.invoke("workflows:updateNode", workflowId, nodeId, patch),
  deleteWorkflowNode: (workflowId: string, nodeId: string) => ipcRenderer.invoke("workflows:deleteNode", workflowId, nodeId),
  addWorkflowEdge: (workflowId: string, input: unknown) => ipcRenderer.invoke("workflows:addEdge", workflowId, input),
  updateWorkflowEdge: (workflowId: string, edgeId: string, patch: unknown) => ipcRenderer.invoke("workflows:updateEdge", workflowId, edgeId, patch),
  deleteWorkflowEdge: (workflowId: string, edgeId: string) => ipcRenderer.invoke("workflows:deleteEdge", workflowId, edgeId),
  renameWorkflow: (workflowId: string, input: unknown) => ipcRenderer.invoke("workflows:rename", workflowId, input),
  duplicateWorkflow: (workflowId: string) => ipcRenderer.invoke("workflows:duplicate", workflowId),
  archiveWorkflow: (workflowId: string) => ipcRenderer.invoke("workflows:archive", workflowId),
  deleteWorkflow: (workflowId: string) => ipcRenderer.invoke("workflows:delete", workflowId),
  validateWorkflow: (graph: unknown) => ipcRenderer.invoke("workflows:validate", graph),
  validateWorkflowDraft: (workflowId: string) => ipcRenderer.invoke("workflows:validateDraft", workflowId),
  publishWorkflow: (workflowId: string) => ipcRenderer.invoke("workflows:publish", workflowId),
  listWorkflowVersions: (workflowId: string) => ipcRenderer.invoke("workflows:listVersions", workflowId),
  exportWorkflowDsl: (workflowId: string) => ipcRenderer.invoke("workflows:exportDsl", workflowId),
  importWorkflowDsl: (file: unknown) => ipcRenderer.invoke("workflows:importDsl", file),
  saveWorkflowDslFile: (workflowId: string) => ipcRenderer.invoke("workflows:saveDslFile", workflowId),
  openWorkflowDslFile: () => ipcRenderer.invoke("workflows:openDslFile"),
  createAndStartRun: (input: unknown) => ipcRenderer.invoke("runs:createAndStart", input),
  listRuns: () => ipcRenderer.invoke("runs:list"),
  getRunGraph: (runId: string) => ipcRenderer.invoke("runs:getGraph", runId),
  retryNode: (input: unknown) => ipcRenderer.invoke("runs:retryNode", input),
  resumeFromNode: (input: unknown) => ipcRenderer.invoke("runs:resumeFromNode", input),
  cancelRun: (input: unknown) => ipcRenderer.invoke("runs:cancel", input),
  resolveApproval: (input: unknown) => ipcRenderer.invoke("runs:resolveApproval", input),
  detectAgents: () => ipcRenderer.invoke("agents:detect"),
  resolveAgentRequest: (input: unknown) => ipcRenderer.invoke("agents:resolveRequest", input),
  selectDirectory: (defaultPath = "") => ipcRenderer.invoke("system:selectDirectory", defaultPath),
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

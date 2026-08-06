import { contextBridge, ipcRenderer } from "electron";
import type { ExecutionEvent } from "@any-harness/execution-engine";

const api = {
  listWorkflows: (query?: unknown) => ipcRenderer.invoke("workflows:list", query),
  getWorkflow: (workflowId: string) => ipcRenderer.invoke("workflows:get", workflowId),
  updateWorkflowDraft: (workflowId: string, expectedRevision: number, graph: unknown) => ipcRenderer.invoke("workflows:updateDraft", workflowId, expectedRevision, graph),
  addWorkflowNode: (workflowId: string, expectedRevision: number, input: unknown) => ipcRenderer.invoke("workflows:addNode", workflowId, expectedRevision, input),
  updateWorkflowNode: (workflowId: string, expectedRevision: number, nodeId: string, patch: unknown) => ipcRenderer.invoke("workflows:updateNode", workflowId, expectedRevision, nodeId, patch),
  deleteWorkflowNode: (workflowId: string, expectedRevision: number, nodeId: string) => ipcRenderer.invoke("workflows:deleteNode", workflowId, expectedRevision, nodeId),
  addWorkflowEdge: (workflowId: string, expectedRevision: number, input: unknown) => ipcRenderer.invoke("workflows:addEdge", workflowId, expectedRevision, input),
  updateWorkflowEdge: (workflowId: string, expectedRevision: number, edgeId: string, patch: unknown) => ipcRenderer.invoke("workflows:updateEdge", workflowId, expectedRevision, edgeId, patch),
  deleteWorkflowEdge: (workflowId: string, expectedRevision: number, edgeId: string) => ipcRenderer.invoke("workflows:deleteEdge", workflowId, expectedRevision, edgeId),
  renameWorkflow: (workflowId: string, expectedRevision: number, input: unknown) => ipcRenderer.invoke("workflows:rename", workflowId, expectedRevision, input),
  duplicateWorkflow: (workflowId: string) => ipcRenderer.invoke("workflows:duplicate", workflowId),
  archiveWorkflow: (workflowId: string, expectedRevision: number) => ipcRenderer.invoke("workflows:archive", workflowId, expectedRevision),
  deleteWorkflow: (workflowId: string) => ipcRenderer.invoke("workflows:delete", workflowId),
  validateWorkflow: (graph: unknown) => ipcRenderer.invoke("workflows:validate", graph),
  validateWorkflowDraft: (workflowId: string) => ipcRenderer.invoke("workflows:validateDraft", workflowId),
  listProjects: () => ipcRenderer.invoke("projects:list"),
  addProject: (projectPath: string) => ipcRenderer.invoke("projects:add", projectPath),
  refreshProject: (projectId: string) => ipcRenderer.invoke("projects:refresh", projectId),
  createWorkflow: (projectId: string, input?: unknown) => ipcRenderer.invoke("projects:createWorkflow", projectId, input),
  importWorkflow: (projectId: string, workflowPath: string) => ipcRenderer.invoke("projects:importWorkflow", projectId, workflowPath),
  removeProject: (projectId: string) => ipcRenderer.invoke("projects:remove", projectId),
  selectProjectDirectory: () => ipcRenderer.invoke("projects:selectDirectory"),
  selectWorkflowFile: (defaultPath = "") => ipcRenderer.invoke("projects:selectWorkflowFile", defaultPath),
  createAndStartRun: (input: unknown) => ipcRenderer.invoke("executions:start", input),
  listRuns: () => ipcRenderer.invoke("executions:list"),
  getRunGraph: (runId: string) => ipcRenderer.invoke("executions:get", runId),
  retryNode: (input: unknown) => ipcRenderer.invoke("executions:retry", input),
  resumeFromNode: (input: unknown) => ipcRenderer.invoke("executions:resume", input),
  cancelRun: (input: unknown) => ipcRenderer.invoke("executions:cancel", input),
  resolveApproval: (input: unknown) => ipcRenderer.invoke("executions:resolveWait", input),
  detectAgents: () => ipcRenderer.invoke("agents:detect"),
  resolveAgentRequest: (input: unknown) => ipcRenderer.invoke("agents:resolveRequest", input),
  selectDirectory: (defaultPath = "") => ipcRenderer.invoke("system:selectDirectory", defaultPath),
  onExecutionEvent: (callback: (event: ExecutionEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ExecutionEvent) => callback(payload);
    ipcRenderer.on("executions:event", listener);
    return () => ipcRenderer.off("executions:event", listener);
  },
  onExecutionUpdated: (callback: (runId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: string) => callback(payload);
    ipcRenderer.on("executions:updated", listener);
    return () => ipcRenderer.off("executions:updated", listener);
  }
};

contextBridge.exposeInMainWorld("anyHarness", api);

export type AnyHarnessApi = typeof api;

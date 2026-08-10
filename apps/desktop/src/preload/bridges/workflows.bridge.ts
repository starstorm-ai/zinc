import type { IpcRenderer } from "electron";
import { DesktopIpcChannels } from "../../shared/contracts/desktop-ipc.contract";

export function createWorkflowsBridge(ipc: Pick<IpcRenderer, "invoke">) {
  const channels = DesktopIpcChannels.workflows;
  return {
    listWorkflows: (query?: { includeArchived?: boolean }) => ipc.invoke(channels.list, query),
    getWorkflow: (workflowId: string) => ipc.invoke(channels.get, workflowId),
    updateWorkflowDraft: (workflowId: string, expectedRevision: number, graph: unknown) => ipc.invoke(channels.updateDraft, workflowId, expectedRevision, graph),
    addWorkflowNode: (workflowId: string, expectedRevision: number, input: unknown) => ipc.invoke(channels.addNode, workflowId, expectedRevision, input),
    updateWorkflowNode: (workflowId: string, expectedRevision: number, nodeId: string, patch: unknown) => ipc.invoke(channels.updateNode, workflowId, expectedRevision, nodeId, patch),
    deleteWorkflowNode: (workflowId: string, expectedRevision: number, nodeId: string) => ipc.invoke(channels.deleteNode, workflowId, expectedRevision, nodeId),
    addWorkflowEdge: (workflowId: string, expectedRevision: number, input: unknown) => ipc.invoke(channels.addEdge, workflowId, expectedRevision, input),
    updateWorkflowEdge: (workflowId: string, expectedRevision: number, edgeId: string, patch: unknown) => ipc.invoke(channels.updateEdge, workflowId, expectedRevision, edgeId, patch),
    deleteWorkflowEdge: (workflowId: string, expectedRevision: number, edgeId: string) => ipc.invoke(channels.deleteEdge, workflowId, expectedRevision, edgeId),
    renameWorkflow: (workflowId: string, expectedRevision: number, input: { name?: string; description?: string }) => ipc.invoke(channels.rename, workflowId, expectedRevision, input),
    duplicateWorkflow: (workflowId: string) => ipc.invoke(channels.duplicate, workflowId),
    archiveWorkflow: (workflowId: string, expectedRevision: number) => ipc.invoke(channels.archive, workflowId, expectedRevision),
    deleteWorkflow: (workflowId: string) => ipc.invoke(channels.delete, workflowId),
    validateWorkflow: (graph: unknown) => ipc.invoke(channels.validate, graph),
    validateWorkflowDraft: (workflowId: string) => ipc.invoke(channels.validateDraft, workflowId),
  };
}

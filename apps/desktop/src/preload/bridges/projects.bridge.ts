import type { IpcRenderer } from "electron";
import { DesktopIpcChannels } from "../../shared/contracts/desktop-ipc.contract";

export function createProjectsBridge(ipc: Pick<IpcRenderer, "invoke">) {
  const channels = DesktopIpcChannels.projects;
  return {
    listProjects: () => ipc.invoke(channels.list),
    addProject: (projectPath: string) => ipc.invoke(channels.add, projectPath),
    refreshProject: (projectId: string) => ipc.invoke(channels.refresh, projectId),
    createWorkflow: (projectId: string, input?: { name?: string; description?: string }) => ipc.invoke(channels.createWorkflow, projectId, input),
    importWorkflow: (projectId: string, workflowPath: string) => ipc.invoke(channels.importWorkflow, projectId, workflowPath),
    removeProject: (projectId: string) => ipc.invoke(channels.remove, projectId),
    selectProjectDirectory: () => ipc.invoke(channels.selectDirectory),
    selectWorkflowFile: (defaultPath = "") => ipc.invoke(channels.selectWorkflowFile, defaultPath),
  };
}

import type { IpcMain } from "electron";
import { defaultWorkspaceRoot } from "@any-harness/platform-node";
import { DesktopIpcChannels, projectIpcSchemas } from "../../../shared/contracts/desktop-ipc.contract";
import type { FileDialogService } from "../../dialogs/file-dialog-service";
import { safeHandle, type TrustedIpcSender } from "../../ipc/safe-handle";
import type { ProjectWorkspaceService } from "../../projects/project-workspace-service";

export function registerProjectHandlers(
  ipc: IpcMain,
  projects: ProjectWorkspaceService,
  dialogs: FileDialogService,
  documentsPath: string,
  isTrustedSender: TrustedIpcSender,
) {
  const channels = DesktopIpcChannels.projects;
  ipc.handle(channels.list, safeHandle(projectIpcSchemas.list, isTrustedSender, () => projects.listProjects()));
  ipc.handle(channels.add, safeHandle(projectIpcSchemas.add, isTrustedSender, ([projectPath]) => projects.addProject(projectPath)));
  ipc.handle(channels.refresh, safeHandle(projectIpcSchemas.refresh, isTrustedSender, ([projectId]) => projects.refreshProject(projectId)));
  ipc.handle(channels.createWorkflow, safeHandle(projectIpcSchemas.createWorkflow, isTrustedSender, ([projectId, input]) => projects.createWorkflow(projectId, input)));
  ipc.handle(channels.importWorkflow, safeHandle(projectIpcSchemas.importWorkflow, isTrustedSender, ([projectId, workflowPath]) => projects.importWorkflow(projectId, workflowPath)));
  ipc.handle(channels.remove, safeHandle(projectIpcSchemas.remove, isTrustedSender, ([projectId]) => projects.removeProject(projectId)));
  ipc.handle(channels.selectDirectory, safeHandle(projectIpcSchemas.selectDirectory, isTrustedSender, (_args, event) =>
    dialogs.selectDirectory(event.sender, { title: "Add project", defaultPath: defaultWorkspaceRoot(documentsPath) })));
  ipc.handle(channels.selectWorkflowFile, safeHandle(projectIpcSchemas.selectWorkflowFile, isTrustedSender, ([defaultPath], event) =>
    dialogs.selectWorkflowFile(event.sender, defaultPath)));

  return () => Object.values(channels).forEach((channel) => ipc.removeHandler(channel));
}

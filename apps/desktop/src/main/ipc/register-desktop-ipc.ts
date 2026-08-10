import type { IpcMain } from "electron";
import type { NodeHarness } from "@any-harness/platform-node";
import type { FileDialogService } from "../dialogs/file-dialog-service";
import { registerAgentHandlers } from "../features/agents/register-agent-handlers";
import { registerExecutionHandlers } from "../features/executions/register-execution-handlers";
import { registerProjectHandlers } from "../features/projects/register-project-handlers";
import { registerSystemHandlers } from "../features/system/register-system-handlers";
import { registerWorkflowHandlers } from "../features/workflows/register-workflow-handlers";
import type { ProjectWorkspaceService } from "../projects/project-workspace-service";
import type { TrustedIpcSender } from "./safe-handle";

export function registerDesktopIpc({
  ipc,
  harness,
  projects,
  dialogs,
  documentsPath,
  isTrustedSender,
}: {
  ipc: IpcMain;
  harness: NodeHarness;
  projects: ProjectWorkspaceService;
  dialogs: FileDialogService;
  documentsPath: string;
  isTrustedSender: TrustedIpcSender;
}) {
  const disposers = [
    registerWorkflowHandlers(ipc, harness, projects, isTrustedSender),
    registerProjectHandlers(ipc, projects, dialogs, documentsPath, isTrustedSender),
    registerExecutionHandlers(ipc, harness, isTrustedSender),
    registerAgentHandlers(ipc, harness, isTrustedSender),
    registerSystemHandlers(ipc, dialogs, isTrustedSender),
  ];
  return () => disposers.reverse().forEach((dispose) => dispose());
}


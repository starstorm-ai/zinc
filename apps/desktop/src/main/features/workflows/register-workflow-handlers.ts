import type { IpcMain } from "electron";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import type { NodeHarness } from "@any-harness/platform-node";
import {
  DesktopIpcChannels,
  workflowIpcSchemas,
} from "../../../shared/contracts/desktop-ipc.contract";
import type { ProjectWorkspaceService } from "../../projects/project-workspace-service";
import { safeHandle, type TrustedIpcSender } from "../../ipc/safe-handle";

export function registerWorkflowHandlers(
  ipc: IpcMain,
  harness: NodeHarness,
  projects: ProjectWorkspaceService,
  isTrustedSender: TrustedIpcSender,
) {
  const channels = DesktopIpcChannels.workflows;
  ipc.handle(channels.list, safeHandle(workflowIpcSchemas.list, isTrustedSender, ([query]) => harness.workflows.list(query)));
  ipc.handle(channels.get, safeHandle(workflowIpcSchemas.get, isTrustedSender, ([workflowId]) => harness.workflows.get({ workflowId })));
  ipc.handle(channels.updateDraft, safeHandle(workflowIpcSchemas.updateDraft, isTrustedSender, async ([workflowId, expectedRevision, graph]) => {
    const updated = await harness.workflows.apply({
      workflowId,
      expectedRevision,
      operations: [{ type: "graph.replace", graph: graph as EditableWorkflowGraph }],
    });
    return updated.projectId ? projects.persistWorkflow(updated.id) : updated;
  }));
  ipc.handle(channels.addNode, safeHandle(workflowIpcSchemas.addNode, isTrustedSender, ([workflowId, expectedRevision, node]) =>
    harness.workflows.apply({ workflowId, expectedRevision, operations: [{ type: "node.add", node: node as never }] })));
  ipc.handle(channels.updateNode, safeHandle(workflowIpcSchemas.updateNode, isTrustedSender, ([workflowId, expectedRevision, nodeId, patch]) =>
    harness.workflows.apply({ workflowId, expectedRevision, operations: [{ type: "node.update", nodeId, patch: patch as never }] })));
  ipc.handle(channels.deleteNode, safeHandle(workflowIpcSchemas.deleteNode, isTrustedSender, ([workflowId, expectedRevision, nodeId]) =>
    harness.workflows.apply({ workflowId, expectedRevision, operations: [{ type: "node.remove", nodeId }] })));
  ipc.handle(channels.addEdge, safeHandle(workflowIpcSchemas.addEdge, isTrustedSender, ([workflowId, expectedRevision, edge]) =>
    harness.workflows.apply({ workflowId, expectedRevision, operations: [{ type: "edge.add", edge }] })));
  ipc.handle(channels.updateEdge, safeHandle(workflowIpcSchemas.updateEdge, isTrustedSender, ([workflowId, expectedRevision, edgeId, patch]) =>
    harness.workflows.apply({ workflowId, expectedRevision, operations: [{ type: "edge.update", edgeId, patch }] })));
  ipc.handle(channels.deleteEdge, safeHandle(workflowIpcSchemas.deleteEdge, isTrustedSender, ([workflowId, expectedRevision, edgeId]) =>
    harness.workflows.apply({ workflowId, expectedRevision, operations: [{ type: "edge.remove", edgeId }] })));
  ipc.handle(channels.rename, safeHandle(workflowIpcSchemas.rename, isTrustedSender, async ([workflowId, expectedRevision, input]) => {
    const updated = await harness.workflows.rename({ workflowId, expectedRevision, ...input });
    return updated.projectId ? projects.persistWorkflow(updated.id) : updated;
  }));
  ipc.handle(channels.duplicate, safeHandle(workflowIpcSchemas.duplicate, isTrustedSender, ([workflowId]) => harness.workflows.duplicate({ workflowId })));
  ipc.handle(channels.archive, safeHandle(workflowIpcSchemas.archive, isTrustedSender, ([workflowId, expectedRevision]) => harness.workflows.archive({ workflowId, expectedRevision })));
  ipc.handle(channels.delete, safeHandle(workflowIpcSchemas.delete, isTrustedSender, ([workflowId]) => projects.deleteWorkflow(workflowId)));
  ipc.handle(channels.validate, safeHandle(workflowIpcSchemas.validate, isTrustedSender, ([graph]) => harness.workflows.validateGraph({ graph: graph as EditableWorkflowGraph })));
  ipc.handle(channels.validateDraft, safeHandle(workflowIpcSchemas.validateDraft, isTrustedSender, ([workflowId]) => harness.workflows.validate({ workflowId })));

  return () => Object.values(channels).forEach((channel) => ipc.removeHandler(channel));
}

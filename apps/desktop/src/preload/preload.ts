import { contextBridge, ipcRenderer } from "electron";
import type { AnyHarnessApi } from "../shared/contracts/desktop-api.contract";
import { createAgentsBridge } from "./bridges/agents.bridge";
import { createExecutionsBridge } from "./bridges/executions.bridge";
import { createProjectsBridge } from "./bridges/projects.bridge";
import { createSystemBridge } from "./bridges/system.bridge";
import { createWorkflowsBridge } from "./bridges/workflows.bridge";

const api: AnyHarnessApi = {
  ...createWorkflowsBridge(ipcRenderer),
  ...createProjectsBridge(ipcRenderer),
  ...createExecutionsBridge(ipcRenderer),
  ...createAgentsBridge(ipcRenderer),
  ...createSystemBridge(ipcRenderer),
};

contextBridge.exposeInMainWorld("anyHarness", api);

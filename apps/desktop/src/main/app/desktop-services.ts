import path from "node:path";
import { createNodeHarness, defaultWorkspaceRoot, type NodeHarness } from "@any-harness/platform-node";
import { ProjectWorkspaceService } from "../projects/project-workspace-service";

export interface DesktopServices {
  harness: NodeHarness;
  projects: ProjectWorkspaceService;
  close(): Promise<void>;
}

export async function createDesktopServices({
  documentsPath,
  userDataPath,
  dependenciesRoot,
  sqlJsWasmPath,
}: {
  documentsPath: string;
  userDataPath: string;
  dependenciesRoot: string;
  sqlJsWasmPath: string;
}): Promise<DesktopServices> {
  const workspaceRoot = defaultWorkspaceRoot(documentsPath);
  const harness = await createNodeHarness({
    dataDir: userDataPath,
    workspaceRoot,
    dependenciesRoot,
    sqlJsWasmPath,
  });
  const projects = new ProjectWorkspaceService(
    harness.workflows,
    () => path.join(userDataPath, "projects-v1.json"),
  );
  await projects.initialize(workspaceRoot);

  let closed = false;
  return {
    harness,
    projects,
    async close() {
      if (closed) return;
      closed = true;
      await harness.close();
    },
  };
}


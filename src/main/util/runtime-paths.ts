import { app } from "electron";
import path from "node:path";

export function defaultWorkspaceRoot() {
  const configuredRoot = process.env.ANY_HARNESS_WORKSPACE_ROOT?.trim();
  if (configuredRoot) return path.resolve(configuredRoot);
  return app.isPackaged ? app.getPath("documents") : process.cwd();
}

export function sqlJsAssetPath(fileName: string) {
  if (app.isPackaged) return path.join(process.resourcesPath, fileName);
  return path.join(process.cwd(), "node_modules", "sql.js", "dist", fileName);
}

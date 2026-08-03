import path from "node:path";

export function defaultWorkspaceRoot(fallback = process.cwd()) {
  const configuredRoot = process.env.ANY_HARNESS_WORKSPACE_ROOT?.trim();
  if (configuredRoot) return path.resolve(configuredRoot);
  return path.resolve(fallback);
}

export function sqlJsAssetPath(fileName: string, dependenciesRoot = process.cwd()) {
  return path.join(dependenciesRoot, "node_modules", "sql.js", "dist", fileName);
}

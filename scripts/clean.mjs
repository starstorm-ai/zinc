import { rm } from "node:fs/promises";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "..");
const allowedTargets = new Set(["dist", "workspace-dist", "out"]);
const targets = process.argv.slice(2);

if (targets.length === 0) throw new Error("Pass at least one build directory to clean.");

for (const target of targets) {
  if (!allowedTargets.has(target)) throw new Error(`Refusing to clean unsupported path: ${target}`);
  if (target === "workspace-dist") {
    for (const parent of ["packages/oss", "packages/pro", "apps"]) {
      const parentPath = path.join(projectRoot, parent);
      const entries = await import("node:fs/promises").then(({ readdir }) => readdir(parentPath, { withFileTypes: true }).catch(() => []));
      for (const entry of entries) {
        if (entry.isDirectory()) await rm(path.join(parentPath, entry.name, "dist"), { recursive: true, force: true });
      }
    }
    continue;
  }
  await rm(path.join(projectRoot, target), { recursive: true, force: true });
}

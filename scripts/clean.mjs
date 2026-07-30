import { rm } from "node:fs/promises";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "..");
const allowedTargets = new Set(["dist", "out"]);
const targets = process.argv.slice(2);

if (targets.length === 0) throw new Error("Pass at least one build directory to clean.");

for (const target of targets) {
  if (!allowedTargets.has(target)) throw new Error(`Refusing to clean unsupported path: ${target}`);
  await rm(path.join(projectRoot, target), { recursive: true, force: true });
}

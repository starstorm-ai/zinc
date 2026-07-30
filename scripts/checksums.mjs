import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "..");
const relativeOutput = process.argv[2] ?? "out/make";
const outputRoot = path.resolve(projectRoot, relativeOutput);

if (outputRoot !== path.join(projectRoot, "out", "make")) {
  throw new Error(`Refusing to checksum unexpected directory: ${outputRoot}`);
}

const artifacts = (await walk(outputRoot))
  .filter((filePath) => /\.(?:dmg|msi)$/i.test(filePath))
  .sort();

if (artifacts.length === 0) throw new Error(`No DMG or MSI artifacts found in ${outputRoot}`);

const lines = [];
for (const artifact of artifacts) {
  const digest = createHash("sha256").update(await readFile(artifact)).digest("hex");
  lines.push(`${digest}  ${path.relative(outputRoot, artifact).split(path.sep).join("/")}`);
}

await writeFile(path.join(outputRoot, "SHA256SUMS.txt"), `${lines.join("\n")}\n`, "utf8");

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(entryPath) : [entryPath];
  }));
  return nested.flat();
}

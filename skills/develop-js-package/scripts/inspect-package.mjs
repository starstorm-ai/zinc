#!/usr/bin/env node

import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const jsonOutput = args.includes("--json");
const positional = args.filter((arg) => arg !== "--json");

if (positional.length > 1 || args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node inspect-package.mjs [package-directory] [--json]");
  process.exit(args.includes("--help") || args.includes("-h") ? 0 : 2);
}

const packageDirectory = path.resolve(positional[0] ?? process.cwd());
const manifestPath = path.join(packageDirectory, "package.json");
const findings = [];

function add(severity, code, message, field) {
  findings.push({ severity, code, message, ...(field ? { field } : {}) });
}

async function exists(relativePath) {
  try {
    await access(path.resolve(packageDirectory, relativePath));
    return true;
  } catch {
    return false;
  }
}

function normalizeTarget(target) {
  return target.startsWith("./") ? target.slice(2) : target;
}

function childField(parent, key) {
  return /^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(key)
    ? `${parent}.${key}`
    : `${parent}[${JSON.stringify(key)}]`;
}

function resolvesInsidePackage(relativePath) {
  const resolved = path.resolve(packageDirectory, relativePath);
  const relation = path.relative(packageDirectory, resolved);
  return relation !== ".." && !relation.startsWith(`..${path.sep}`) && !path.isAbsolute(relation);
}

function collectStringLeaves(value, field, leaves = []) {
  if (typeof value === "string") {
    leaves.push({ field, value });
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => collectStringLeaves(item, `${field}[${index}]`, leaves));
  } else if (value && typeof value === "object") {
    Object.entries(value).forEach(([key, item]) => collectStringLeaves(item, childField(field, key), leaves));
  }
  return leaves;
}

function dependencyGroups(manifest) {
  return [
    ["dependencies", manifest.dependencies],
    ["devDependencies", manifest.devDependencies],
    ["peerDependencies", manifest.peerDependencies],
    ["optionalDependencies", manifest.optionalDependencies],
  ].filter(([, value]) => value && typeof value === "object");
}

let manifest;
try {
  manifest = JSON.parse(await readFile(manifestPath, "utf8"));
} catch (error) {
  add("error", "manifest-unreadable", `Cannot read valid JSON from ${manifestPath}: ${error.message}`);
  finish();
}

if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
  add("error", "manifest-shape", "package.json must contain a JSON object.");
  finish();
}

if (typeof manifest.name !== "string" || manifest.name.length === 0) {
  add("error", "missing-name", "Add a non-empty package name.", "name");
}

if (manifest.private !== true && (typeof manifest.version !== "string" || manifest.version.length === 0)) {
  add("error", "missing-version", "A publishable package needs a version.", "version");
}

if (manifest.private !== true && !manifest.license) {
  add("warning", "missing-license", "Declare the package license.", "license");
}

if (manifest.private !== true && !manifest.repository) {
  add("warning", "missing-repository", "Declare the source repository for consumers and provenance.", "repository");
}

if (!manifest.type) {
  add("warning", "implicit-module-type", "Declare package.json type explicitly so .js interpretation is unambiguous.", "type");
} else if (!["module", "commonjs"].includes(manifest.type)) {
  add("error", "invalid-module-type", 'The type field must be "module" or "commonjs".', "type");
}

if (!manifest.engines?.node) {
  add("warning", "missing-node-engine", "Declare engines.node when the package has a defined Node.js support range.", "engines.node");
}

if (!manifest.packageManager) {
  add("info", "missing-package-manager", "Consider pinning the repository package manager for reproducible contributor workflows.", "packageManager");
}

const pathFields = ["main", "module", "types", "typings"];
for (const field of pathFields) {
  const value = manifest[field];
  if (value !== undefined && typeof value !== "string") {
    add("error", "invalid-path-field", `${field} must be a string path.`, field);
  } else if (typeof value === "string" && !value.includes("*") && !(await exists(normalizeTarget(value)))) {
    add("error", "missing-target", `${field} points to a file that does not exist: ${value}`, field);
  }
}

if (manifest.exports !== undefined) {
  const leaves = collectStringLeaves(manifest.exports, "exports");
  if (leaves.length === 0) {
    add("error", "empty-exports", "exports does not contain any string targets.", "exports");
  }
  for (const leaf of leaves) {
    if (!leaf.value.startsWith("./")) {
      add("error", "invalid-export-target", `Export target must start with ./: ${leaf.value}`, leaf.field);
    } else if (!resolvesInsidePackage(normalizeTarget(leaf.value))) {
      add("error", "export-target-escapes-package", `Export target resolves outside the package: ${leaf.value}`, leaf.field);
    } else if (!leaf.value.includes("*") && !(await exists(normalizeTarget(leaf.value)))) {
      add("error", "missing-export-target", `Export target does not exist: ${leaf.value}`, leaf.field);
    }
  }
} else if (manifest.private !== true) {
  add("warning", "missing-exports", "Consider defining exports as the explicit public package surface.", "exports");
}

const bins = typeof manifest.bin === "string"
  ? { [manifest.name ?? "bin"]: manifest.bin }
  : manifest.bin && typeof manifest.bin === "object"
    ? manifest.bin
    : {};

for (const [name, target] of Object.entries(bins)) {
  if (typeof target !== "string") {
    add("error", "invalid-bin-target", `Binary ${name} must point to a string path.`, `bin.${name}`);
    continue;
  }
  const relativeTarget = normalizeTarget(target);
  if (!(await exists(relativeTarget))) {
    add("error", "missing-bin-target", `Binary ${name} points to a file that does not exist: ${target}`, `bin.${name}`);
    continue;
  }
  try {
    const firstLine = (await readFile(path.resolve(packageDirectory, relativeTarget), "utf8")).split(/\r?\n/, 1)[0];
    if (!firstLine.startsWith("#!")) {
      add("warning", "missing-bin-shebang", `Binary ${name} does not start with a shebang.`, `bin.${name}`);
    }
  } catch {
    add("warning", "unreadable-bin", `Binary ${name} could not be inspected as text.`, `bin.${name}`);
  }
}

if (manifest.files !== undefined && !Array.isArray(manifest.files)) {
  add("error", "invalid-files", "The files field must be an array.", "files");
} else if (manifest.private !== true && manifest.files === undefined) {
  add("warning", "missing-files-allowlist", "Use files as a positive allowlist for publishable packages.", "files");
}

const groups = dependencyGroups(manifest);
const locations = new Map();
for (const [group, dependencies] of groups) {
  for (const name of Object.keys(dependencies)) {
    const found = locations.get(name) ?? [];
    found.push(group);
    locations.set(name, found);
  }
}

for (const [name, found] of locations) {
  const material = found.filter((group) => group !== "devDependencies");
  if (material.length > 1) {
    add("warning", "dependency-overlap", `${name} appears in multiple consumer dependency groups: ${found.join(", ")}.`, name);
  }
}

for (const lifecycle of ["preinstall", "install", "postinstall"]) {
  if (manifest.scripts?.[lifecycle]) {
    add("warning", "install-lifecycle-script", `${lifecycle} runs on consumer machines; verify that it is essential, portable, and safe.`, `scripts.${lifecycle}`);
  }
}

if (manifest.sideEffects === false) {
  add("info", "side-effects-claim", "Verify that every published module is safe to remove when its exports are unused.", "sideEffects");
}

if (manifest.private === true && manifest.publishConfig) {
  add("info", "private-publish-config", "This private package also has publishConfig; confirm the combination is intentional.", "publishConfig");
}

try {
  const packageStats = await stat(packageDirectory);
  if (!packageStats.isDirectory()) {
    add("error", "not-directory", `${packageDirectory} is not a directory.`);
  }
} catch {
  add("error", "missing-directory", `${packageDirectory} does not exist.`);
}

finish();

function finish() {
  const order = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.code.localeCompare(b.code));
  const summary = findings.reduce(
    (counts, finding) => ({ ...counts, [finding.severity]: counts[finding.severity] + 1 }),
    { error: 0, warning: 0, info: 0 },
  );

  if (jsonOutput) {
    console.log(JSON.stringify({ packageDirectory, manifestPath, summary, findings }, null, 2));
  } else {
    console.log(`Package: ${packageDirectory}`);
    for (const finding of findings) {
      const field = finding.field ? ` (${finding.field})` : "";
      console.log(`${finding.severity.toUpperCase()} ${finding.code}${field}: ${finding.message}`);
    }
    console.log(`Summary: ${summary.error} error(s), ${summary.warning} warning(s), ${summary.info} info`);
  }

  process.exit(summary.error > 0 ? 1 : 0);
}

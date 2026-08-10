#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const jsonOutput = argv.includes("--json");
const rootArg = argv.find((value) => !value.startsWith("--")) ?? process.cwd();
const root = path.resolve(rootArg);
const skillRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ignoredDirectories = new Set([
  ".git", ".hg", ".svn", "node_modules", "dist", "build", "out", "coverage",
  ".next", ".vite", ".turbo", ".cache", ".agents", ".codex", "release", "releases",
]);

if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error(`Project root is not a directory: ${root}`);
  process.exit(2);
}

const packageFiles = findFiles(root, (name) => name === "package.json", 5);
const packages = packageFiles.flatMap((file) => {
  const data = readJson(file);
  return data ? [{ file: relative(file), data }] : [];
});

if (packages.length === 0) {
  console.error(`No package.json found under ${root}`);
  process.exit(2);
}

const dependencies = mergeDependencies(packages.map(({ data }) => data));
const sourceFiles = findFiles(root, (name) => /\.(?:cjs|mjs|js|jsx|ts|tsx|html)$/.test(name), 8);
const sourceText = sourceFiles.map((file) => ({ file, text: safeRead(file) })).filter(({ text }) => text !== undefined);
const allText = sourceText.map(({ text }) => text).join("\n");

const report = {
  root,
  packageManager: detectPackageManager(root),
  packages: packages.map(({ file, data }) => ({
    file,
    name: typeof data.name === "string" ? data.name : undefined,
    private: data.private === true,
    main: typeof data.main === "string" ? data.main : undefined,
    workspaces: Array.isArray(data.workspaces) ? data.workspaces : data.workspaces?.packages,
  })),
  versions: pickVersions(dependencies, [
    "electron", "react", "react-dom", "vue", "svelte", "zustand", "@reduxjs/toolkit",
    "mobx", "zod", "typescript", "vite", "webpack", "playwright", "@playwright/test",
    "vitest", "jest", "electron-builder", "@electron-forge/cli",
  ]),
  tooling: {
    packaging: detectNames(dependencies, ["@electron-forge/cli", "electron-builder", "electron-packager", "@electron/packager"]),
    renderer: detectNames(dependencies, ["react", "vue", "svelte", "solid-js", "preact"]),
    state: detectNames(dependencies, ["zustand", "@reduxjs/toolkit", "redux", "mobx", "jotai", "recoil", "pinia"]),
    validation: detectNames(dependencies, ["zod", "ajv", "valibot", "yup", "joi"]),
    testing: detectNames(dependencies, ["vitest", "jest", "playwright", "@playwright/test", "@testing-library/react", "spectron"]),
    bundling: detectNames(dependencies, ["vite", "webpack", "rollup", "esbuild", "parcel"]),
  },
  entrypoints: {
    packageMain: [...new Set(packages.map(({ data }) => data.main).filter((value) => typeof value === "string"))],
    likelyMain: sourceText.filter(({ file, text }) => /\bBrowserWindow\b|\bapp\.whenReady\b/.test(text)).map(({ file }) => relative(file)).slice(0, 30),
    likelyPreload: sourceText.filter(({ file, text }) => /contextBridge\.exposeInMainWorld|ipcRenderer\.(?:invoke|send|on)/.test(text) || /preload/i.test(path.basename(file))).map(({ file }) => relative(file)).slice(0, 30),
    likelyRenderer: sourceText.filter(({ file, text }) => /createRoot\(|ReactDOM|createApp\(|new App\s*\(/.test(text) || /(?:^|[\\/])renderer\.(?:js|jsx|ts|tsx)$/.test(file)).map(({ file }) => relative(file)).slice(0, 40),
  },
  architectureSignals: {
    browserWindowFiles: countFiles(/\bBrowserWindow\b/),
    ipcMainFiles: countFiles(/\bipcMain\.(?:handle|on)\b/),
    ipcRendererFiles: countFiles(/\bipcRenderer\.(?:invoke|send|on)\b/),
    contextBridgeFiles: countFiles(/\bcontextBridge\.exposeInMainWorld\b/),
    utilityProcessFiles: countFiles(/\butilityProcess\b/),
    workerFiles: sourceText.filter(({ file, text }) => /(?:new\s+Worker\s*\(|worker_threads)/.test(text) || /worker/i.test(path.basename(file))).length,
    zodSchemaFiles: countFiles(/\bz\.(?:object|strictObject|discriminatedUnion|union)\s*\(/),
    zustandFiles: countFiles(/from\s+["']zustand(?:\/[^"']*)?["']/),
    sourceFileCount: sourceText.length,
  },
  securitySignals: {
    contextIsolationEnabled: /contextIsolation\s*:\s*true/.test(allText),
    rendererSandboxEnabled: /sandbox\s*:\s*true/.test(allText),
    nodeIntegrationDisabled: /nodeIntegration\s*:\s*false/.test(allText),
    senderValidationPresent: /senderFrame|validateSender|isTrustedSender|event\.sender|getURL\(\)/.test(allText),
    contentSecurityPolicyPresent: /Content-Security-Policy|content-security-policy/i.test(allText),
    navigationRestrictionPresent: /will-navigate|setWindowOpenHandler/.test(allText),
    permissionHandlerPresent: /setPermissionRequestHandler|setPermissionCheckHandler/.test(allText),
    fusesConfigured: /FuseV\dOptions|@electron\/fuses|plugin-fuses/.test(allText),
  },
};

if (jsonOutput) console.log(JSON.stringify(report, null, 2));
else printMarkdown(report);

function findFiles(directory, matches, maxDepth, depth = 0, results = []) {
  if (depth > maxDepth) return results;
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name) && path.resolve(fullPath) !== skillRoot) {
        findFiles(fullPath, matches, maxDepth, depth + 1, results);
      }
    } else if (matches(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function safeRead(file) {
  try {
    const stats = fs.statSync(file);
    if (stats.size > 2_000_000) return undefined;
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function relative(file) {
  return path.relative(root, file) || ".";
}

function mergeDependencies(packageRows) {
  const result = {};
  for (const data of packageRows) {
    for (const key of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      if (!data[key] || typeof data[key] !== "object") continue;
      Object.assign(result, data[key]);
    }
  }
  return result;
}

function detectPackageManager(directory) {
  if (fs.existsSync(path.join(directory, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(directory, "yarn.lock"))) return "yarn";
  if (fs.existsSync(path.join(directory, "bun.lockb")) || fs.existsSync(path.join(directory, "bun.lock"))) return "bun";
  if (fs.existsSync(path.join(directory, "package-lock.json"))) return "npm";
  return "unknown";
}

function pickVersions(values, names) {
  return Object.fromEntries(names.filter((name) => typeof values[name] === "string").map((name) => [name, values[name]]));
}

function detectNames(values, names) {
  return names.filter((name) => typeof values[name] === "string");
}

function countFiles(pattern) {
  return sourceText.filter(({ text }) => pattern.test(text)).length;
}

function printMarkdown(value) {
  console.log("# Electron project inspection\n");
  console.log(`- Root: ${value.root}`);
  console.log(`- Package manager: ${value.packageManager}`);
  console.log(`- Package manifests: ${value.packages.length}`);
  console.log(`- Source files inspected: ${value.architectureSignals.sourceFileCount}\n`);
  console.log("## Detected versions\n");
  const versionEntries = Object.entries(value.versions);
  if (versionEntries.length === 0) console.log("- None detected");
  else for (const [name, version] of versionEntries) console.log(`- ${name}: ${version}`);
  console.log("\n## Tooling\n");
  for (const [category, names] of Object.entries(value.tooling)) console.log(`- ${category}: ${names.join(", ") || "none detected"}`);
  console.log("\n## Likely entrypoints\n");
  for (const [category, files] of Object.entries(value.entrypoints)) console.log(`- ${category}: ${files.join(", ") || "none detected"}`);
  console.log("\n## Architecture signals\n");
  for (const [name, count] of Object.entries(value.architectureSignals)) console.log(`- ${name}: ${String(count)}`);
  console.log("\n## Security signals (presence only; not an audit)\n");
  for (const [name, present] of Object.entries(value.securitySignals)) console.log(`- ${name}: ${present ? "yes" : "not detected"}`);
}

#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const jsonOutput = argv.includes("--json");
const strict = argv.includes("--strict");
const rootArg = argv.find((value) => !value.startsWith("--")) ?? process.cwd();
const root = path.resolve(rootArg);
const skillRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ignoredDirectories = new Set([
  ".git", ".hg", ".svn", "node_modules", "dist", "build", "out", "coverage",
  ".next", ".vite", ".turbo", ".cache", ".agents", ".codex", "release", "releases",
]);
const findings = [];

if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error(`Project root is not a directory: ${root}`);
  process.exit(2);
}

const files = findFiles(root, (name) => /\.(?:cjs|mjs|js|jsx|ts|tsx|html)$/.test(name), 10)
  .map((file) => ({ file, text: safeRead(file) }))
  .filter(({ text }) => text !== undefined);
const allText = files.map(({ text }) => text).join("\n");

const lineRules = [
  ["node-integration", "FAIL", /nodeIntegration\s*:\s*true/g, "Renderer Node integration is enabled."],
  ["context-isolation", "FAIL", /contextIsolation\s*:\s*false/g, "Context isolation is disabled."],
  ["renderer-sandbox", "FAIL", /sandbox\s*:\s*false/g, "Renderer sandboxing is disabled."],
  ["web-security", "FAIL", /webSecurity\s*:\s*false/g, "Chromium web security is disabled."],
  ["insecure-content", "FAIL", /allowRunningInsecureContent\s*:\s*true/g, "Insecure content is allowed."],
  ["remote-module", "FAIL", /(?:@electron\/remote|enableRemoteModule\s*:\s*true)/g, "Deprecated or privileged remote access is enabled."],
  ["sync-ipc", "FAIL", /ipcRenderer\.sendSync\s*\(/g, "Synchronous renderer IPC blocks processes and should be removed."],
  ["raw-ipc-send", "FAIL", /\bsend\s*:\s*ipcRenderer\.send\b/g, "Raw ipcRenderer.send is exposed through a bridge."],
  ["raw-ipc-invoke", "FAIL", /\binvoke\s*:\s*ipcRenderer\.invoke\b/g, "Raw ipcRenderer.invoke is exposed through a bridge."],
  ["raw-ipc-on", "FAIL", /\bon\s*:\s*ipcRenderer\.on\b/g, "Raw ipcRenderer.on is exposed through a bridge."],
  ["generic-ipc-channel", "WARN", /\(\s*channel\s*(?::[^)=]+)?[,)]\s*=>\s*ipcRenderer\.(?:send|invoke|on)\s*\(\s*channel/g, "A renderer-controlled generic IPC channel is exposed."],
  ["webview-popups", "FAIL", /<webview\b[^>]*\ballowpopups\b/gi, "A webview allows popups."],
  ["unsafe-eval-csp", "FAIL", /(?:script-src|default-src)[^;"']*['"]unsafe-eval['"]/gi, "Content Security Policy allows unsafe-eval."],
  ["unsafe-inline-script", "WARN", /script-src[^;>]*['"]unsafe-inline['"]/gi, "Content Security Policy allows inline scripts."],
  ["http-remote-content", "WARN", /\bloadURL\s*\(\s*["']http:\/\/(?!127\.0\.0\.1|localhost)/g, "Remote content is loaded over insecure HTTP."],
  ["open-external", "WARN", /\bshell\.openExternal\s*\(/g, "Review external URL parsing and protocol/origin allowlisting."],
];

for (const { file, text } of files) {
  for (const [id, level, pattern, message] of lineRules) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) addFinding(id, level, file, lineAt(text, match.index ?? 0), message);
  }

  if (isRendererPath(file)) {
    for (const match of text.matchAll(/(?:from\s+|require\s*\(\s*)["'](electron(?:\/[^"']*)?|node:[^"']+|fs|path|child_process|worker_threads|net|tls)["']/g)) {
      addFinding("renderer-privileged-import", "FAIL", file, lineAt(text, match.index ?? 0), `Renderer imports privileged module '${match[1]}'.`);
    }
  }

  if (/\bnew\s+BrowserWindow\s*\(/.test(text)) {
    for (const [id, pattern, message] of [
      ["browserwindow-context-isolation", /contextIsolation\s*:\s*true/, "BrowserWindow does not explicitly enable contextIsolation."],
      ["browserwindow-node-integration", /nodeIntegration\s*:\s*false/, "BrowserWindow does not explicitly disable nodeIntegration."],
      ["browserwindow-sandbox", /sandbox\s*:\s*true/, "BrowserWindow does not explicitly enable renderer sandboxing."],
    ]) {
      if (!pattern.test(text)) addFinding(id, "WARN", file, firstLine(text, /\bnew\s+BrowserWindow\s*\(/), message);
    }
  }

  if (/\bipcMain\.(?:handle|on)\s*\(/.test(text) && !/senderFrame|validateSender|isTrustedSender|isTrustedRenderer|event\.sender|getURL\(\)/.test(text)) {
    addFinding("ipc-sender-validation", "WARN", file, firstLine(text, /\bipcMain\.(?:handle|on)\s*\(/), "IPC handlers are present but sender validation was not detected in this file.");
  }

  if (file.endsWith(".html") && /<script\b/i.test(text) && !/Content-Security-Policy|content-security-policy/i.test(text)) {
    addFinding("missing-csp", "WARN", file, 1, "HTML entrypoint has scripts but no Content Security Policy was detected.");
  }
}

const electronDetected = /["']electron(?:\/[^"']*)?["']|\bBrowserWindow\b|\bipcMain\b/.test(allText);
const browserWindowDetected = /\bnew\s+BrowserWindow\s*\(/.test(allText);

if (!electronDetected) addFinding("electron-not-detected", "UNKNOWN", undefined, undefined, "No Electron source signal was detected; verify the project root and generated-source exclusions.");
if (electronDetected && !browserWindowDetected) addFinding("browserwindow-not-detected", "UNKNOWN", undefined, undefined, "Electron was detected but no BrowserWindow construction was found; window configuration requires manual review.");
if (electronDetected && !/setWindowOpenHandler|will-navigate/.test(allText)) addFinding("navigation-restriction", "WARN", undefined, undefined, "Navigation/new-window restrictions were not detected.");
if (electronDetected && !/setPermissionRequestHandler|setPermissionCheckHandler/.test(allText)) addFinding("permission-policy", "WARN", undefined, undefined, "A session permission policy was not detected.");
if (electronDetected && !/Content-Security-Policy|content-security-policy/i.test(allText)) addFinding("project-csp", "WARN", undefined, undefined, "No Content Security Policy was detected in inspected sources.");
if (electronDetected && !/FuseV\dOptions|@electron\/fuses|plugin-fuses/.test(allText)) addFinding("electron-fuses", "WARN", undefined, undefined, "Electron fuse configuration was not detected; review production hardening.");

const counts = Object.fromEntries(["FAIL", "WARN", "UNKNOWN"].map((level) => [level, findings.filter((item) => item.level === level).length]));
const status = counts.FAIL > 0 ? "FAIL" : counts.WARN > 0 ? "WARN" : counts.UNKNOWN > 0 ? "UNKNOWN" : "PASS";
const report = { root, status, counts, inspectedFiles: files.length, findings };

if (jsonOutput) console.log(JSON.stringify(report, null, 2));
else printReport(report);

if (status === "FAIL" || (strict && status !== "PASS")) process.exit(1);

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

function safeRead(file) {
  try {
    const stats = fs.statSync(file);
    if (stats.size > 2_000_000) return undefined;
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function isRendererPath(file) {
  return /(?:^|[\\/])(?:renderer|renderers|ui|web)(?:[\\/])/.test(path.relative(root, file));
}

function lineAt(text, index) {
  return text.slice(0, index).split("\n").length;
}

function firstLine(text, pattern) {
  const match = pattern.exec(text);
  pattern.lastIndex = 0;
  return match ? lineAt(text, match.index) : 1;
}

function addFinding(id, level, file, line, message) {
  const relativeFile = file ? path.relative(root, file) : undefined;
  const key = `${id}:${level}:${relativeFile ?? ""}:${line ?? ""}:${message}`;
  if (findings.some((item) => item.key === key)) return;
  findings.push({ key, id, level, file: relativeFile, line, message });
}

function printReport(value) {
  console.log(`Electron security audit: ${value.status}`);
  console.log(`Root: ${value.root}`);
  console.log(`Inspected files: ${value.inspectedFiles}`);
  console.log(`Findings: ${value.counts.FAIL} fail, ${value.counts.WARN} warn, ${value.counts.UNKNOWN} unknown`);
  if (value.findings.length === 0) {
    console.log("No heuristic findings. This does not replace manual review.");
    return;
  }
  for (const finding of value.findings) {
    const location = finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""}` : "project";
    console.log(`[${finding.level}] ${finding.id} ${location} - ${finding.message}`);
  }
}

import os from "node:os";
import path from "node:path";

const allowedEnvironmentKeys = new Set([
  "PATH",
  "Path",
  "HOME",
  "USERPROFILE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "SystemRoot",
  "ComSpec",
  "APPDATA",
  "LOCALAPPDATA",
  "CODEX_HOME"
]);

export function safeRuntimeEnvironment(...overrides: Array<Record<string, string> | undefined>) {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value && allowedEnvironmentKeys.has(key)) environment[key] = value;
  }
  for (const override of overrides) Object.assign(environment, override ?? {});
  return withDesktopExecutablePath(environment);
}

function withDesktopExecutablePath(environment: Record<string, string>) {
  if (process.platform === "win32") return environment;

  const homeDirectory = os.homedir();
  const existingPath = environment.PATH ?? "";
  const commonExecutableDirectories = [
    path.join(homeDirectory, ".codex", "bin"),
    path.join(homeDirectory, ".local", "bin"),
    path.join(homeDirectory, ".npm-global", "bin"),
    path.join(homeDirectory, ".cargo", "bin"),
    ...(process.platform === "darwin" ? [
      path.join(homeDirectory, "Applications", "ChatGPT.app", "Contents", "Resources"),
      path.join(homeDirectory, "Applications", "Codex.app", "Contents", "Resources"),
      "/Applications/ChatGPT.app/Contents/Resources",
      "/Applications/Codex.app/Contents/Resources"
    ] : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin"
  ];
  environment.PATH = [...new Set([...existingPath.split(path.delimiter), ...commonExecutableDirectories].filter(Boolean))].join(path.delimiter);
  return environment;
}

const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { FusesPlugin } = require("@electron-forge/plugin-fuses");
const { FuseV1Options, FuseVersion } = require("@electron/fuses");

const appName = "Any Harness";
const executableName = appName;
const appId = "com.anyharness.desktop";
const projectRoot = __dirname;
const iconBasePath = path.join(projectRoot, "build", "icon");
const sqlJsWasmPath = path.join(projectRoot, "node_modules", "sql.js", "dist", "sql-wasm.wasm");
const runtimeWorkspacePackages = [
  "core",
  "node-schema",
  "workflow",
  "execution-engine",
  "sdk",
  "platform-node"
];

const notarizationCredentials = [
  process.env.APPLE_ID,
  process.env.APPLE_APP_SPECIFIC_PASSWORD,
  process.env.APPLE_TEAM_ID
];
const shouldNotarizeMac = notarizationCredentials.every(Boolean);
const shouldSignMac = process.env.MACOS_SIGN === "true" || shouldNotarizeMac;
const shouldSignWindows = Boolean(
  process.env.WINDOWS_CERTIFICATE_FILE ||
  process.env.WINDOWS_SIGN_HOOK_MODULE_PATH ||
  process.env.WINDOWS_SIGN_WITH_PARAMS
);

let buildPromise;

module.exports = {
  packagerConfig: {
    name: appName,
    executableName,
    appBundleId: appId,
    appCategoryType: "public.app-category.developer-tools",
    appCopyright: `Copyright © ${new Date().getFullYear()} Any Harness`,
    icon: iconBasePath,
    asar: true,
    prune: true,
    overwrite: true,
    junk: true,
    extraResource: [sqlJsWasmPath],
    ignore: [
      /^\/(?:\.github|\.harness|build|coverage|docs|scripts|src)(?:\/|$)/,
      /^\/packages\/pro(?:\/|$)/,
      /^\/packages\/oss(?:\/|$)/,
      /^\/apps\/(?:cli|mcp-server)(?:\/|$)/,
      /^\/apps\/desktop\/(?:src|tsconfig\.json)(?:\/|$)/,
      /^\/\.env(?:\.|$)/,
      /^\/\.(?:gitignore|workflow\.json)$/,
      /^\/(?:forge\.config\.cjs|tsconfig(?:\.[^/]+)?\.json|vite(?:\.[^/]+)?\.config\.ts|vitest(?:\.[^/]+)?\.config\.ts|\.nvmrc)$/,
      /^\/dist\/.*\.(?:map|test\.js|test\.d\.ts)$/,
      /^\/node_modules\/\.(?:package-lock\.json|vite)(?:\/|$)/,
      /^\/node_modules\/sql\.js\/dist\/.*\.wasm$/
    ],
    win32metadata: {
      CompanyName: "Any Harness",
      FileDescription: "Any Harness desktop workflow orchestrator",
      InternalName: executableName,
      OriginalFilename: `${executableName}.exe`,
      ProductName: appName,
      "requested-execution-level": "asInvoker"
    },
    ...(process.platform === "darwin" && shouldSignMac
      ? { osxSign: { continueOnError: false } }
      : {}),
    ...(shouldNotarizeMac
      ? {
          osxNotarize: {
            appleId: process.env.APPLE_ID,
            appleIdPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD,
            teamId: process.env.APPLE_TEAM_ID
          }
        }
      : {}),
    ...(shouldSignWindows ? { windowsSign: { continueOnError: false } } : {})
  },
  rebuildConfig: {},
  makers: [
    {
      name: "@electron-forge/maker-dmg",
      platforms: ["darwin"],
      config: (arch) => ({
        name: `any-harness-${require("./package.json").version}-mac-${arch}`,
        icon: `${iconBasePath}.icns`,
        overwrite: true,
        format: "UDZO"
      })
    },
    {
      name: "@electron-forge/maker-wix",
      platforms: ["win32"],
      config: {
        name: appName,
        shortName: "AnyHarness",
        description: "Local multi-agent workflow orchestrator desktop application.",
        manufacturer: "Any Harness",
        exe: `${executableName}.exe`,
        icon: `${iconBasePath}.ico`,
        appUserModelId: appId,
        upgradeCode: "55470E52-947D-4478-A0A8-685FF8F20BA7",
        arch: "x64",
        language: 1033,
        cultures: "en-us",
        defaultInstallMode: "perMachine",
        programFilesFolderName: appName,
        shortcutName: appName,
        ui: {
          chooseDirectory: true
        },
        features: false,
        ...(shouldSignWindows ? { windowsSign: {} } : {})
      }
    }
  ],
  plugins: [
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true
    })
  ],
  hooks: {
    generateAssets: async () => {
      buildPromise ??= runNpm(["run", "build"]);
      await buildPromise;
    },
    packageAfterPrune: async (_forgeConfig, buildPath) => {
      await materializeRuntimeWorkspacePackages(buildPath);
    },
    postPackage: async (_forgeConfig, packageResult) => {
      if (packageResult.platform !== "darwin" || shouldSignMac) return;
      for (const outputPath of packageResult.outputPaths) {
        const appPath = outputPath.endsWith(".app")
          ? outputPath
          : path.join(outputPath, `${appName}.app`);
        await runCommand("codesign", ["--force", "--deep", "--sign", "-", appPath]);
        await runCommand("codesign", ["--verify", "--deep", "--strict", appPath]);
      }
    }
  }
};

async function materializeRuntimeWorkspacePackages(buildPath) {
  const scopePath = path.join(buildPath, "node_modules", "@any-harness");
  await fs.mkdir(scopePath, { recursive: true });
  for (const packageName of runtimeWorkspacePackages) {
    const sourcePath = path.join(projectRoot, "packages", "oss", packageName);
    const targetPath = path.join(scopePath, packageName);
    await fs.rm(targetPath, { recursive: true, force: true });
    await fs.mkdir(targetPath, { recursive: true });
    await Promise.all([
      fs.copyFile(path.join(sourcePath, "package.json"), path.join(targetPath, "package.json")),
      fs.cp(path.join(sourcePath, "dist"), path.join(targetPath, "dist"), { recursive: true })
    ]);
  }
}

function runNpm(args) {
  const command = process.platform === "win32" ? "npm.cmd" : "npm";
  return runCommand(command, args);
}

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      env: process.env,
      shell: false,
      stdio: "inherit"
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited with status ${String(code)}`));
    });
  });
}

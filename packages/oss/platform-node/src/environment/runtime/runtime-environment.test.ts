import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { safeRuntimeEnvironment } from "./runtime-environment";

describe("safeRuntimeEnvironment", () => {
  it("adds desktop application locations to the executable path", () => {
    const environment = safeRuntimeEnvironment({ PATH: "/custom/bin" });
    const executableDirectories = (environment.PATH ?? "").split(path.delimiter);

    expect(executableDirectories).toContain("/custom/bin");
    if (process.platform !== "win32") {
      expect(executableDirectories).toContain(path.join(os.homedir(), ".codex", "bin"));
    }
    if (process.platform === "darwin") {
      expect(executableDirectories).toContain("/Applications/ChatGPT.app/Contents/Resources");
      expect(executableDirectories).toContain("/Applications/Codex.app/Contents/Resources");
    }
  });
});

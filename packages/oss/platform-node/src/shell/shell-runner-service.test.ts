import { describe, expect, it } from "vitest";
import { resolveShellInvocation } from "./shell-runner-service";

describe("resolveShellInvocation", () => {
  it("preserves direct argv execution by default", () => {
    expect(resolveShellInvocation({ command: "node", args: ["--version"] })).toEqual({
      command: "node",
      args: ["--version"]
    });
  });

  it("uses positional parameters when launching through bash", () => {
    expect(resolveShellInvocation({ command: "node", args: ["hello world"], shell: "bash" })).toMatchObject({
      args: ["-c", "exec \"$0\" \"$@\"", "node", "hello world"]
    });
  });

  it("quotes PowerShell command arguments as literals", () => {
    expect(resolveShellInvocation({ command: "Write-Output", args: ["it's safe"], shell: "powershell" }).args).toEqual([
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "& 'Write-Output' 'it''s safe'"
    ]);
  });
});

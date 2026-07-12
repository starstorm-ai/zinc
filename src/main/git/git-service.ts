import { spawn } from "node:child_process";
import path from "node:path";
import type { RepositoryInfo } from "../../shared/types";

export class GitService {
  async inspectRepository(repoPath: string): Promise<RepositoryInfo> {
    const gitRoot = (await git(["rev-parse", "--show-toplevel"], repoPath)).stdout.trim();
    const currentBranch = (await git(["branch", "--show-current"], repoPath)).stdout.trim() || "detached";
    const headSha = (await git(["rev-parse", "HEAD"], repoPath)).stdout.trim();
    const status = (await git(["status", "--porcelain"], repoPath)).stdout.trim();
    return {
      repoPath,
      gitRoot: path.normalize(gitRoot),
      currentBranch,
      headSha,
      isDirty: status.length > 0
    };
  }

  async getDiff(repoPath: string) {
    const [diff, nameStatus] = await Promise.all([
      git(["diff", "--", "."], repoPath),
      git(["status", "--porcelain"], repoPath)
    ]);
    return {
      diffText: diff.stdout,
      files: nameStatus.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => ({ status: line.slice(0, 2).trim() || "modified", path: line.slice(3).trim() }))
    };
  }
}

function git(args: string[], cwd: string): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd, shell: false });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (buffer: Buffer) => {
      stdout += buffer.toString();
    });
    child.stderr.on("data", (buffer: Buffer) => {
      stderr += buffer.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(stderr || `git ${args.join(" ")} failed`));
      else resolve({ stdout, stderr, code });
    });
  });
}

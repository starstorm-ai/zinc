import { spawn } from "node:child_process";
import fs from "node:fs/promises";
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

  async prepareRunWorkspace(input: {
    runId: string;
    repoPath: string;
    mode: "shared" | "isolatedPerRun" | "isolatedPerBranch";
    allowDirty?: boolean;
  }) {
    const repo = await this.inspectRepository(input.repoPath);
    if (input.mode === "shared") {
      return {
        runId: input.runId,
        mode: input.mode,
        baseRepoPath: repo.gitRoot,
        baseHeadSha: repo.headSha,
        rootPath: repo.gitRoot,
        worktrees: []
      };
    }
    const runRoot = path.join(repo.gitRoot, ".harness", "runs", input.runId);
    const worktreePath = path.join(runRoot, "run");
    const branchName = sanitizeBranchName(`harness/${input.runId}`);
    await fs.mkdir(runRoot, { recursive: true });
    await git(["worktree", "add", "-B", branchName, worktreePath, repo.headSha], repo.gitRoot);
    return {
      runId: input.runId,
      mode: input.mode,
      baseRepoPath: repo.gitRoot,
      baseHeadSha: repo.headSha,
      rootPath: runRoot,
      worktrees: [{ id: "run", path: worktreePath, branchName, baseSha: repo.headSha, owner: "run" as const }]
    };
  }

  async createCheckpoint(input: { runId: string; nodeId?: string; repoPath: string; label: string }) {
    const diff = await this.getDiff(input.repoPath);
    const checkpointDir = path.join(input.repoPath, ".harness", "checkpoints", input.runId);
    await fs.mkdir(checkpointDir, { recursive: true });
    const safeLabel = input.label.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80);
    const patchPath = path.join(checkpointDir, `${Date.now()}-${safeLabel}.patch`);
    await fs.writeFile(patchPath, diff.diffText, "utf8");
    return {
      id: path.basename(patchPath, ".patch"),
      label: input.label,
      path: patchPath,
      summary: diff.files,
      createdAt: new Date().toISOString()
    };
  }

  async exportPatch(input: { repoPath: string; outputPath: string }) {
    const diff = await this.getDiff(input.repoPath);
    await fs.mkdir(path.dirname(input.outputPath), { recursive: true });
    await fs.writeFile(input.outputPath, diff.diffText, "utf8");
    return { path: input.outputPath, files: diff.files };
  }

  async applyPatch(input: { repoPath: string; patchPath: string; check?: boolean }) {
    await git(["apply", input.check ? "--check" : "--whitespace=nowarn", input.patchPath], input.repoPath);
    return { applied: !input.check, patchPath: input.patchPath };
  }

  async mergeWorktree(input: { targetRepoPath: string; worktreePath: string; strategy?: "gitMerge" | "applyPatch" }) {
    if (input.strategy === "gitMerge") {
      const branch = (await git(["branch", "--show-current"], input.worktreePath)).stdout.trim();
      await git(["merge", "--no-ff", branch], input.targetRepoPath);
      return { strategy: "gitMerge", branch };
    }
    const patchPath = path.join(input.worktreePath, ".harness", "merge.patch");
    await this.exportPatch({ repoPath: input.worktreePath, outputPath: patchPath });
    await this.applyPatch({ repoPath: input.targetRepoPath, patchPath });
    return { strategy: "applyPatch", patchPath };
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

function sanitizeBranchName(value: string) {
  return value.replace(/[^a-zA-Z0-9/_-]+/g, "-").replace(/^\/+|\/+$/g, "");
}

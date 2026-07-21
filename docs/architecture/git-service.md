# Git Service 技术实现与代码设计

日期：2026-07-12

> 当前状态：实现保留，但暂未接入应用入口或 RunService。Workflow 运行不会创建 checkpoint、采集 Git diff、准备 worktree 或自动合并；`workspaceMode` 暂不产生 Git 行为。

## 1. 职责边界

Git Service 负责所有仓库、工作区、worktree、diff、checkpoint、patch、merge 相关操作。

它的核心职责：

- 校验 repo path。
- 创建 run workspace。
- 为并行分支创建隔离 worktree。
- 生成 diff、文件变更列表、patch artifact。
- 创建 checkpoint。
- 应用或导出 patch。
- 清理 run workspace。

明确不做：

- 不执行 workflow 节点。
- 不启动 agent runtime 或 agent server。
- 不判断 workflow 分支。
- 不保存 run 状态。
- 不决定用户是否接受某个 diff。

Run Service 调用 Git Service，并负责把返回结果写入 run events。

## 2. 工作区策略

支持三种模式：

```ts
type WorkspaceMode = "shared" | "isolatedPerRun" | "isolatedPerBranch";
```

MVP 默认：

- `isolatedPerRun`：每次 run 一个 worktree。
- 并行实现类工作流使用 `isolatedPerBranch`。

不建议默认 shared，因为多个 agent 并发写同一目录容易互相覆盖。

## 3. 核心接口

```ts
interface GitService {
  inspectRepository(repoPath: string): Promise<RepositoryInfo>;

  prepareRunWorkspace(input: PrepareRunWorkspaceInput): Promise<RunWorkspace>;
  prepareNodeWorkspace(input: PrepareNodeWorkspaceInput): Promise<NodeWorkspace>;

  createCheckpoint(input: CreateCheckpointInput): Promise<GitCheckpoint>;
  getDiff(input: GetDiffInput): Promise<GitDiffResult>;
  listChangedFiles(input: ListChangedFilesInput): Promise<ChangedFile[]>;

  exportPatch(input: ExportPatchInput): Promise<PatchArtifact>;
  applyPatch(input: ApplyPatchInput): Promise<ApplyPatchResult>;
  mergeWorktree(input: MergeWorktreeInput): Promise<MergeResult>;

  cleanupRunWorkspace(input: CleanupRunWorkspaceInput): Promise<void>;
}
```

## 4. 数据模型

```ts
interface RepositoryInfo {
  repoPath: string;
  gitRoot: string;
  currentBranch: string;
  headSha: string;
  isDirty: boolean;
  remotes: GitRemote[];
}

interface RunWorkspace {
  runId: string;
  mode: WorkspaceMode;
  baseRepoPath: string;
  baseHeadSha: string;
  rootPath: string;
  worktrees: WorktreeInfo[];
}

interface NodeWorkspace {
  runId: string;
  nodeId: string;
  branchId?: string;
  cwd: string;
  worktreePath: string;
  baseHeadSha: string;
}

interface WorktreeInfo {
  id: string;
  path: string;
  branchName: string;
  baseSha: string;
  owner: "run" | "branch" | "node";
}

interface GitCheckpoint {
  id: string;
  label: string;
  worktreePath: string;
  headSha: string;
  diffSummary: DiffSummary;
  createdAt: string;
}
```

## 5. Worktree 路径规则

建议统一放在仓库内被 gitignore 的目录或 app data 下。

```txt
.harness/
  runs/
    {runId}/
      run/
      branches/
        {branchId}/
```

如果目标 repo 不允许写 `.harness`，可落到 app data：

```txt
%LOCALAPPDATA%/AnyHarness/runs/{repoHash}/{runId}/
```

Git Service 必须保证清理操作只发生在它创建的 workspace root 内。

## 6. 创建 Run Workspace

流程：

1. `git rev-parse --show-toplevel` 校验 repo。
2. 读取当前 branch 和 `HEAD`。
3. 如果 repo dirty，根据策略处理：
   - `allowDirty: false`：拒绝。
   - `snapshotDirty: true`：生成 pre-run patch artifact。
   - `allowDirty: true`：继续但记录 warning。
4. 创建 worktree branch。
5. 返回 workspace 信息。

分支命名：

```txt
harness/{runId}
harness/{runId}/{branchId}
```

## 7. Checkpoint 设计

Checkpoint 不一定要创建真实 commit。MVP 建议两种策略：

```ts
type CheckpointMode = "patch" | "commit";
```

`patch`：

- 生成 `git diff` 文件。
- 对用户仓库侵入最小。
- 适合默认。

`commit`：

- 创建临时 commit。
- 方便后续 merge/cherry-pick。
- 需要清楚标记，并避免污染用户历史。

推荐默认 patch，只有用户启用时使用 commit。

## 8. Diff 与 Artifact

```ts
interface GitDiffResult {
  baseSha: string;
  headSha: string;
  diffText: string;
  summary: DiffSummary;
  files: ChangedFile[];
}

interface ChangedFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed" | "copied" | "untracked";
  additions?: number;
  deletions?: number;
  oldPath?: string;
}
```

Artifact 类型：

- `diff.patch`
- `changed-files.json`
- `checkpoint.json`
- `merge-report.md`
- `agent-report.json`
- `verification-report.json`

## 9. Merge 策略

```ts
type MergeStrategy =
  | "manualPatch"
  | "gitMerge"
  | "cherryPick"
  | "applyPatch";
```

MVP 推荐：

- 默认 `manualPatch` 或 `applyPatch` 到用户指定目标。
- 并行 agent 结果先导出 patch，再由用户选择应用。
- 不自动 merge 到主工作区，除非用户确认。

冲突处理：

- 返回 conflict files。
- 不自动解决冲突。
- 可交给后续 Agent Node 修复，但必须由 Run Service 创建新的节点执行。

## 10. 命令执行安全

Git Service 应使用参数数组调用 git，不拼接 shell 字符串。

需要强校验：

- `repoPath` 必须存在。
- `worktreePath` 必须位于 Git Service 创建的 run root 内。
- cleanup 前必须校验 path ownership。
- 禁止对未知路径执行 recursive delete。
- 删除 worktree 前先 `git worktree list --porcelain` 确认。

## 11. 目录结构建议

```txt
src/main/git/
  git-service.ts
  git-repository.ts
  git-command-runner.ts
  workspace-manager.ts
  diff-service.ts
  patch-service.ts
  checkpoint-service.ts
  path-ownership.ts
```

## 12. 与其他模块的契约

对 Run Service：

- Run Service 传入 repoPath/runId/nodeId/branchId。
- Git Service 返回 cwd/worktree/diff/artifact metadata。
- Run Service 负责把这些信息写入 run events。
- Git Service 只提供 diff/patch/checkpoint 证据，不根据 agent 自报决定是否合并。

对 Agent Runtime Service：

- 无直接依赖。
- Git Service 不知道哪个 agent 会使用 worktree。

对 Runtime MCP：

- 无直接依赖。
- Runtime MCP 可以把 execution workspace 内的 artifact 文件路径上报给 Agent Runtime/Run Service，Run Service 再决定是否调用 Git Service 归档或比较。

对 Workflow Service：

- 无直接依赖。
- Workflow DSL 的 workspaceMode 由 Run Service 解释后传给 Git Service。

## 13. 测试策略

单元测试：

- path ownership。
- branch name sanitizer。
- diff parser。
- changed files parser。

集成测试：

- 临时 git repo 初始化。
- prepareRunWorkspace。
- prepare isolated branch workspace。
- 修改文件后 getDiff。
- exportPatch/applyPatch。
- cleanup 只删除 owned path。

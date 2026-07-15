# Any Harness Electron Prototype MVP

日期：2026-07-12

## 可运行范围

当前原型实现了一个本地 Electron + React + TypeScript 桌面闭环：

- Workflow draft 保存、校验、发布 immutable version。
- Run Service 基于发布版本创建 run，写入 run/node/event 记录。
- Graph Scheduler 执行 Start、Agent、Verify/Shell、Approval、Report 节点。
- Fake Agent 无需 Codex/Claude/OpenCode 也能演示 Harness 自报、stdout 流和验证节点。
- Agent Profile 检测 Codex、Claude Code、OpenCode、Fake Agent。
- Git Service 检测 repo、dirty 状态，并在节点后生成 diff event。
- Agent Report CLI，也就是当前 `harness` 命令，支持 `context`、`done`、`report`、`metric`、`issue`、`artifact`，写入 `events.ndjson`。
- UI 包含工作流画布、节点配置、运行中心、终端输出、事件 Inspector 和人工审批。

## 本地启动

```bash
npm install
npm run dev
```

## 演示路径

1. 打开 Any Harness。
2. 使用内置 `Test Fix Loop Demo`。
3. 检查 Task 与 Repo 输入。
4. 点击校验、保存、发布。
5. 点击 Run。
6. 观察 Fake Agent stdout、Verify 节点执行 `node --version`。
7. Run 在 Human Approval 节点进入 waiting。
8. 在 Inspector 点击 Approve。
9. Report 节点生成 Markdown artifact，run 结束为 succeeded。

## 已保留但仍需产品化的能力

- SQLite/Drizzle 持久层：当前用 Electron userData 下 JSON store 保持接口形状。
- React Flow 画布：当前用轻量自绘节点展示运行状态。
- Worktree 隔离：Git Service 已有边界，当前原型先使用 shared workspace 演示。
- Retry、resume from failed node、parallel/join/loop 的完整控制流：类型和节点已保留，调度器先覆盖主演示闭环。
- 真实 Codex/Claude/OpenCode 执行：profile 和命令构建已接入，外部认证和 CLI 行为由本机环境决定。

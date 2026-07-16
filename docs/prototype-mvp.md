# Any Harness Electron Prototype MVP

日期：2026-07-12

## 可运行范围

当前原型实现了一个本地 Electron + React + TypeScript 桌面闭环：

- Workflow draft 保存、校验、发布 immutable version。
- Run Service 基于发布版本创建 run，写入 run/node/event 记录。
- Token Scheduler 执行 Start、Agent、Verify/Shell、If、Parallel、Join、Loop、Approval、Report 节点。
- Codex App Server 可以执行真实 Agent message/tool/MCP，并把结果推进到下游节点。
- Fake connector 仅作为测试和未来 connector 扩展参考保留，不再向生产 Store 或 UI 注入 fake profile。
- Git Service 检测 repo、dirty 状态，并在节点后生成 diff event。
- 旧 `harness` report file 与 Agent Report CLI 已删除；Agent 使用 execution-scoped Runtime MCP 提交 structured result，不做兼容。见 `architecture/runtime-mcp-result.md`。
- UI 包含工作流画布、节点配置、运行中心、终端输出、事件 Inspector 和人工审批。

## 本地启动

```bash
npm install
npm run dev
```

## 运行路径

1. 打开 Any Harness。
2. 新建 workflow 并添加 Agent/Shell 或控制节点。
3. 选择真实 Agent profile，填写 Task，并通过 Repo path 旁的目录按钮选择项目地址。
4. 点击校验、保存、发布。
5. 点击 Run；选择 Agent 节点可查看 Input、Agent message/tool/MCP，选择 Shell 节点可查看 stdout/stderr。
6. 若流程包含 Approval，在 Inspector 中提交决定后继续运行。

## 已保留但仍需产品化的能力

- SQLite/Drizzle 持久层：当前使用 Electron userData 下的 SQLite store，runtime schema version 为 `2`。
- React Flow 画布：当前用轻量自绘节点展示运行状态。
- Worktree 隔离：Git Service 已有边界，当前原型先使用 shared workspace 演示。
- 多进程 scheduler lease、branch worktree reconcile 和完整 scope-aware template resolver。
- Claude/OpenCode connector；当前仅 Codex App Server 与 fake connector，架构保留扩展点。

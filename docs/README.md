# Any Harness 文档

本文档目录描述当前产品方向、功能路线图、Monorepo 架构、公共契约和维护方式。架构文档以当前代码为基线；尚未实现的能力必须明确标记为 **目标设计**，并根据性质记录在产品 [`roadmap.md`](roadmap.md) 或 [`engineering-backlog.md`](engineering-backlog.md)，不能写成现有行为。

## 从哪里开始

| 读者 | 推荐入口 |
|---|---|
| 第一次了解项目 | [`product-requirements.md`](product-requirements.md) → [`roadmap.md`](roadmap.md) |
| 查看功能计划和商业版本 | [`roadmap.md`](roadmap.md) |
| 集成 OSS 能力 | [`architecture/sdk.md`](architecture/sdk.md) → [`architecture/platform-node.md`](architecture/platform-node.md) |
| 扩展节点或 Workflow | [`architecture/node-schema.md`](architecture/node-schema.md) → [`architecture/workflow.md`](architecture/workflow.md) |
| 修改执行逻辑 | [`architecture/execution-engine.md`](architecture/execution-engine.md) → [`architecture/dataflow.md`](architecture/dataflow.md) |
| 修改 Agent Runtime | [`architecture/agent-runtime.md`](architecture/agent-runtime.md) → [`architecture/runtime-mcp.md`](architecture/runtime-mcp.md) |
| 修改桌面端 | [`architecture/desktop.md`](architecture/desktop.md) → [`architecture/desktop-ui.md`](architecture/desktop-ui.md) |
| 查看内部工程事项 | [`engineering-backlog.md`](engineering-backlog.md) |

## 文档结构

```text
docs/
├── README.md                    # 文档入口和治理规则
├── product-requirements.md      # 产品定位、用户、场景和商业边界
├── roadmap.md                   # 用户可感知的功能路线图
├── engineering-backlog.md       # 跨包工程能力与可靠性待办
├── architecture/
│   ├── overview.md              # Monorepo、依赖方向和开源/闭源边界
│   ├── core.md
│   ├── node-schema.md
│   ├── workflow.md
│   ├── execution-engine.md
│   ├── sdk.md
│   ├── platform-node.md
│   ├── testing.md
│   ├── desktop.md
│   ├── cli.md
│   ├── mcp-server.md
│   ├── workflow-pro.md
│   ├── execution-engine-pro.md
│   ├── entitlements.md
│   ├── dataflow.md              # Workflow 到 Execution 的端到端语义
│   ├── agent-runtime.md
│   ├── runtime-mcp.md
│   └── desktop-ui.md
└── guides/
    ├── expressions.md           # Workflow 作者参考
    └── packaging.md             # Electron 构建与发布
```

## 文档权威顺序

发生冲突时按以下顺序判断：

1. 公开 TypeScript 类型、package exports 和自动化测试。
2. 对应包的架构文档。
3. [`architecture/overview.md`](architecture/overview.md) 中的跨包规则。
4. 产品需求、功能路线图和工程待办。

代码已经改变但文档尚未同步时，代码是当前事实；同一变更必须补齐文档后才能视为完成。

## 状态约定

- **已实现**：存在生产代码，并有与风险相称的自动化验证。
- **基线已实现**：最小闭环可运行，文档中列出的增强项可能仍在路线图。
- **Placeholder**：包和 exports 存在，但调用时明确报告未实现。
- **目标设计**：用于约束未来实现，不代表当前可用。

## 维护规则

- 不保存旧架构快照；历史通过 Git 查看。
- 不创建 `deprecated`、`refactor`、`v2-final` 一类长期并存目录。
- 一项事实只保留一个主文档，其他位置使用链接，不复制完整定义。
- 包职责写在同名架构文档；端到端行为写在专题文档。
- 用户价值、交付阶段和商业版本写入功能路线图；SPI、可靠性、兼容性和发布事项写入工程待办。
- 文档中的代码路径必须指向当前 Monorepo 路径。
- OSS 与 Pro 的边界必须同时反映在依赖图、package manifest、测试和发布检查中。

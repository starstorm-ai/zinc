# Deprecated Architecture Documents

本目录保存 DSL `0.2` 及更早实现的架构记录，仅用于迁移、审计和理解当前尚未替换的代码。

新的 Workflow 编排、Node Schema、Token、Binding、State Snapshot、执行与恢复设计统一以 [`workflow-dataflow.md`](../workflow-dataflow.md) 为准。

目录内容：

- [`workflow-service.md`](workflow-service.md)：旧 Workflow Service 与 DSL `0.2`。
- [`run-service.md`](run-service.md)：旧 Run Service 调度模型。
- [`node-execution.md`](node-execution.md)：旧 Node Executor 代码组织。
- [`node-schemas.md`](node-schemas.md)：旧 Agent/Shell 节点字段。
- [`state-machine.md`](state-machine.md)：旧 Run/Node transition table 设计。
- [`control-flow-orchestration.md`](control-flow-orchestration.md)：旧 token/scope 控制流实现。

这些文档不得作为 `0.3` 新功能的设计依据。仍然有效的 Runtime MCP 和 Agent connector 设计保留在上级目录，并在各自文档中说明与 `0.3` 的边界。

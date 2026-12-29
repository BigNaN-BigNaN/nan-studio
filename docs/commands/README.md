# 指令参考

从你拥有的权限和希望得到的结果出发查找。所有示例都使用本机服务，省略授权时只能查看摘要。

| 要查的内容 | 清单 | 数据来源 |
| --- | --- | --- |
| CLI 与 MCP 名称、字段类型、工具包组合 | [工具目录](tools.md) | [业务操作](../../packages/protocol/src/operations/index.ts)与[参数结构](../../packages/protocol/src/operations/schema.ts) |
| 领域命令从哪里进入，客户端方法归谁维护 | [命令与方法](routes.md) | [命令归属](../../packages/protocol/src/operations/commands.ts)和[客户端归属](../../packages/client/src/operations/operation-modules.ts) |
| 内置助理能提什么，哪些操作需要管理身份 | [提案与操作员](roles.md) | [提案字段](../../packages/protocol/src/operations/assistant.ts)和[操作员清单](../../apps/cli/src/commands/operations/actions.ts) |
| 返回结果、并发冲突、重试和人工确认 | [调用约定](contracts.md) | [操作服务](../../packages/server/src/operations/service.ts)与[回执](../../packages/server/src/operations/receipts.ts) |

## 用哪一层名称

- 脚本使用点分名称，例如 `plan.node.add`。MCP 使用 `nan_plan_node_add`。以工具发现结果为准。
- 一个批次可同时含多个操作。例如添加工作、选择流程和追加引用按顺序计算，整批应用时以规划版本为准。
- 领域命令是业务裁决的输入。工作区配置、素材和画布有独立存储，有的工具只查询数据。工具与领域命令的数量不能相加。
- 审批或合入使用具名请求，操作员在独立环境核对。查看工具目录、接收模型建议都不会产生批准凭据。

跟着[无网页使用手册](../guides/headless.md)完成一次建图。维护者参阅[指令扩展流程](../engineering/add-operation.md)。

# 共享协议

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

[公共导出](src/index.ts)供浏览器、客户端、服务、核心和引擎共同使用。保持零内部依赖，不读取系统环境。

| 位置 | 职责 |
| --- | --- |
| [src/client.ts](src/client.ts) | 领域命令与客户端契约 |
| [src/operations/index.ts](src/operations/index.ts) | 工具包、授权和操作目录 |
| [src/operations/commands.ts](src/operations/commands.ts) | 命令归属与入口 |
| [src/operations/graph.ts](src/operations/graph.ts) | 图编辑变更类型和可组成批次的操作 |
| [src/operations/schema.ts](src/operations/schema.ts) | 工具参数、事件写入字段和发现格式 |
| [src/operations/assistant.ts](src/operations/assistant.ts) | 助理提案字段 |
| [src/operations/review.ts](src/operations/review.ts) | 独立人工请求与映射 |

命令表由源码生成，参阅[新增操作](../../docs/engineering/add-operation.md)。修改协议前检查[兼容要求](../../docs/engineering/delivery.md)。

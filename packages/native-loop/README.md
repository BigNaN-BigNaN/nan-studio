# 原生工具循环

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

独立于内部业务包。通过传入的模型和工具接口推进消息循环。

| 位置 | 职责 |
| --- | --- |
| [src/types.ts](src/types.ts) | 数据与端口类型 |
| [src/loop.ts](src/loop.ts) | 消息迭代、停止和工具结果 |
| [src/provider.ts](src/provider.ts) | 模型适配 |
| [src/tools.ts](src/tools.ts) | 工具处理 |
| [src/loop.spec.test.ts](src/loop.spec.test.ts) | 循环测试 |

自动化回归使用模拟响应。项目侧的模型接入由[运行时](../runtime/README.md)负责。

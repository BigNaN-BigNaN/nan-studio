# 运行时适配

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

负责把引擎端口接到实际运行环境。工作区配置与通道数据分离。

| 位置 | 职责 |
| --- | --- |
| [src/channels/](src/channels/) | 通道目录和启动约束 |
| [src/store/](src/store/) | 事件库、回执、文件与画布持久化 |
| [src/config/](src/config/) | 配置解析、版本迁移和监视 |
| [src/assets/prompts/](src/assets/prompts/) | 提示词组装和回归 |
| [src/assets/mcp/](src/assets/mcp/) | 项目使用的外部 MCP 连接 |
| [src/assistant/](src/assistant/) | 规划助理提案解析与校验 |
| [src/engines/](src/engines/) | 模型引擎适配 |
| [src/workspace/](src/workspace/) | Git 与工作区操作 |
| [resources/builtin/](resources/builtin/) | 随产品分发的内置资产 |

运行时的 MCP 配置与 [CLI 对外提供的工具服务](../../apps/cli/src/mcp/stdio.ts)方向不同。测试使用临时目录、替身和已记录样本。

# 命令行与 MCP

[代码地图](../../docs/engineering/repository.md) · [分层与依赖](../../docs/architecture/01-system-architecture.md)

[程序入口](src/main.ts)处理通道与退出， [命令路由](src/commands/index.ts)选择具名命令。CLI 处理参数与输出，业务合法性由服务和领域层裁决。

| 位置 | 职责 |
| --- | --- |
| [src/commands/operations/](src/commands/operations/) | 工具目录、受限调用、操作员动作和独立复核 |
| [src/mcp/stdio.ts](src/mcp/stdio.ts) | 逐行传输、工具发现与返回封装 |
| [src/commands/execution/](src/commands/execution/) | 规划、会话与工作入口 |
| [src/commands/workspace/](src/commands/workspace/) | 工作区、配置与资源锁 |
| [src/commands/system/](src/commands/system/) | 服务启停、管理、引擎和联邦 |
| [src/commands/examples/](src/commands/examples/) | 演示与本仓库自举 |
| [src/commands/update/](src/commands/update/) | 发布版本查询与生产更新 |

通过[发布入口黑盒测试](../../tests/e2e/operations/cli.e2e.test.ts)核对输出与权限。修改操作员动作后重新生成[角色清单](../../docs/commands/roles.md)。

# NaN Studio 文档

[使用手册](manual/README.md) · [产品与核心概念](product/README.md) · [使用指南](guides/README.md) · [指令参考](commands/README.md) · [架构](architecture/README.md) · [工程开发](engineering/README.md) · [运维](operations/README.md)

## 按目标阅读

| 你想完成的事 | 建议路径 |
| --- | --- |
| 第一次使用，在项目里完成一项工作 | [启动与登记](operations/setup.md) → [Web 工作台](guides/web.md) |
| 把现有流程交给外部程序 | [两节点示例](guides/headless.md) → [工具与参数](commands/tools.md) → [回执与错误](commands/contracts.md) |
| 把规划交给助理拆解 | [讨论、提案与执行](guides/assistant.md) → [提案参数](commands/roles.md) |
| 理解多个入口如何修改同一个对象 | [指令调用链](architecture/10-operations.md) → [事件与副作用](architecture/02-domain-and-event-sourcing.md) |
| 增加一种业务操作 | [代码地图](engineering/repository.md) → [扩展步骤](engineering/add-operation.md) → [测试与验收](engineering/testing.md) |
| 维护已有安装 | [故障排查](operations/troubleshooting.md) · [数据恢复](operations/data-recovery.md) · [发布](operations/release.md) |

## 行为契约

产品行为和已知偏差以各篇的场景表及文末账本为准。测试编号跨文件保持稳定，源码与用例的对应关系由[影响映射](../tests/impact-map.json)维护。

| 范围 | 查什么 |
| --- | --- |
| [01 工作区与资产](./specs/01-workspace-and-assets.md) | 仓库登记、三层配置、资源锁与外部同步 |
| [02 智能体与对话](./specs/02-agents-and-chat.md) | 引擎、模型、中止、授权与对话历史 |
| [03 流程与工作](./specs/03-flow-and-work.md) | 编排、交付、门禁、重试与重跑 |
| [04 规划与画布](./specs/04-plan-and-canvas.md) | 拓扑、素材、接力、分享和画布交互 |
| [05 工程与合入](./specs/05-git-isolation-and-landing.md) | 工作树、同步、冲突与清理 |
| [06 Web 与访问控制](./specs/06-web-shell-and-auth.md) | 导航、登录、重连和跨端同步 |
| [07 通道与发布](./specs/07-channels-and-release.md) | 服务启停、版本与发布边界 |
| [08 联邦与远程](./specs/08-federation-and-remote.md) | 默认单机边界与可选联邦能力 |
| [09 外部指令与操作授权](./specs/09-external-operations.md) | 工具发现、批量编辑、人工确认和回执 |
| [10 规划助理与提案](./specs/10-assistant.md) | 讨论范围、提议、草稿与中止 |
| [11 许愿池](./specs/11-wishing-well.md) | 自治调度、团队、预算、观察与交付 |

## 维护与历史

修改行为时，按[契约写作与检查规则](engineering/specs.md)更新需求和测试。指令表从源码生成。历史依据见[决策记录](adr/README.md)、[协议变更](changelog/protocol.md)和[改造前审查](archive/headless-audit.md)。本次目录迁移见[新旧路径对照](engineering/migration.md)。

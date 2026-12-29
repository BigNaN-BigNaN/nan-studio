# 目录迁移对照

本次整理沿用原来的包边界、四类事件流、发布入口、工具名称和协议版本。已有脚本若直接使用仓库内部路径，请按下表更新。公开包导入路径不变。

工具发现结果按业务模块重新排列。已有调用方应按工具名查找，避免依赖列表位置。名称、字段和所需工具包见[自动生成的清单](../commands/tools.md)。工作区配置和已有规划无需随目录调整迁移。

## 源码与测试

| 旧位置 | 现在的位置 |
| --- | --- |
| 协议中的综合扩展文件与图操作清单 | [业务目录](../../packages/protocol/src/operations/)内分到 planning、execution、workspace、canvas 和 graph，命令归属单独放在 commands |
| 服务中的扩展分支和综合处理函数 | [操作服务](../../packages/server/src/operations/)按授权、事件流、资源处理、回执和人工请求拆开 |
| 引擎根下的规划、交付、锁和流工具 | [引擎](../../packages/engine/src/)下的 plan、work、locks、streams |
| 核心层的助理引擎决策与注意事项 | [assistant](../../packages/core/src/assistant/) 与 [plan](../../packages/core/src/plan/) |
| 运行时资产的提示词与外部工具配置 | [prompts](../../packages/runtime/src/assets/prompts/) 和 [mcp](../../packages/runtime/src/assets/mcp/) |
| 客户端方法归属 | [client/src/operations](../../packages/client/src/operations/) |
| 命令行命令混放 | [commands](../../apps/cli/src/commands/)下的 operations、execution、workspace、system、examples 和 update |
| 画布组件与视图混放 | [Web 包说明](../../apps/web/README.md)中的职责目录 |
| 根层端到端测试 | [测试目录](../../tests/README.md)中的 operations、server、system 和 web。开发浏览器工具测试保留在根层 |

## 文档

| 原位置或编号 | 当前位置 |
| --- | --- |
| Web 使用说明与无网页手册 | [使用指南](../guides/README.md) |
| 工程目录中的架构专题 | [架构目录](../architecture/README.md) |
| 改造前的第十篇审查、分包提案草案 | [历史审查](../archive/headless-audit.md)和[原始设计](../archive/command-design.md) |
| 工程规范 14、15、23 | [测试](testing.md)、[编码](standards.md)、[交付](delivery.md) |
| 自举、编排接力、现场复现 | [自举](dogfood-self-host.md)、[接力](relay.md)、[复现](plan-repro.md) |
| 维护手册、决策、协议记录 | [运维](../operations/README.md)、[决策](../adr/README.md)、[协议](../changelog/protocol.md) |
| 工作区、规划、通道篇中的外部指令场景 | [第 09 篇](../specs/09-external-operations.md)，保留 CMD 编号 |
| 规划篇中的助理会话场景 | [第 10 篇](../specs/10-assistant.md)，保留 PLAN-A 编号与偏差账本 |

如需追溯单个文件的历史，可用 Git 的重命名跟踪查看移动前的内容。综合文件拆分时应结合本次变更前后的目录对照。

# 代码地图

顶层目录按运行边界组织，包内按业务职责组织。公开包名、入口和编译依赖见[系统分层](../architecture/01-system-architecture.md)。测试尽量靠近被测代码，涉及打包后多端协作的验证放在 [tests](../../tests/README.md)。

## 从调用入口往下查

| 路径 | 负责什么 | 修改时先看 |
| --- | --- | --- |
| [apps/web](../../apps/web/README.md) | 展示、输入和交互状态 | 视图、画布组件、服务返回值 |
| [apps/cli](../../apps/cli/README.md) | 参数、连接、输出、MCP 标准流 | 常规命令、外部工具与操作员入口 |
| [packages/client](../../packages/client/README.md) | 远程调用、连接与订阅 | 远程方法及归属表 |
| [packages/protocol](../../packages/protocol/README.md) | 命令、事件、共享类型和目录 | 业务定义、权限与输入约定 |
| [packages/server](../../packages/server/README.md) | 鉴权、HTTP、订阅和受限操作 | 请求范围与服务路由 |
| [packages/engine](../../packages/engine/README.md) | 队列、编排和端口 | 图批次、上下文、派发顺序 |
| [packages/core](../../packages/core/README.md) | 纯业务裁决 | 领域前置条件、事件及投影 |
| [packages/runtime](../../packages/runtime/README.md) | 数据库、文件、执行器与工作区集成 | 存储、引擎适配、助理规划 |
| [packages/sys-ops](../../packages/sys-ops/README.md) | 进程与 Git 原语 | 平台差异、失败与清理 |
| [packages/native-loop](../../packages/native-loop/README.md) | 独立的模型工具循环 | 消息、工具执行、终止条件 |

## 跨包追踪示例

| 目标 | 入口 | 后续验证 |
| --- | --- | --- |
| 给批量图编辑增加一步 | [图操作](../../packages/protocol/src/operations/graph.ts) → [输入](../../packages/server/src/operations/input.ts) → [引擎准备](../../packages/engine/src/operations/graph.ts) → [共享计算](../../packages/core/src/plan/graph.ts) | [服务回归](../../packages/server/src/operations/service.test.ts)和[CLI 黑盒](../../tests/e2e/operations/cli.e2e.test.ts) |
| 调整 Web 与 CLI 的自举示例 | [画布入口](../../apps/web/src/studio/dogfoodTemplates.ts)和[命令行入口](../../apps/cli/src/commands/examples/dogfood.ts) → [共享模板与写入](../../packages/client/src/operations/self-host.ts) | [并发与失败处理](../../packages/client/src/operations/self-host.test.ts)、[命令行自举](../../tests/e2e/system/dogfood.e2e.test.ts)和[画布重试](../../tests/e2e/web/canvas-and-review.e2e.test.ts) |
| 让助理能提出该变更 | [词汇](../../packages/protocol/src/operations/assistant.ts) → [解析](../../packages/runtime/src/assistant/graph-operations.ts) → [提案校验](../../packages/core/src/plan/proposal-validation.ts) | [助理测试](../../packages/runtime/src/assistant/planner.spec.test.ts) |
| 核对一个操作是否需要人工确认 | [命令路由](../../packages/protocol/src/operations/commands.ts) → [人工请求](../../packages/server/src/operations/review.ts) → [独立命令](../../apps/cli/src/commands/operations/operator.ts) | [权限组合](../../packages/protocol/src/operations/catalog.test.ts)与请求状态 |

## 配套目录

- [项目自举](../../.ns/README.md)维护本仓库的智能体、流程和资产。内置默认值与用户项目配置分开管理。
- [scripts](../../scripts/)维护构建、检查、测试选择和发布。文档生成器位于 [scripts/docs](../../scripts/docs/catalog.ts)。
- [cmd](../../cmd/)是本地命令包装。自动化使用测试沙箱，涉及浏览器只在独立无头上下文验证。
- [pages](../../pages/)提供公开网站和用户手册。仓库中的工程说明由 [docs](../README.md) 维护。
- 构建产物、临时报告、测试工作区和机器专用配置不属于源码。

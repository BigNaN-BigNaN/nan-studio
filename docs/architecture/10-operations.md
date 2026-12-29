# 指令、授权与助理

[系统分层](01-system-architecture.md) · [命令映射](../commands/routes.md) · [设计决策](../adr/0002-command-modules.md)

## 实际调用路径

```mermaid
flowchart TD
  CLI[CLI op] --> Session[受限工具会话]
  MCP[MCP stdio] --> Session
  Session --> Guard[权限、目标与输入校验]
  Guard --> Stream[事件写入与图批次]
  Guard --> Resources[查询、资产、素材、画布、锁]
  Guard --> Request[登记人工请求]
  Review[操作员核对] --> Request
  Request -->|批准且复核通过| Host
  Stream --> Host[引擎与队列]
  Web[Web 与已有 CLI] --> Client[远程客户端]
  Operator[操作员命令] --> Client
  Client --> API[HTTP 与订阅]
  API --> Host
  API --> Storage[专用服务与存储]
  Resources --> Storage
  Host --> Core[领域裁决]
  Core --> Events[事件与投影]
  Events --> Effects[执行与后续信号]
  Effects --> Planner[助理规划器]
  Planner -->|校验提案| Host
```

Web 和既有命令可通过远程客户端调用原来的命令、查询、订阅和专用接口。外部工具在此基础上增加了工作区授权和参数限制。只有经过相应入口的写入才具备该入口的重试语义。

## 一次请求的检查顺序

1. [协议目录](../../packages/protocol/src/operations/index.ts)将业务名称、参数、主工具包与附加授权组合起来。CLI 和 MCP 从同一目录发现工具。操作员清单独立维护。
2. [服务入口](../../packages/server/src/operations/service.ts)检查令牌、可见操作和参数，再核对授权项目与规划归属。各处理函数继续验证具体工作、对话、租约或素材。审核请求单独送入[人工队列](../../packages/server/src/operations/review.ts)。
3. [事件写入](../../packages/server/src/operations/streams.ts)使用操作编号、目标版本和回执。图编辑由[引擎](../../packages/engine/src/operations/graph.ts)准备，在同一规划上按顺序计算。已有节点编号与本批临时编号分开处理，批次中途失败不会只保存前半张图。
4. [素材](../../packages/server/src/operations/materials.ts)、[资产](../../packages/server/src/operations/assets.ts)、[工程](../../packages/server/src/operations/engineering.ts)与[规划交换](../../packages/server/src/operations/exchange.ts)分别使用自己的存储或服务。外部文件、Git 和事件库无法组成单个事务。
5. 查看结果时用[规划查询](../../packages/server/src/operations/planning.ts)或[工作与会话查询](../../packages/server/src/operations/queries.ts)读取最新投影。收到写入回执只说明本次变更已处理，异步任务仍可能等待输入或审批。

## 助理怎样提出变更

[提案词汇](../../packages/protocol/src/operations/assistant.ts)同时生成规划提示和可读目录。[解析器](../../packages/runtime/src/assistant/graph-operations.ts)把命名步骤转换成可回放的提案，合并新工作上的连线、流程和引用。旧格式继续由同一条提案校验路径处理。

[规划器](../../packages/runtime/src/assistant/planner.ts)和[领域校验](../../packages/core/src/plan/proposal-validation.ts)检查可见范围、临时编号、依赖、修复约束和协助策略。明确命名的草稿保留确认步骤。普通聊天、自动协助、手工修改是不同来源，启动条件各自保留。助理没有操作员的确认码。

## 修改后如何验证

[目录一致性](../../packages/protocol/src/operations/catalog.test.ts)检查必需授权和字段。[服务集成](../../packages/server/src/operations/service.test.ts)检查授权、请求准备、重启与回执。[助理回归](../../packages/runtime/src/assistant/planner.spec.test.ts)覆盖新旧提案。[发布入口](../../tests/e2e/operations/cli.e2e.test.ts)检验 CLI 与 MCP 的实际调用。

# 无网页运行手册 · 协议 1.7

[工程索引](../README.md) · [分包决策](../adr/0002-command-modules.md) · [改造前审查](../architecture/10-headless-control.md) · [升级和回退](../changelog/protocol.md)

**可以在没有 Web 页面的环境中建规划、加节点、绑定流程、设置依赖和资料引用、确认执行、查询结果。** 需要运行本机服务。CLI、MCP 标准输入输出进程和远程客户端使用同一个服务。Web 保留原有编辑、展示和交互，也可以和外部程序同时操作同一张图。

**MCP 目前没有覆盖所有 Web 业务操作。** 现有底层命令 61 种，远程客户端公开方法 102 个，受限工具目录 61 项。这三个数字的含义不同。例如增加与移除引用使用同一条底层修改命令，资产和画布工具走专用存储，合入命令只走操作员入口。目录按十个业务模块和一组共享查询组织，通过十个可选或默认工具包授权。

## 从空规划到两节点草稿

在仓库根目录运行。以下示例明确选用开发通道。先用 `workspace list` 找到已经登记的工作区，文中用 `demo` 举例。需要新登记时由操作员运行 `pnpm nan workspace register demo --path <项目目录> --channel dev`。不要把管理员凭据附在模型提示词里。

```sh
pnpm nan server start --channel dev
pnpm nan workspace list --channel dev
pnpm nan op catalog --channel dev --packs draft --json
pnpm nan op list --channel dev --packs draft --json
pnpm nan op asset.flow.list --channel dev --workspace demo --json
```

`catalog` 输出所选操作、所属模块、工具名和两张底层接口归属表。`list` 输出可交给工具调用方的名称与参数定义。两条目录命令在本地完成，调用时服务还会检查授权。未声明工具包时只有 12 项查看操作。

### 连接 MCP

在仓库根目录用 `pnpm build:release` 构建后，可以把以下进程参数交给 MCP 客户端。示例假定进程工作目录为仓库根目录。其他工作目录请使用构建产物的绝对路径。

```json
{
  "command": "node",
  "args": ["dist/cli.js", "mcp", "stdio", "--channel", "dev", "--workspace", "demo", "--packs", "draft"]
}
```

进程使用逐行 JSON-RPC，支持初始化、探活、工具发现和调用。标准输出只传协议消息。目录中的 `plan.graph.apply` 对应 `nan_plan_graph_apply`。CLI 调用时用点分名称，把下方每个参数对象序列化为一个 `--input` 参数。CLI 加 `--json` 后读取返回的 `data`。MCP 从工具结果的 `content[0].text` 解析 JSON，并检查 `isError`。

### 建图示例

1. 调用 `plan.create`，传入 `{"operationId":"demo-001-create","title":"交付评审","goal":"撰写并评审一份报告"}`。记下 `target.planId` 和 `revision.seq`。重复运行演示时，如要另建规划，请换一组操作编号。
2. 从 `asset.flow.list` 选取两个有效的普通流程，用 `asset.flow.get` 核对输入和输出槽位。下面假定流程无需额外输入。替换示例中的规划编号、两个流程编号和版本，并把 `expectedSeq` 改为实际值。
3. 调用 `plan.graph.preview`，传入下面的参数。检查预览图中评审节点的前序和输入来源。预览不保存，不能把预览生成的节点编号当成正式编号。

```json
{
  "planId": "替换为规划编号",
  "expectedSeq": 1,
  "changes": [
    {"operation":"plan.node.add","tempId":"a","title":"撰写报告"},
    {"operation":"plan.node.bind_flow","nodeId":"a","flowId":"write","etag":"替换为撰写流程版本"},
    {"operation":"plan.node.add","tempId":"b","title":"评审报告"},
    {"operation":"plan.node.bind_flow","nodeId":"b","flowId":"review","etag":"替换为评审流程版本"},
    {"operation":"plan.edge.add","fromNodeId":"a","toNodeId":"b"},
    {"operation":"plan.reference.add","targetNodeId":"b","source":{"kind":"node","nodeId":"a"}}
  ]
}
```

4. 在同一参数对象顶层加入 `"operationId":"demo-001-edit"`，调用 `plan.graph.apply`。批次限同一规划、最多 100 步。用返回的 `aliases.a`、`aliases.b` 找到正式编号。即使两项同名，后续也按编号操作。
5. 用 `plan.get` 读取规划，传入 `{"planId":"实际编号"}`。核对 `seq`、`nodes`、`edges` 和节点的 `sourceRefs`。删掉依赖不改变引用。若只需要草稿，在此停止。
6. 启动时另开带 `execute` 的连接，调用 `plan.confirm`，传入新操作编号、规划编号、当前版本和明确选择的 `nodeIds` 数组。这一步可能启动真实工作。通过 `observe.inbox` 和 `work.get` 定位阻塞，通过单独授权的 `work.results` 读取当前已完成步骤的摘要。

## 选择工具包

表中数量按主要归属统计，组合条件仍须满足。每次会话固定一个工作区。`view` 自动包含，其他包需在启动参数中用逗号分隔指定。

| 工具包 | 数量 | 可做的事和限制 |
| --- | ---: | --- |
| `view` | 12 | 工作区摘要、流程与智能体目录、规划图、工作与会话状态、规划待办、操作回执。没有原始配置和对话全文 |
| `draft` | 15 | 规划创建和改名、普通工作草稿增改删、普通流程绑定、依赖与引用增删、汇合、等待、固定子规划、批量预览与提交。删除仅限无关联草稿 |
| `execute` | 4 | 确认所选草稿、补充等待输入、暂停与恢复。补充输入及恢复可能启动下游 |
| `assistant` | 5 | 进度、最近 20 条助理答复、待确认建议、中止与重置。处理普通工作草稿的修改提案还需 `draft`。发消息需同时有 `draft,execute`，既有助理策略可能触发自动执行 |
| `canvas` | 4 | 读取和保存展示布局，列出素材，添加文本素材。保存布局不能带素材正文增删 |
| `asset` | 2 | 按版本发布或删除项目层流程。新建使用 `__absent__`。不授予全局配置写权限 |
| `session` | 7 | 从普通流程创建独立工作、启动或取消，创建独立对话、发消息、中断轮次与关闭会话。可以消耗模型额度 |
| `results` | 2 | 独立对话指定轮次的最终答复和工作交付摘要。答复只能取到摘要时标记 `previewOnly`，不返回工具日志或内部推理 |
| `recovery` | 5 | 列出、取消、放弃恢复。重置恢复和重试失败工作还需 `execute` |
| `engineering` | 5 | 查看本项目租约、查看私有锁、申请、续租、释放。使用调用方生成的同一 `requestId`，不返回底层租约凭据 |

### 保留入口与覆盖缺口

| 目的 | 当前可用路径 | 与统一目录的差距 |
| --- | --- | --- |
| 登记、移除、设置工作区，管理智能体、规则、技能、工作类型 | 操作员 CLI、工作区与配置客户端 | 受限会话要求事先选定已登记项目，目录只写项目流程 |
| 处理高级规划、重拟、确认修复、转交、删除、导入导出 | 原规划命令、客户端及专用 HTTP 接口 | 仅部分恢复操作和普通编辑进入工具目录 |
| 从文件、差异、对话或交付物提取素材，处理素材或流程草稿 | 客户端提取接口、原提案命令 | 新目录只创建文本素材和维护引用 |
| 查看完整交付文件、差异，处理工作审批、工具许可、强制释放、合入与冲突 | 原客户端、操作员 CLI 及已有人工确认流程 | 高影响动作没有加入模型工具包。`human`、`admin` 是保留名称，服务拒绝签发 |
| 引擎登录、凭据、备份、恢复、更新、停服 | 操作员专用入口 | 不向 MCP 传递任意命令、配置、原始事件或管理员权限 |

Web 的组件状态、手势、选区和视图导航继续留在 Web。部分客户端仍直接调用旧接口。现有工具包只覆盖上表明确列出的范围。不能根据底层命令已登记归属推断某个操作已经能由 MCP 调用。

## 助理怎样使用指令

内部规划助理在已有规划的上下文中接收任务。普通草稿提案的 `steps` 可使用七种操作名，来自同一份[操作定义](../../../packages/protocol/src/operations/planning.ts)。

- `plan.node.add`、`plan.join.add` 增加工作和汇合。新工作要求唯一临时编号。
- `plan.node.bind_flow`、`plan.edge.add`、`plan.reference.add` 可指向本批已创建的工作。绑定从当前模板目录解析。每项新工作可指定一个前序，多路先汇合。
- `plan.node.update`、`plan.node.remove` 针对已有节点提出修改或删除，保留编辑协助策略。

[助理适配器](../../../packages/runtime/src/assistant/graph-operations.ts)将一批操作转换为受策略约束的提案。显式采用这种草稿格式时，即使启用了自动协助，也要等确认后才启动。助理没有管理员凭据，不能通过提案自行扩大授权。问答、复杂拓扑、修复和其他原有提案仍走原协议。助理没有直接调用 MCP 进程，也没有获得外部工具全集。

外部程序可以通过 `assistant.chat` 委托助理，之后轮询 `assistant.status`，按请求序号和锚点核对结果。新请求被接受只代表已登记。读到助理答复、草稿已提交、工作已执行是不同阶段。

## 并发、重启和回退

- **作用域**　操作员通过 `RemoteStudioClient.openOperations(workspaceId, packs)` 或 `POST /api/operations/session` 获取一小时的受限会话。调用 `operate(token, operation, input)` 或用该令牌作为 Bearer 发送 `POST /api/operations`，请求体为 `{operation, input}`。CLI 进程在过期前自动续开。服务重启会清空会话，需要重新连接。会话令牌不能用于普通管理接口。
- **版本**　对已有规划、工作、会话的事件写入携带 `expectedSeq` 和全新 `operationId`。预览只带版本。收到 `STALE_VIEW` 时重新读、重新计算。配置使用目标层的 `etag`，画布使用独立 `revision`。布局写入的 `display` 包含读取时的版本和完整展示状态，以及两个空数组 `upsertMaterials`、`removeMaterialIds`。
- **重试**　断线后先用 `observe.operation.get` 查询原操作编号。结果未知时重发完全相同的请求。更换参数须使用新编号。回执按操作员身份、工作区和操作编号隔离。本机管理员签发的不同会话共用该管理员身份，同一项目的调用方应使用全局唯一编号，例如 UUID。勿在不同入口间切换协议重试同一次写入。
- **原子性**　同一规划的一批图编辑在同一队列中校验，全部通过后在 SQLite 事务内提交事件和回执。素材、展示、项目配置与锁分别使用各自的修订或请求编号，不能与图编辑组成跨存储事务。素材已保存而引用未加上时，保留素材编号，刷新图后补引用。
- **升级**　数据库从 1 升到 2 时先备份，增加事件写入回执。旧请求不能追溯生成回执。回退前停服，保留新库并检查迁移后新增数据，再按[恢复手册](data-recovery.md)使用迁移前备份。直接回退旧进程无法打开新库。

## 上次审查发现的六项差异

| 原问题 | 现在的处理 |
| --- | --- |
| 两条工作区登记路径保存了不同隔离方式 | 两条 CLI 路径都交给服务登记，非 Git 普通目录请求工作树时统一回到串行 |
| 串行工作区中新建、转交和切换隔离结果不同 | 引擎从目标工作区归一化设置，串行工作区采用直接执行 |
| 关闭分支协助也阻断显式模板 | 固定模板展开有独立来源标记，真正的助理规划仍检查协助策略 |
| 暂停时补齐输入会派发下游 | 保留输入和已运行任务，恢复时重算就绪条件。重启仍保留暂停 |
| 重启重发重复生成节点 | 请求摘要、事件范围和临时编号随事件持久化，相同请求返回原回执 |
| 显式读取 A 后把流程写到当前项目 B | 读、写、删除和版本检查都可以明确指定项目。新工具固定使用授权项目 |

## 扩展与回归

1. 新增底层命令时维护[命令归属](../../../packages/protocol/src/operations/index.ts)，新增远程方法时维护[客户端归属](../../../packages/client/src/operation-modules.ts)。两处都有类型检查。保持协议、裁决、引擎、运行时和适配器的现有依赖方向。
2. 对外提供能力时，在对应业务模块定义工具名、参数和主工具包，补齐[参数说明](../../../packages/protocol/src/operations/schema.ts)、[服务校验](../../../packages/server/src/operations/input.ts)、目标范围和实际处理。图编辑走[批量准备](../../../packages/engine/src/operations/graph.ts)与[共享图计算](../../../packages/core/src/plan/graph.ts)。增加助理可提议操作时，另行核对可见输入、授权、锚点和待确认行为。
3. 需求对齐记录见[工作区](../../specs/01-workspace-and-assets.md)、[规划](../../specs/04-plan-and-canvas.md)、[通道](../../specs/07-channels-and-release.md)。测试使用沙箱、模拟引擎和历史夹具，覆盖[标准输入输出与会话结果](../../../tests/e2e/cli.e2e.test.ts)、[作用域与执行恢复](../../../packages/server/src/operations/service.test.ts)、[助理解析](../../../packages/runtime/src/assistant/planner.spec.test.ts)、[提案和暂停](../../../packages/core/src/plan/decider.spec.test.ts)、[迁移和回滚](../../../packages/runtime/src/store/store.int.test.ts)。测试通过不代表真实模型一定采用某种提案格式。

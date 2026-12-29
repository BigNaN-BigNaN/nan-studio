# 无网页运行手册 · 协议 1.8

[工程索引](../README.md) · [分包决策](../adr/0002-command-modules.md) · [改造前审查](../architecture/10-headless-control.md) · [升级和回退](../changelog/protocol.md)

**可以在没有 Web 页面的环境中建规划、加节点、绑定流程、设置依赖和资料引用、确认执行、查询结果。** 需要运行本机服务。CLI、MCP 标准输入输出进程和远程客户端使用同一个服务。Web 保留原有编辑、展示和交互，也可以和外部程序同时操作同一张图。

**无网页运行有三个入口。** 受限调用方通过 CLI 或 MCP 使用工具。涉及人工授权的动作，由操作员用独立凭据复核并确认。工作区管理、文件交换、高权限维护可使用操作员命令。单机服务的 61 种领域命令均已登记可达路径，其中 31 种有直接操作，44 种可申请人工处理。两组有交叉，例如普通工作草稿可直接创建，高级选项可提交人工复核。

工具目录共 138 项，按 10 个业务模块和共享查询组织。远程客户端包含 104 个公开方法，涵盖业务、传输与订阅。三组数字不能相加。工具的授权和参数范围见下表。

## 从空规划到两节点草稿

在仓库根目录运行。以下示例明确选用开发通道。先用 `workspace list` 找到已经登记的工作区，文中用 `demo` 举例。需要新登记时由操作员运行 `pnpm nan workspace register demo --path <项目目录> --channel dev`。不要把管理员凭据附在模型提示词里。

```sh
pnpm nan server start --channel dev
pnpm nan workspace list --channel dev
pnpm nan op catalog --channel dev --packs draft --json
pnpm nan op list --channel dev --packs draft --json
pnpm nan op asset.flow.list --channel dev --workspace demo --json
```

`catalog` 输出所选操作、所属模块、工具名和底层接口归属表、各命令的直接工具或请求入口和助理提案映射。`assistantProposals` 列出全部 22 个操作名和参数，带问号的参数可省略。`list` 输出可交给工具调用方的名称与参数定义。两条目录命令在本地完成，调用时服务还会检查授权。未声明工具包时只有 13 项查看操作。

### 连接 MCP

在仓库根目录用 `pnpm build:release` 构建后，可以把以下进程参数交给 MCP 客户端。示例假定进程工作目录为仓库根目录。其他工作目录请使用构建产物的绝对路径。

```json
{
  "command": "node",
  "args": ["dist/cli.js", "mcp", "stdio", "--channel", "dev", "--workspace", "demo", "--packs", "draft"]
}
```

进程使用逐行 JSON-RPC，支持初始化、探活、工具发现和调用。标准输出只传协议消息。目录中的 `plan.graph.apply` 对应 `nan_plan_graph_apply`。CLI 调用时用点分名称，把下方每个参数对象序列化为一个 `--input` 参数。也可以用 `--input-file` 读取 UTF-8 文件。CLI 加 `--json` 后读取返回的 `data`。MCP 从工具结果的 `content[0].text` 解析 JSON，并检查 `isError`。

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

每次会话只授权一个工作区。`view` 自动包含，其他包需在启动参数中用逗号分隔选择。下表按主要归属计数。需要额外授权的工具只有在条件满足时才出现。

| 工具包 | 数量 | 能力和边界 |
| --- | ---: | --- |
| `view` | 13 | 工作区、流程与智能体目录、规划图、工作与会话状态、规划待办、门禁和许可编号、操作回执。没有原始配置和对话全文 |
| `draft` | 24 | 规划创建、改名、标签、置顶、普通工作草稿、绑定流程、依赖、引用、汇合增改删、等待、对话、固定子规划、规划器、分支、合回、锁和批量编辑。创建草稿不执行 |
| `execute` | 4 | 确认所选普通工作、汇合、等待或固定模板草稿，补充等待输入、暂停与恢复。补充输入及恢复可能启动下游 |
| `assistant` | 5 | 进度、最近 20 条答复、待确认建议、中止、重置。处理普通修改提案还需 `draft`。发消息还需 `draft,execute`，既有策略可能自动启动工作 |
| `canvas` | 4 | 读写布局、列出素材、添加文本素材。展示保存不能夹带素材正文增删 |
| `files` | 5 | 工作与租约差异、项目素材内容、素材草稿、提取文件或交付物、对话轮次和差异。提取并保存还需 `canvas` |
| `asset` | 4 | 读取流程源文件、待确认流程草稿、发布与删除工作区流程。新建使用 `__absent__`。不开放全局配置写入 |
| `definitions` | 3 | 查询、发布、删除项目层智能体、提示词、规则、技能、工作类型、提示树。可能改变后续任务的行为，仅授予可信维护方 |
| `session` | 9 | 独立工作创建、启动、取消和元数据修改，独立会话创建、发送、中断、关闭和元数据修改。可以消耗模型额度 |
| `results` | 4 | 规划和修复详情、工作交付摘要与决策链、独立对话指定轮次最终答复。只有摘要时标记 `previewOnly` |
| `recovery` | 7 | 删除完成节点和重拟子图的影响预览，查找、取消、放弃恢复。重置恢复和重试失败工作还需 `execute` |
| `engineering` | 8 | 仓库拓扑、分支、租约列表与详情、项目私有锁查询、申请、续租、释放。锁请求复用同一 `requestId`，不返回底层租约凭据 |
| `exchange` | 3 | 导出规划结构、导入分享或反馈文件、派生规划。普通导出排除附件、历史和配置。编辑导入的分享规划还需 `draft`，执行须走人工请求 |
| `review` | 45 | 44 项具体操作的人工请求与一项状态查询。提交只登记请求。工具包不包含批准权 |

### 处理一个需要人工确认的动作

以签收工作门禁为例。外部程序先从 `observe.pending` 取得工作编号、步骤编号、尝试轮次和版本，再用 `work.step.approve.request` 提交。下面的编号和数字须替换为实际值。

```json
{"operationId":"review-20261229-001","workId":"w1","nodeId":"gate","attempt":1,"expectedSeq":8,"comment":"验收记录已核对"}
```

1. 请求者拿到请求编号 `id` 和 `pending` 状态。按原 `operationId` 调用 `observe.review.get` 查询进度。
2. 操作员在独立管理终端运行 `pnpm nan review list --channel dev`，再运行 `pnpm nan review show <id> --channel dev --json`。核对工作区、目标、参数、版本和实际命令。涉及分支时核对合入目标和保留策略。
3. 明确同意才运行 `pnpm nan review approve <id> --confirm <单次确认码> --channel dev`。拒绝使用 `pnpm nan review reject <id> --channel dev`。确认码仅在管理员查看时返回，勿交给请求者。
4. 批准时服务再次校验工作区和版本。操作成功后用原操作编号查询持久回执。异步任务的完成状态从对应对象读取。过期、拒绝或冲突时重新核对，不要重复批准旧请求。

待处理请求存放在当前服务进程，15 分钟过期，重启即失效。已提交的事件回执保存在数据库。无法确认合入是否成功时先检查租约与 Git 实际状态。流程提案的接受涉及配置保存和提案确认两步，若第二步冲突，先核对目标层已保存的流程与当前提案，再用新版本处理。

| 目标 | 查询或准备 | 人工请求举例 |
| --- | --- | --- |
| 高级图编辑、对话转交、调整隔离与协助策略 | `plan.get`、`plan.details`、`run.get` | `plan.node.advanced.update.request`、`plan.handoff.claim.request`、`plan.settings.set.request`、`plan.assist.set.request` |
| 确认高级草稿、修复或重拟 | `plan.redraft.preview`、`plan.node.completed.preview`、`plan.details` | `plan.advanced.confirm.request`、`plan.repair.confirm.request`、`plan.redraft.request` |
| 处理建议、流程与素材草稿 | `assistant.status`、`assistant.flow.list`、`material.draft.list` | `assistant.proposal.decide.request`、`assistant.flow.decide.request`、`material.draft.decide.request` |
| 工作审批、协作、追加阶段、更新黑板和工具许可 | `observe.pending`、`work.get`、`run.get` | `work.step.signoff.request`、`work.stage.append.request`、`work.blackboard.patch.request`、`run.permission.decide.request` |
| 带图消息与附件 | 操作员用 `material.blob.upload` 上传并核对附件，再提供返回的文件引用 | `run.send.request`、`assistant.chat.request` 用 `images`，`plan.wait.feed.request` 用 `attachments`。均传入至少一个含 `blob` 的附件对象 |
| 工程变更 | `git.lease.get`、`git.lease.diff` | `git.lease.mount.request`、`git.lease.sync.request`、`git.lease.commit.request`、`git.lease.land.request`、`git.lease.continue.request`、`git.lease.release.request` |

### 只由操作员提供的入口

`pnpm nan operator list --channel dev --json` 列出 52 个具名适配操作。普通工具令牌和助理均无权使用。输入使用 `--input` 或 `--input-file`，字段列表中的 `@` 表示传入[客户端方法](../../../packages/client/src/remote-client.ts)原有的整个参数对象。标记 `confirm` 的操作还必须提供 `--confirm <完整操作名>`。此处是操作员直接执行自己的命令，与批准外部请求的单次确认码分开。

| 任务 | 入口 |
| --- | --- |
| 工作区登记、切换、删除、孤立工作树清理 | `operator workspace.register`、`workspace.activate`、`workspace.remove`、`workspace.orphan.clean` |
| 项目接入、外部资产同步与配置 | `operator asset.mcp`、`asset.sync.preview`、`asset.sync.apply`、`asset.import` 和原有 `nan config` |
| 规划交换、历史回放、导入后讨论 | `operator plan.export`、`plan.import`、`plan.imported.read`、`plan.imported.seek`、`plan.imported.derive`、`plan.imported.apply`、`plan.imported.discuss` |
| 画布完整快照、附件、原件和对话记录 | `operator canvas.snapshot`、`canvas.save`、`material.blob.upload`、`material.blob.read`、`material.preview`、`run.transcript` |
| 删除对象、强制释放 | `operator plan.delete`、`work.delete`、`run.delete`、`lock.force_release` |
| 引擎模型、任务、用量和专用运维 | `operator engine.model.preview`、`engine.job.get`、`observe.usage` 和原有 `nan engine`、`nan server`、`nan admin`。更新仍仅限生产通道 |

工作区之外的全局配置、凭据和运维保持单独管理。`human` 和 `admin` 是保留工具包名，服务拒绝通过普通工具会话签发。Web 保留手势、选区、视图导航和页面展示。联邦扩展默认关闭。

`plan.import` 和 `plan.imported.derive` 会产生新副本。连接中断时先用 `plan.list` 核对是否已创建，避免直接重发。

## 助理怎样使用指令

助理与外部调用者共享图操作的词汇和裁决规则。规划器在提案的 `steps` 中识别 22 个操作名，经[助理适配](../../../packages/runtime/src/assistant/graph-operations.ts)归并到原来受支持的 16 类提案步骤。原有提案、修复约束、引用范围检查和纠错流程继续生效。助理没有管理令牌，也不能发出批准命令。

| 提案内容 | 助理可用的操作名 |
| --- | --- |
| 对话和澄清 | `assistant.reply`、`assistant.clarify` |
| 素材、流程、独立工作建议 | `material.draft.propose`、`asset.flow.propose`、`work.propose` |
| 新建工作、会话、固定模板、等待 | `plan.node.add`、`plan.run.add`、`plan.template.add`、`plan.wait.add` |
| 同批连线、流程和汇合 | `plan.edge.add`、`plan.node.bind_flow`、`plan.join.add` |
| 调整来源 | `plan.reference.add`、`plan.reference.remove` |
| 编辑已有节点 | `plan.node.update`、`plan.node.remove`、`plan.node.alternative` |
| 分支、合回和锁 | `plan.branch.fork.add`、`plan.branch.merge.add`、`plan.lock.acquire.add`、`plan.lock.release.add` |
| 建议操作员合入 | `git.lease.suggest` |

- 工作、对话、固定模板、分支、合回、锁、汇合、等待可作为同批草稿。新工作要求唯一临时编号。依赖、流程、引用可单独表达，新工作多个前序先汇合。
- 已有节点可提出修改、删除、另开方案和增删引用。修改引用保留未指定的来源。澄清、回复、素材、流程和合入建议各有独立的操作名。
- 显式命名的草稿即使在自动协助模式下也要等待确认。助理请求被接受、草稿已提交、工作已执行是三个不同阶段。用 `assistant.status` 按请求序号和锚点核对结果。
- 助理提出建议时会结合当前上下文解析模板。外部调用者直接编辑时必须传入模板版本。旧的 `kind` 格式和新的 `operation` 格式不能混写在同一批提案中。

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

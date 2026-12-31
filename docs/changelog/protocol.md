# Protocol & Schema Changelog

## 2026-12-31 · 协议 1.11 → 1.12

许愿改为画布上的一棵树。新增开始许愿和操作许愿节点两条命令、许愿树变化事件，以及愿望、里程碑和成品的节点信息。移除旧的许愿控制命令和许愿草稿操作，旧版许愿事件照常回放，节点只能查看，升级时仍在执行的标为已停止。旧客户端不认识新事件，应先升级。数据库和配置版本不变，无需迁移。

## 2026-12-30 · 协议 1.10 → 1.11

规划收尾报告中的分支问题可携带可选的 `leaseId`，方便从报告直接定位对应分支。旧报告缺少该标识时仍沿用原有的收尾判定。数据库和配置版本不变，无需迁移。

## 2026-12-29 · 1.9 → 1.10

新增许愿草稿、状态投影、预算控制及工具目录，模板配置首版为 1。旧规划没有许愿字段时照常回放，无数据库迁移。

> 权威规则见 [契约演进标准 §4](../engineering/delivery.md)。
> 每次修改根目录 `package.json#nanStudio` 中的 `protocol.{major,minor}`、`dbSchema` 或 `configSchema.*`，必须在本文件追加一条记录。

---

## 2026-12-29 · 协议 1.8 → 1.9

- 规划画布查询可返回模板拓扑和失效引用数，审批和打回可带图片，接力可记录无需后续工作的原因。旧请求可省略新增字段，历史记录不补写图片或推断模型。
- 删除规划时可附带已核对的工作分支和版本。省略核对信息时沿用原有保护，分支尚未释放的规划仍会阻止删除。新事件 `lease.release_failed` 记录释放失败，旧客户端应先升级再处理该状态。
- 数据库和配置版本不变，无需迁移已有工作区。

## 2026-12-29 · 协议 1.7 → 1.8

- 补齐项目工具、单独授权的文件和资产操作、人工请求及操作员处理接口。旧操作调用保持原有必填参数。普通会话不具备人工处理权限。增加客户端规划交换接口与命令行专用适配。
- 助理可在提案里用命名操作表达既有步骤，等待步骤支持可选临时编号。旧格式仍走相同的提案校验和权限裁决。
- 存储沿用数据库版本 2，补入数据库版本 1 的冻结样本和回执迁移对照脚本。发起中的人工请求仅在本次服务运行期间有效，事件提交成功后沿用持久回执。使用见[无网页运行手册](../guides/headless.md)。

## 2026-12-29 · 协议 1.6 → 1.7，数据库 1 → 2

- 新增受限操作会话与操作调用，旧命令、事件和四类流保持可读。登记参数可携带合入设置，项目资产写入和删除可显式指定工作区。旧调用省略工作区时继续采用当前选择。
- 数据库迁移 `0002_command_receipts` 随事件同步写入请求摘要和事件区间。旧库首次打开会先备份。迁移前的请求没有持久回执。需要回退旧版本时，先停服并留存新库，再用迁移前备份恢复，不能直接用旧进程打开新库。
- 规划助理可用操作名称表达草稿批次。旧提案和历史模板可继续回放。回归见 `packages/server/src/operations/service.test.ts`、`packages/runtime/src/store/store.int.test.ts` 和 `tests/e2e/operations/cli.e2e.test.ts`。

## 2026-12-28 · 协议 1.5 → 1.6

- 删除分支命令增加可选的规划版本 `expectedSeq`，用于确认停止并删除单个未完成的普通规划任务。旧客户端仍可省略，服务端保留关联检查。复用既有中止请求和移除事件，数据库和配置版本不变。
- 兼容与迟到回复回归见 `packages/core/src/plan/assistant-abort.spec.test.ts`。

## 2026-12-28 · 协议 1.4 → 1.5

- 规划节点增加可选的固定素材、指定交付轮次、独立验收标记与执行引用清单。服务端根据工作区重建快照，旧记录按已有来源解析。
- 子规划增加统一画布格式、串行上下文选项和实例冻结定义。工作摘要可带来源子规划，工作创建可传入参。原有两种文档可读，旧执行和审批按已记录事件重放。数据库版本不变。

## 2026-12-28 · 协议 1.3 → 1.4

- 画布节点索引增加可选工作计时 `workTiming`，用于子规划和接力步骤摘要。旧记录缺少计时时不推算等待时长。
- 工作详情增加可选只读投影 `conversation`，返回首选步骤、有效产出、审批来源及可用操作。投影不写入事件。审批上下文增加可选来源列表 `sourceNodeIds`，旧审批按已有正向依赖查找来源。数据库和配置版本不变。
- 文件读取支持可选的 `availability=1` 查询，返回文件是否可用。原下载接口的默认响应不变。
- 兼容验证见 `packages/engine/src/plan/plan-canvas-query.spec.test.ts`、`packages/engine/src/engine.test.ts`、`packages/core/src/work/conversation.spec.test.ts`、`apps/web/src/components/canvas/review/gateReviewModel.test.ts` 和 `tests/e2e/web/canvas-and-review.e2e.test.ts`。

## 2026-12-28 · 协议 1.2 → 1.3

- 新增显式工作分支提交命令 `lease.commit` 和事件 `lease.commit_started`。可选择提交后拉取目标，沿用同步完成事件并附加可选提交结果。旧客户端的普通同步行为不变，历史记录无需迁移。
- 拉取冲突由原有 `lease.sync_conflict` 事件回放识别。通过 `lease.sync` 的可选 `continueConflict` 继续来源工作树内的合并。旧客户端在拉取冲突上请求继续合回会收到明确拒绝，避免改变合并方向。
- 画布摘要卡片新增可选的 `nodeRevision`，供客户端复用未变化节点的详情。缺省时客户端兼容旧摘要。不改变数据库和配置版本。
- 兼容验证见 `packages/core/src/lease/decider.spec.test.ts`、`apps/web/src/components/canvas/display/canvasQueries.test.ts` 和 `tests/e2e/web/canvas-and-review.e2e.test.ts`。

## 2026-12-28 · 1.3.12 公开预览版

- 沿用协议 1.2。同步未产生未合并文件时复用阻塞事件，错误详情标明同步来源。旧记录仅在冲突清单为空且明确提示改动会被覆盖时按同步受阻回放。不改写历史事件或数据库。
- 工作创建失败时沿用节点失败记录中的来源分支和冲突清单，不再关联尚未创建的工作。兼容验证见 `packages/core/src/lease/decider.spec.test.ts` 和 `packages/engine/src/plan/plan-branch-scope.spec.test.ts`。

## 2026-12-27 · protocol 1.2

- 画布卡片详情新增可选的 `baseBranch`，传递拉出分支时记录的来源。合回目标 `targetBranch` 的含义不变。
- 旧客户端可忽略此字段。旧响应或历史记录未提供来源时，卡面和正文沿用「工作区基线」。无需迁移存储，兼容用例见 `apps/web/src/components/canvas/display/canvasQueries.test.ts`。

## 2026-12-27 · 1.3.11 公开预览版

- 通信协议从 1.0 升至 1.1。新增可选的子规划、接力、重试指令、导入快照和画布显示字段，缺省时沿用既有执行与展示方式。
- 设置、工作区、工作类型和子规划配置从第 1 版升至第 2 版，覆盖缩放简化、并发与接力上限、嵌套子规划和多棒接力。新字段均可省略，单棒配置继续有效。加载时仅在内存升级，显式保存时写入新版。画布布局旁文件保持原格式。
- 数据库结构保持第 1 版。降级前备份配置，旧程序不识别新版配置，回退时还原对应备份。兼容验证见 `packages/runtime/src/config/config.int.test.ts`。

## Baseline（初始基线）

- **日期**：2026-12-17
- **版本**：
  - `protocol`: `1.0`（`major: 1, minor: 0`）
  - `dbSchema`: `1`（对应 `packages/runtime/src/store/migrations/0001_initial.sql`）
  - `configSchema`: `settings: 1, workspaces: 1, agents: 1, flows: 1, assets: 1`
- **说明**：初始化契约基线，后续每次 bump 按下方模板登记。

---

## 记录模板

```markdown
## YYYY-MM-DD · <protocol x.y | dbSchema N | configSchema.<kind> N>

- **变更范围**：<影响包 / 表 / 配置 / 事件>
- **旧 → 新**：<old> → <new>（兼容 / 破坏性 major）
- **Upcaster / 迁移**：<迁移脚本或 Upcaster 说明；compat 样本路径>
- **降级提示**：<是否阻断旧版运行 / 备份恢复说明>
```

# 0002 · 外部指令的模块划分与工具包

**已采纳，单机指令与助理提案均已接通**　2026-12-29　基线 `3ef9121`（1.3.17，协议 1.6）

[决策索引](README.md) · [无网页运行审查](../architecture/10-headless-control.md) · [分层边界](../architecture/01-system-architecture.md) · [聚合与事件](0001-aggregate-effects.md)

## 推荐方案

**按业务对象划分代码，按任务组合工具，按实际影响授权。** 建议先在现有包内划分 10 个业务模块，共用一组跨对象查询。Web、CLI、内置助理和将来的 MCP 共享业务规则。首批对外提供 6 项读取和 9 项草稿编辑操作，先跑通一张规划从空白到可确认的全过程。

例如，用户说“让 B 等 A 完成，使用 A 的交付物，按评审流程执行，先给我看草稿”。这只需要读取流程和编辑规划。助理无需拿到修改流程模板、运行模型、批准门禁、合入代码的权限。

| 要回答的问题 | 本文建议 |
| --- | --- |
| 新功能归谁实现？ | [业务模块](#业务模块)负责自己的状态和规则，跨模块操作指定一个协调方 |
| 同一组指令怎么提供给不同角色？ | [工具包](#工具包)选择允许展示的操作，服务按身份和资源逐次鉴权 |
| 现有包怎么调整？ | [代码分布](#代码分布)保留现有依赖方向、四类事件流和单包发布 |
| 先做哪一段？ | [第一批指令](#第一批指令)只编辑草稿，随后按[迁移顺序](#迁移顺序)补齐执行、恢复和管理 |
| 现有接口是否遗漏？ | [指令归属表](#指令归属表)与[客户端方法归属表](#客户端方法归属表)逐项对照 |

下文保留设计时的基线、候选操作和验收目标。协议 1.8 的可用命令、参数、权限组合与保留入口见[无网页指令使用手册](../runbooks/headless-operations.md)。新增接口后，客户端方法从 100 个增至 104 个。现有 61 种命令均有具名工具或人工请求路径。用 `pnpm nan op catalog --channel dev --json` 查看实际映射。

## 背景与约束

当前 [routeCommand](../../../packages/protocol/src/client.ts#L172) 将 61 种命令送入规划、工作、会话、租约四类事件流。[远程客户端](../../../packages/client/src/remote-client.ts) 另有大量查询、配置、画布、文件、锁和订阅方法。两组数字有交叉，例如一个 `dispatch` 方法承载多种命令。不能用二者相加估算工具数量。

选择模块的第一条规则是**看谁拥有变更结果**。再看当前任务需要哪些能力。最后在执行时核对调用身份、工作区、目标对象、版本和副作用。三者分开后，同一条“查询规划”可以出现在多个工具包中，只维护一份实现。

| 候选方式 | 适用点 | 主要代价 |
| --- | --- | --- |
| 按四类事件流直接分包 | 内部路由直观 | 工作区、模板、素材和锁都需要额外入口。规划流的 35 条命令还混有助理和素材操作 |
| 每个入口各写一套操作 | 单端初期接入快 | 建图、引用、默认值和确认流程会继续分叉，协议变化要在各端分别修正 |
| **按业务归属维护，按任务选择工具** | 对象有唯一归属，工具包可交叉复用 | 需要维护操作目录、角色组合和跨入口一致性测试。推荐采用 |

## 业务模块

下面以对外操作的归属划分模块。模块名后的英文是建议的稳定前缀。示例展示未来命名，首批范围另列。每个模块都可以有自己的读取、预览和写入操作。

| 模块 | 操作示例 | 对外提供 | 边界 |
| --- | --- | --- | --- |
| 工作区 `workspace` | `workspace.register` | 列表、路径检查、登记、拓扑、隔离策略、移除登记 | 决定工作区能使用哪些隔离方式。Git 实际操作交给 `git` |
| 资产 `asset` | `asset.flow.publish` | 智能体、流程模板、提示词、规则、技能、工作类型、工作区 MCP 配置的查询、校验、版本写入与同步 | 管理可复用定义。执行实例采用哪个模板由规划或工作决定 |
| 规划 `plan` | `plan.reference.add` | 规划生命周期、节点、依赖、汇合、引用、确认、等待、修复与恢复 | 拥有规划图和调度意图。规划节点 ID 与工作步骤 ID 分开 |
| 规划助理 `assistant` | `assistant.proposal.resolve` | 提问、澄清、生成建议、处理提案、中止和重置助理会话 | 管理提案生命周期。提交图变更时复用 `plan` 的规则 |
| 素材 `material` | `material.extract` | 从文件、对话、差异或交付物提取素材，保存正文和版本，确认素材草稿 | 拥有资料内容。使用资料的目标节点持有引用 |
| 画布 `canvas` | `canvas.layout.save` | 查询展示摘要与详情、布局、分组、标题覆盖、尺寸、视野、注释 | 只改展示时不影响指令、依赖或执行历史。素材与布局共用存储时仍需版本保护 |
| 工作 `work` | `work.step.approve` | 创建、启动、追加阶段、步骤审批、退回、重跑、协作签收、黑板、交付与取消 | 对一次工作的步骤和尝试轮次负责。修改整体规划依赖交给 `plan` |
| 会话 `run` | `run.message.send` | 单聊、消息、轮次、中止、转交、工具许可和记录 | 普通对话与规划助理分开。工具许可绑定具体请求 |
| 工程隔离 `git` | `git.lease.land` | 分支、工作树租约、差异、同步、提交、合入、冲突、释放与孤儿清理 | 负责真实仓库操作。画一个待合入节点只修改规划草稿 |
| 资源锁 `lock` | `lock.acquire` | 锁状态、持有者、等待队列、外部申请、续租、释放和强制释放 | 管理运行时资源。规划中的申请和释放节点由 `plan` 编排 |

**共享查询 `observe`** 汇总收件箱、阻塞原因、执行进度、变更事件、用量和操作回执。对象详情仍由所属模块提供。待办只指向具体处理入口，例如工作审批交给 `work`，工具许可交给 `run`。不能给收件箱增加一个可以批准所有事项的通用写入口。

**单独管理的能力**包括引擎管理 `engine` 和服务运维 `admin`。模型目录可以按需开放只读查询，登录、凭据、安装、更新、备份、恢复和停服与日常规划隔离。联邦扩展保持默认关闭。连接、二进制传输、事件订阅由适配层复用。

### 规划内部再分四组

| 组 | 负责的操作 | 关键约束 |
| --- | --- | --- |
| 生命周期与设置 | 新建、转交接收、改名、设置、工作类型 | 普通创建和转交创建共用默认值。隔离能力从目标工作区读取 |
| 图编辑 | 节点、流程绑定、依赖、引用、汇合、批量预览与应用 | 节点、依赖和引用分别建模。改依赖不自动添加输入，改引用不隐式连线 |
| 执行控制 | 确认指定草稿、补充等待输入、暂停、恢复、结束、手动释放规划锁 | 编辑与执行分离。操作可能触发下游，按实际效果授权 |
| 失败恢复 | 重试、重拟子图、确认修复、重置、取消与放弃恢复 | 绑定原失败记录、修复范围和用户所见版本。修复确认独立于普通草稿确认 |

### 跨模块操作的归属

| 用户意图 | 主责与协作 | 必须保持的结果 |
| --- | --- | --- |
| 列出评审流程，把它绑定到 B | `asset` 查定义，`plan` 解析有效模板并写入 B | 获得绑定权限不会获得修改模板的权限。固定子规划要走支持展开的入口 |
| 让 B 等 A，引用 A 的第二轮交付 | `plan` 写依赖边和引用，向来源模块核对轮次、输出槽位与可见范围 | 两种关系可独立删除。追加引用保留原清单和已选轮次 |
| 从会话截取资料并放到画布 | `run` 提供获授权的轮次，`material` 创建素材，`canvas` 保存落位 | 无网页时可选默认位置。落位失败可再次定位同一素材，避免复制正文 |
| 从单聊创建规划 | `run` 记录转交，`plan` 负责接收和创建，按转交标识关联 | 接收失败保留待接收记录，重试返回同一规划 |
| 接受助理的流程草稿 | `assistant` 协调，`asset` 校验并保存指定层，再记录提案结果 | 已保存而确认失败时只补确认。不能因重试覆盖后来修改的模板 |
| 确认执行并等待审批 | `plan` 触发，`work` 执行步骤，`observe` 报告阻塞，授权人回到 `work` 审批 | 返回工作、步骤及尝试轮次。旧审批不能作用到新轮次 |
| 规划中放置合入节点并最终合入 | `plan` 记录意图，`git` 执行实际合入 | 不因创建节点或确认普通草稿而获得主分支合入授权，执行前核对目标和版本 |

## 工具包

工具包是操作清单的子集。多个包可以复用一条操作。建议同一个服务按任务提供不同工具组合，首版在连接建立时按配置选定组合。AI 无权自行把只读连接切换为管理连接。

| 建议工具包 | 面向的任务 | 组成与限制 |
| --- | --- | --- |
| 查看 | 了解指定工作区和规划 | 默认只给作用域内的摘要、流程说明和本人操作回执。正文、对话和差异另行授权 |
| 规划编辑 | 建图、连线、绑定流程和引用 | 查看加草稿写入。首批仅支持普通工作草稿 |
| 运行跟踪 | 确认获授权的草稿、查结果、等待和补充输入 | 额外开放所选执行动作。排除审批、合入和强制解锁 |
| 助理协作 | 委托内部助理提案、澄清和查看建议 | 调用助理可能消耗模型额度。自动应用时还需对应写入或执行能力 |
| 素材与排版 | 提取资料、分组、布局、标注 | 内容读取、素材写入、展示写入分别选择。可只给排版权限 |
| 模板维护 | 编辑流程、提示词和智能体 | 限定工作区、资产种类与层级。允许修改项目流程不等于允许改全局资产或 MCP 配置 |
| 会话与工作 | 对话、独立发起工作、查步骤和交付 | 按需选择 `run` 或 `work`。启动、取消和重跑各自授权 |
| 诊断与修复 | 查询失败、预览影响、重拟和重试 | 先提供诊断读取。执行修复需绑定具体失败和版本 |
| 工程协作 | 查看分支、差异、工作树和资源锁 | 查询与变更分开。提交、合入、丢弃和强制释放单独授权 |
| 人工处理 | 处理门禁、权限请求和高影响确认 | 仅提供给可核验身份的操作员入口。自动化可查询待办或提出请求 |
| 运维 | 引擎、服务及版本管理 | 独立管理入口，日常工具包不加载 |

**实际可调用范围**取工具包清单、服务授予的能力、目标资源范围和当前业务状态的交集。工具是否显示只影响发现。直接 HTTP、CLI、MCP 和助理提案提交都要在服务侧复核。批量操作逐项检查，任一子操作超出授权时整批拒绝。

当前[普通智能体拒绝表](../../../packages/server/src/auth.ts#L18)和 [StudioScope](../../../packages/protocol/src/client.ts#L129) 仍然生效。后续应补充受限外部身份，不能把管理员凭据交给模型，也不能信任输入里的 `by`、`confirmed` 或工作区能力声明。合入、审批、强制释放等确认要绑定主体、目标、版本和具体动作。

## 第一批指令

目标是让外部程序在一个已有工作区里，使用已发布的普通流程模板完成规划草稿。以下是**拟议对外操作名**，右列给出现有基础或待补能力。前 6 项组成查看包，后 9 项是规划编辑包增加的写操作。执行和审批在后续单独接入。

| 拟议操作 | 作用 | 现有基础与待补约束 |
| --- | --- | --- |
| `workspace.list` | 找到可用工作区 | 从配置投影已授权的工作区，默认不返回本机路径 |
| `asset.flow.list` | 查有效普通流程 | 显式指定工作区，按生效层列出模板和版本 |
| `asset.flow.get` | 看入参和交付槽位 | 返回必要定义及版本，不直接返回整份工作区配置 |
| `plan.list` | 找到已有规划 | 按工作区过滤摘要，支持分页 |
| `plan.get` | 获取图、节点、关系、状态及版本 | 默认不带对话全文、原件或凭据。允许按节点读取详情 |
| `observe.operation.get` | 按操作 ID 核对写入结果 | 需新增持久回执，断线后可查询。仍须检查资源权限 |
| `plan.create` | 创建空规划 | 复用 `plan.create`。首版要求显式工作区，使用服务端默认设置 |
| `plan.node.add` | 新增普通工作草稿 | 约束 `plan.branch_add` 为未执行工作草稿。独立节点不推断父节点 |
| `plan.node.update` | 编辑草稿标题或目标 | `plan.branch_patch` 的字段白名单，禁止顺带修改执行方式 |
| `plan.node.remove` | 删除独立草稿 | 仅允许没有关联、未执行、无待处理提案的草稿。涉及级联删除时拒绝 |
| `plan.node.bind_flow` | 绑定或切换普通流程 | 校验模板版本、输入、已有下游引用。目标不兼容时返回原因 |
| `plan.edge.add` | 增加执行依赖 | `plan.edge_add`，只允许本规划内合法依赖，目标为可编辑草稿 |
| `plan.edge.remove` | 移除指定依赖 | `plan.edge_remove`，核对目标与边 ID，不修改资料引用 |
| `plan.reference.add` | 追加输入来源 | 合并当前 `sourceRefs`，校验来源、轮次、输出槽位与访问范围 |
| `plan.reference.remove` | 移除指定引用或槽位 | 精确移除并保留其他选择。出现歧义时返回可选项，不默认清空 |

首版的编辑授权限定在目标规划的普通工作草稿。即使底层命令支持 `draft: false`、创建合入节点、临时流程或其他执行选项，草稿工具也不能传入这些字段。审批、直接设置助理为自动执行、改工作区隔离、写模板和删除整张规划都不包含在内。

### 一次完整调用

```mermaid
sequenceDiagram
  participant U as 外部调用者
  participant S as 指令服务
  participant P as 规划
  U->>S: 查询可访问的工作区、普通流程及版本
  U->>S: plan.create
  S-->>U: 规划 ID 和当前版本
  U->>S: 两次 plan.node.add，逐次带入最新版本
  S-->>U: A 和 B 的真实节点 ID
  U->>S: plan.node.bind_flow 给 B 绑定评审流程
  U->>S: plan.edge.add 让 B 等待 A
  U->>S: plan.reference.add 让 B 使用 A 的报告
  U->>S: plan.get 读取最新规划
  S->>P: 按目标工作区查询
  P-->>S: 当前规划快照
  S-->>U: 返回草稿、依赖、引用和版本
  Note over U,P: 编辑到此结束，尚未启动工作
```

每次写入都返回独立回执。序列图省略了中间回执。多个单项操作中的后一步失败，已经提交的草稿仍在。后续增加 `plan.graph.preview` 和 `plan.graph.apply`，只在同一规划内提供整批预览、校验、提交和临时 ID 映射。批量编辑也不会自动确认执行。

### 操作契约

以 `plan.reference.add` 为例。名称为协议内稳定标识，CLI 可映射为 `nan plan reference add`，MCP 可映射为 `nan_plan_reference_add`。两者都是拟议别名，工具名在注册时检查冲突。下面的示例描述目标契约。

```json
{
  "operation": "plan.reference.add",
  "operationId": "edit-029",
  "workspaceId": "ws-1",
  "planId": "p-1",
  "expectedSeq": 12,
  "input": {
    "targetNodeId": "B",
    "source": { "kind": "node", "nodeId": "A", "round": 2, "slot": "report" }
  }
}
```

```json
{
  "operationId": "edit-029",
  "status": "applied",
  "target": { "planId": "p-1", "nodeId": "B" },
  "revision": { "streamId": "plan:p-1", "seq": 13 },
  "changed": true
}
```

示例假定 A 已有第二轮交付，B 是未执行草稿。服务在同一规划的串行处理点核对版本，合并选择并冻结可用来源。当前的[引用选择](../../../packages/protocol/src/plan/references.ts#L66) 和 [来源核对](../../../packages/engine/src/node-inputs.ts#L24) 可复用。多个客户端同时改引用时，不能在客户端先读整张图再无条件覆盖。

- **版本**按对象管理。规划用流序号，素材与画布用侧车修订号，资产用目标层版本，工作审批绑定步骤和尝试轮次。缺少版本检查的旧命令先补服务内校验，再开放对应写操作。
- **回执**区分已写入、无变化、待确认和异步执行中。新建操作直接返回真实 ID。任务成功需要查询执行结果。批次内的新增节点由临时 ID 映射回真实 ID。
- **重试**按调用主体、目标范围、操作 ID 及规范化请求内容核对。相同请求返回原结果，相同 ID 配不同内容报错。创建时尚无目标 ID，使用工作区与操作名确定范围。重复请求先重新鉴权，再查原结果，避免对已成功的请求误报版本过期。
- **恢复**要求写入事件与回执能在崩溃后相互核对。现有 [HTTP 幂等缓存](../../../packages/server/src/http.ts#L739) 仅在进程内有效。选择同事务写回执或利用持久化关联标识恢复，覆盖提交后未回包的故障窗口。结果不明时先查状态，不能盲目再建一次。
- **冲突**返回结构化错误、当前可见版本和可执行的下一步。比如 `STALE_VIEW` 要求重新读取后重算变更，权限不足返回受限结果，无法唯一确定输出槽位时只列出有权选择的选项。

## 代码分布

第一阶段保留现有 7+3 依赖和单包发布。一个业务模块的契约、裁决、执行和适配分别落在对应包内。按模块建目录即可，不给每个工具包开 npm 包、服务进程或数据库。

| 位置（建议目录） | 唯一职责 | 不应承担 |
| --- | --- | --- |
| `packages/protocol/src/operations/` | 按模块描述稳定操作名、参数、结果、版本要求、可能副作用和工具包清单。保持零依赖 | 导入运行时校验库、持有真实授权或调用引擎 |
| `packages/core/src/plan/` 等领域目录 | 共用纯函数计算图修改、合法性和事件。直接操作、提案与模板复用 | 网络请求、数据库、文件读写、调用 MCP |
| `packages/engine/src/operations/` | 组织跨对象用例、在邮箱内核对版本、通过端口访问模板与素材、触发后续调度 | 引入 Node API 或依赖 Server |
| `packages/runtime/src/` | 实现存储、操作回执、工作区、文件和 Git 端口 | 决定用户是否获得合入权限 |
| `packages/server/src/operations/` | 绑定可信身份和目标范围，校验输入，装配处理函数，执行业务授权与审计 | 导入 Core、另写图规则或按任意字符串执行内部命令 |
| `packages/client/src/operations/` | 类型化调用、结果解包、订阅恢复和错误映射 | 做最终合法性裁决，拼接有竞态的读改写 |
| `apps/cli/src/commands/`、`apps/web/src/` | 输入、预览、交互与展示。CLI 保留旧命令别名 | 各自决定同一工作区或规划的默认策略 |
| `apps/cli/src/mcp/`（拟议） | 首版作为 CLI 内的独立适配目录，按连接提供选定工具，经 Client 调用本机服务 | 直接打开数据库、越过服务鉴权、复刻业务判断 |

操作目录以稳定操作 ID 为键。协议层提供静态描述，服务端绑定处理器并校验完整性，CLI 和 MCP 由同一份描述生成可见工具信息。工具说明可以按受众调整。运行时输入校验、跨对象条件和权限校验仍各有职责。

[已有提案处理](../../../packages/core/src/plan/decider.ts#L4351)保留澄清、批次、临时标识和确认策略。只抽出与[直接修改](../../../packages/core/src/plan/decider.ts#L2110)重合的图计算。助理无须先调用 MCP 再回到本机，固定模板也不必经过大模型。配置、展示数据和二进制文件可继续使用各自的存储及接口。

**建议的依赖方向**如下。箭头表示调用关系。Core 产出事件，仍由引擎按[现有写入顺序](../architecture/02-domain-and-event-sourcing.md)完成持久化和后续调度。

```mermaid
flowchart TD
  W[网页] --> C[Client]
  L[CLI] --> C
  M[MCP 工具包] --> C
  C --> S[Server 校验身份、范围和参数]
  S --> E[Engine 组织业务操作]
  A[内置助理提案] --> P[核对授权来源与提案策略]
  T[已授权的固定模板] --> P
  P --> E
  E --> D[Core 共用领域规则]
  E --> R[端口与 Runtime 实现]
```

## 迁移顺序

| 阶段 | 工作与交付范围 | 可以进入下一阶段的条件 |
| --- | --- | --- |
| 0 · 归属与基线 | 给现有操作标明主责、输入与回执、权限、版本、影响范围和已有入口。用沙箱固定上次审查的[六项差异](../architecture/10-headless-control.md#六项实测发现) | 归属无遗漏，同一命令只有一处权威处理。先记录差异，再按契约逐项修正 |
| 1 · 只读 | 建立受限身份、工作区范围和查询投影。先接查询工具，操作回执查询与持久化一起交付 | 只能发现已授权对象。原有配置和事件读取入口也不能泄露超出范围的内容 |
| 2 · 草稿编辑 | 统一工作区登记、规划默认值、模板查找、引擎内版本复核和持久回执。接入 9 项写入，完成首批 15 项。先通过 Client 和 CLI 验证，再接 MCP | 不开网页完成建图，旧版本冲突、断线重试、同名节点与默认自动执行均有测试。只编辑不派发 |
| 3 · 批量与复用 | 将提案、固定模板和直接命令的重复图计算迁入共享函数，加入预览、批量应用、素材与展示操作 | 等价输入得到相同业务图。整批失败不留半张图，跨存储失败可续做，历史事件回放等价 |
| 4 · 执行与恢复 | 统一暂停、恢复、待办、尝试轮次和修复边界。增加显式启动、等待、会话与工作工具 | 阻塞能定位、授权能转交、过期确认被拒绝，重启后能接续。运行和审批分别验收 |
| 5 · 专项能力 | 分别接入项目资产维护、工程变更、资源锁和管理工具。是否对外提供某项高影响操作逐项评审 | 受限身份不能越权。工作区 A、B 并行访问互不干扰。默认单机配置不加载联邦工具 |

### 兼容与回退

- 保留现有 HTTP 路径、CLI 语法、命令名、事件格式与调用方结果。旧入口逐项委托给共享实现。新操作和旧调用对同一次写入只执行一次，迁移比对仅比较预览或离线结果。
- 协议新增、数据库回执表及配置变更分别依据[演进规则](../23-reliability-and-iteration.md)处理版本、迁移和旧样本。实现可见行为时同步对应的[需求契约](../../specs/)。协议与存储迁移记录见[协议变更](../changelog/protocol.md)。
- 新能力按工具包停用，先关闭有问题的写入和新会话。保留查询、回执和已提交结果。旧适配器回退仍需执行同一授权策略，不能为兼容性退回无范围的管理员身份。
- 当 MCP 需要独立安装、独立升级或引入 CLI 不应携带的依赖时，再评估独立适配包。只有状态所有权或部署边界确实变化时才重新评估事件流划分。

### 建议验收用例

下表列出原始验收目标。实际覆盖以需求契约的对齐记录和自动化用例为准。使用测试通道、模拟引擎与临时仓库。

| 编号 | 起点与操作 | 预期与验证 |
| --- | --- | --- |
| CMD-01 | 运行操作目录静态检查，加入一个无归属命令或重名工具别名 | 构建应指出遗漏或冲突。核对协议、HTTP 名称集合、客户端和按身份生成的工具列表 |
| CMD-02 | 仅启用规划编辑工具包，工作区已有自动确认设置。新增两个同名节点、绑定模板、连依赖、追加引用 | 通过返回的 ID 准确区分两者。查询图和事件，均为草稿，未派发工作、模型或 Git 操作 |
| CMD-03 | 两个客户端基于同一版本分别追加不同引用，再只删除一条流程线 | 旧版本被拒绝，刷新重算后保留两条引用。删除流程线不清空引用 |
| CMD-04 | 让批量图的最后一步成环，再对有效图模拟提交成功后断线并重启重发 | 非法批次没有新增事件。有效批次的回执和 ID 映射保持一致，节点只建一次 |
| CMD-05 | 直接编辑、助理提案、固定模板在相同业务授权下描述同一图 | 比较节点、依赖、引用和派发结果，允许审计来源和 ID 不同。关闭助理自动提案仍按显式模板授权策略处理 |
| CMD-06 | 仅有草稿权限时从各入口请求执行、批准、强制释放、合入或写其他工作区 | 服务拒绝且无副作用。能查询允许公开的阻塞原因并转交授权人，旧轮次确认无效 |
| CMD-07 | 工作区 B 为当前选项，外部程序向 A 写模板，保存后在处理提案前中断 | 检查文件只出现在 A 的指定层。恢复只补确认，版本变化时停止并提示复核 |
| CMD-08 | 暂停规划后补齐等待，随后重启并恢复 | 若采纳“暂停阻止新派发”，暂停期间只保留输入，恢复后就绪工作只派发一次。核对事件和真实工作数量 |

### 已采用的默认策略

1. **外部默认权限。** 默认仅查看。用户可为指定工作区开启草稿编辑，另行授权启动。确认和运维能力独立配置。
2. **固定模板与助理权限。** 显式运行模板核对模板与执行权限。模板若含真正的 AI 规划步骤，该步骤仍按助理权限校验。
3. **暂停语义。** 暂停后接受输入但不新派发，已在运行的工作继续。需要停止运行中的工作时使用单独的中断操作。

## 指令归属表

按现有 [PlanCommand](../../../packages/protocol/src/plan/commands.ts)、[WorkCommand](../../../packages/protocol/src/work/commands.ts)、[RunCommand](../../../packages/protocol/src/run/commands.ts) 与 [LeaseCommand](../../../packages/protocol/src/workspace/lease-protocol.ts) 统计。下表的主责是建议的操作模块，底层事件流保持原归属。

| 主责与分组 | 事件流 | 条数 | 现有指令名 |
| --- | --- | ---: | --- |
| 规划 · 生命周期与设置（`plan`） | `plan` | 6 | `plan.create`、`plan.claim_handoff`、`plan.update_meta`、`plan.set_settings`、`plan.set_isolation`、`plan.set_assist` |
| 规划 · 节点与引用（`plan`） | `plan` | 5 | `plan.branch_add`、`plan.branch_patch`、`plan.branch_remove`、`plan.branch_fork_alternative`、`plan.completed_node_delete` |
| 规划 · 依赖与汇合（`plan`） | `plan` | 5 | `plan.edge_add`、`plan.edge_remove`、`plan.join_add`、`plan.join_patch`、`plan.join_remove` |
| 规划 · 执行控制（`plan`） | `plan` | 6 | `plan.branch_confirm`、`plan.wait_feed`、`plan.pause`、`plan.resume`、`plan.close`、`plan.lock_release_manual` |
| 规划 · 修复与重拟（`plan`） | `plan` | 6 | `plan.node_retry`、`plan.subgraph_redraft`、`plan.repair_confirm`、`plan.recovery_reset`、`plan.recovery_cancel`、`plan.recovery_dismiss` |
| 助理 · 对话与建议（`assistant`） | `plan` | 4 | `assistant.chat`、`assistant.abort`、`assistant.reset`、`plan.ask_next` |
| 助理 · 处理提案（`assistant`） | `plan` | 2 | `plan.proposal_resolve`、`plan.flow_draft_resolve` |
| 素材 · 处理草稿（`material`） | `plan` | 1 | `plan.material_draft_resolve` |
| 工作 · 生命周期与阶段（`work`） | `work` | 5 | `work.create`、`work.start`、`work.cancel`、`work.update_meta`、`work.stage_append` |
| 工作 · 步骤与黑板（`work`） | `work` | 6 | `node.approve`、`node.reject`、`node.retry`、`node.rerun`、`node.cowork_signoff`、`blackboard.patch` |
| 会话 · 轮次与许可（`run`） | `run` | 7 | `run.create`、`run.send`、`run.abort`、`run.close`、`run.handoff`、`run.update_meta`、`permission.decide` |
| Git · 工作树与合入（`git`） | `lease` | 8 | `lease.mount`、`lease.sync`、`lease.commit`、`lease.set_target_branch`、`lease.land`、`lease.continue_landing`、`lease.abort_landing`、`lease.release` |

按规划流计算，28 条归规划、6 条归助理、1 条归素材，合计 35 条。加上工作 11 条、会话 7 条、租约 8 条，共 61 条。其余业务模块通过专用接口提供能力。修改引用复用 `plan.branch_patch`，因此没有单列一条旧命令。

## 客户端方法归属表

下表以 [RemoteStudioClient](../../../packages/client/src/remote-client.ts) 的 100 个公开方法为基线，每项只列一次。这里统计的是适配位置。公开方法里包含连接管理和传输细节，不能直接全部发布为 AI 工具。

| 归属或共用位置 | 方法数 | 现有方法 |
| --- | ---: | --- |
| 工作区 | 6 | `browseWorkspaceDirectories`、`inspectWorkspacePath`、`registerWorkspace`、`removeWorkspace`、`setActiveWorkspace`、`getWorkspaceTopology` |
| 资产与同步 | 6 | `workspaceMcp`、`inspectCliAssetSync`、`previewCliAssetSync`、`applyCliAssetSync`、`scanCliAssets`、`importCliAssets` |
| 规划 | 5 | `listPlans`、`getPlan`、`deletePlan`、`previewCompletedNodeDelete`、`previewPlanRedraft` |
| 助理 | 1 | `previewAssistantPrompt` |
| 素材 | 2 | `extractPlanMaterial`、`materialReference` |
| 画布 · 摘要与展示 | 4 | `queryPlanCanvasSummary`、`queryPlanCanvasDetails`、`getPlanCanvasDisplaySnapshot`、`savePlanCanvasDisplaySnapshot` |
| 画布 · 旧版整包读写 | 4 | `getPlanCanvasSidecar`、`savePlanCanvasSidecar`、`getPlanCanvasSidecarSnapshot`、`savePlanCanvasSidecarSnapshot` |
| 工作 | 6 | `listWorks`、`getWork`、`deleteWork`、`getDecisionChain`、`getWorkDiffSummary`、`getWorkDiffFile` |
| 会话 | 4 | `listRuns`、`getRun`、`deleteRun`、`getTranscript` |
| Git | 7 | `getWorkspaceBranches`、`getWorkspaceOrphans`、`gcWorkspaceOrphan`、`getLease`、`listLeases`、`getLeaseDiffSummary`、`getLeaseDiffFile` |
| 资源锁 | 5 | `getLocks`、`acquireExternalLock`、`heartbeatExternalLock`、`releaseExternalLock`、`forceReleaseLock` |
| 汇总查询 | 5 | `getInbox`、`getStreamEvents`、`queryDiffSummary`、`getSubscriptionQuota`、`getUsageStats` |
| 引擎管理 | 12 | `listEngines`、`previewModelConfig`、`getEngineModels`、`getEngineAuth`、`startEngineToolJob`、`startEngineLogin`、`logoutEngine`、`setCodebuddyApiKey`、`clearCodebuddyApiKey`、`getCliJob`、`sendCliJobInput`、`cancelCliJob` |
| 共享配置通道 | 5 | `getConfigSnapshot`、`putConfig`、`deleteConfig`、`validateConfig`、`reloadConfig` |
| 共享文件通道 | 6 | `uploadBlob`、`getBlobUrl`、`blobAvailable`、`fetchBlob`、`getBlobText`、`createWebPreview` |
| 订阅与通知 | 8 | `subscribe`、`subscribeWorks`、`subscribeStream`、`subscribeList`、`subscribeInbox`、`subscribeLocks`、`subscribeConfig`、`onSystem` |
| 连接与会话管理 | 6 | `hello`、`dispatch`、`dispose`、`createBrowserSession`、`establishBrowserSession`、`logoutBrowserSession` |
| 联邦扩展（默认关闭） | 8 | `getFederationStatus`、`listFederatedMembers`、`listFederatedWorkspaces`、`dispatchFederated`、`getFederatedWork`、`getFederatedDiffSummary`、`getFederatedDiffFile`、`subscribeFederation` |

共享通道按业务目标分派。工作区配置归 `workspace`，流程与智能体配置归 `asset`，引擎和系统设置归各管理模块。二进制内容按所属工作、会话或素材核对访问范围。整包画布写入可能含素材正文，不能仅凭排版权限放行。对外不提供通用的 `dispatch`、任意配置写入或任意原始事件读取工具。

还有部分 [HTTP 路由](../../../packages/server/src/http.ts) 独立于上述客户端方法。例如规划导入导出归 `plan`，工作导出归 `work`，管理路由归 `admin`，登录票据及快照回放控制保留在专用入口。每次扩展操作目录时都要检查这些独立路由。

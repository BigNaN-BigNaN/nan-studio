# 对标调研：工作/单聊运行态活图呈现与 Case 规划树

> [!NOTE]
> **状态：预期已对齐（含 §5 拉/合指令、助理开关、画布隔离三档）；UML：[uml/15-assistant-case.html](../uml/15-assistant-case.html)、[uml/12-review-and-web.html](../uml/12-review-and-web.html)。待回写 design 16/18/19/07 与 README。**
> Web 前端交互不保留独立线稿；落地时按本文与 design **全量重做**运行态画布壳（见 §6）。

---

## 1. 背景与前提边界

本调研聚焦 **NaN-Studio 主界面中每个「工作 / 单聊」的运行态呈现**（对标老插件的「工作阶段」视图），解决现有设计稿中两类体验痛点：

1. [16-review-and-web.md](../design/16-review-and-web.md) 的 R2 Web 详情页采用偏线性的「步骤轨道」，面对并行分支与多阶段任务空间表达弱；
2. [19-assistant-and-case.md](../design/19-assistant-and-case.md) 中的长线 `Case` 仅有「一维 `workIds[]` + 文本流水账 `Timeline`」，在跨职能大需求（如美术外部等待 + 后端协议 + 客户端开发 + 策划多角色并行后拼装）下，多条并行线交织在一起，无法一眼看清谁卡着谁、进度在哪。

### 关键前提：与 R4 深度蓝图彻底解耦

- **深度蓝图（[20-blueprint-and-flow-authoring.md](../design/20-blueprint-and-flow-authoring.md)）** = 面向高级可复用流程模板的编写器（强类型引脚、黑板 schema、条件循环、画布侧车），定位不变。
- **本文讨论的画布** = **工作与单聊的日常运行态驾驶舱**（只呈现清晰的节点依赖、状态脊、外部等待与折叠子流程，绝不画满屏引脚线与黑板连线）。两者不混为一谈。

---

## 2. 标杆对标：`wbohui123-sys/blueprint` 的取与舍

对标对象：[wbohui123-sys/blueprint](https://github.com/wbohui123-sys/blueprint)（自由蓝图版，正交图纸 + 节点卡 + 右侧对话/产物抽屉）。

| 维度 | `blueprint` 做法 | NaN-Studio 采纳与反转 |
|---|---|---|
| **主视口容器** | 网格工程图纸 + 正交直角连线，点击任意节点在侧栏展开对话与产物 | **采纳**：画布做全局地图，右侧抽屉做具体节点的吐字 / 两段式 Diff / 验收 / 决策链 |
| **卡片信息密度** | 左侧状态脊 + 顶栏（类型 + 固定编号 `N0`/`N1`）+ 名称 + 一句话职责 + 右下角状态字 | **采纳**：克制、高辨识度；状态色对齐 `done / run / gate / wait / draft / idle` |
| **规划草稿呈现** | 待定方案直接以灰卡 / 虚线改删态挂在画布上，用户审后确认 | **采纳**：取代纯文字/JSON 确认卡；草稿态支持图上轻量微调（换 Agent / 插 `⚑` 设为 Gate / 删卡） |
| **待处理提醒** | 浮在根节点侧边的 Inbox 列表，点击直达对应节点 | **采纳**：承载 `gate` 验收、权限 `ask`、外部等待投喂、待确认规划 |
| **节点生成与推进（核心反转）** | 人手动点满屏 `+` 拼节点、填说明，子节点停在「等你指令」逐个点 `▶` | **反转推进、保留人手**：默认由助理按目标规划出灰卡树，**人与助理均可**发系统指令拉/删分支、挂/拆汇合（§5）；确认后依赖就绪自动推进，只在 `gate` / 外部等待 / `ask` / `land` 停下。助理「帮拉/帮合」受全局开关约束，人手动不受限 |
| **复杂任务层级** | 全部节点平铺在一棵树里，节点多了容易膨胀 | **增强**：引入 **子 `Work` 就地折叠/展开**——平时收成 1 张汇总卡（如 `2/4 · 做中`），点开就地铺开内部固定步骤链 |

---

## 3. 核心模型：同一套画布承接三种工作粒度

不破坏 [05-execution-model.md](../design/05-execution-model.md)（D27）的 **「FlowIR 在 `work.created` 时冻结」** 原则，将动态生长与确定性执行 cleanly 分层：

| 粒度 | 典型真实场景 | 底层实体 | 画布呈现 | 驱动方式 |
|---|---|---|---|---|
| **① 单聊** | 拉 `developer` 排查渲染卡顿、试 Agent | `AgentRun`（`origin = chat`） | **1 张卡（`C0`）**；侧边对话抽屉默认加宽，同构支持挂载 worktree / 锁 / 两段式 Diff | 人 ↔ 单 Agent；聊大时可让助理**不关会话、不跳页**就地从 `C0` 往右长出灰卡树 |
| **② 固定小流程** | 修 bug：`排查 → 修改 → 自测 → ⚑ Diff 验收 → 提交` | **1 个 `Work`**（linear / Lite Flow） | 一条干净的卡链（或轻量 `fork/join`） | 选模板或助理一次生成 FlowIR，冻结后引擎确定性推进 |
| **③ 大项并行工作** | 大需求（等美术交付 + 后端协议 + 客户端多步开发 + 联调）；世界观拆多角色各走多轮多阶段再拼装 | **1 个 `Case` 规划树**（下辖多个子 `Work` / `Run` / `Wait` / 汇合节点） | **活树画布**：多条并行分支挂在根卡下，每条多阶段分支可折叠/展开，外部等待显式成卡，末端汇合拼装 | **人与助理均可**发系统指令拉/合/删（§5）；助理代劳受开关约束；分支内部由 `Work` 确定性执行；磁盘隔离见 `canvas.isolation` |

---

## 4. 必须补齐的 3 项关键设计升级

### 4.1 `Case` 从「一维列表 + 流水账」升级为「拓扑规划树」

[19-assistant-and-case.md](../design/19-assistant-and-case.md) 现稿中 `CaseState` 只有平铺的 `workIds[]`、`waits[]` 与 `timeline[]`，无法表达分支依赖与阻塞关系。升级后 `Case` 维护一棵轻量拓扑树（事件溯源），支持 4 类一等节点：

1. **统筹根卡（`orchestrator`）**：承载 `CaseBrief`、全局上下文与助理规划入口；不直接持有代码工作树。
2. **子工作卡（绑定 `WorkId` 或 `RunId`）**：
   - 绑定 `Work` 时代表一条内部冻结的多阶段流程（如「策划设定：世界观衔接 → 技能设计 → 数值模拟 → ⚑ 评审」）；
   - 画布上默认折叠为汇总卡（显示 `2/4` 或 `等你验收 ⚑`），点击可**就地展开**查看内部步骤卡并针对单步审 Diff / 打回。
3. **显式外部等待卡（绑定 `WaitArm`）**：
   - 典型场景：「等美术交付原画与骨骼」「等后端确认接口文档」；
   - 不再隐身在后台定时器表里，而是直接挂在依赖链上，虚线指向被它阻塞的下游节点；
   - 人工拿到外部交付物后，点开等待卡投喂文件或说明、点击「标记就绪」，事件触发下游节点自动唤醒开跑。
4. **汇合拼装卡（`dependsOn: CaseNodeId[]`）**：
   - 明确展示上游对齐进度（如 `等上游 2/4`）；
   - 上游全部交卷后自动拉起拼装/联调，**只消费各上游分支的最终交付摘要与产物路径**（不塞入各分支全量聊天历史，防止上下文爆炸）。

### 4.2 灰卡规划确认 + 运行中动态追加分支

- **规划确认（默认白盒）**：助理生成的节点先以灰卡挂在图上（暂存草稿，不落盘、不开跑）。人可以对话让助理调整，也可以直接在图上**换 Agent / 插 `⚑` 设为 Gate / 删卡**，确认后批量冻结启动；同时支持切换协作模式（「先出灰卡等你确认」vs「规划完自动开跑，只在 `⚑ Gate` 停下」）。
- **跑中动态追加**：大需求推进中途发现遗漏（例如联调缺坐骑音效配置），助理在不中断、不热改已有冻结 `Work` 的前提下，向当前 `Case` 树追加新分支灰卡并接入末端汇合节点，确认即并入运行。
- **单聊原地升级**：替代 [18-agent-center-and-chat.md](../design/18-agent-center-and-chat.md#L129-L152) 中「关闭单拉 → 跳到独立 draft Work」的割裂感，单聊卡片可原地长出助理规划的子节点，原会话作为 `N0` 上下文保留。

### 4.3 代码类大需求的拼装与合回护栏

- **文档/策划类拼装**（如世界观 + 多角色设定）：各分支产出文件或结构化摘要，汇合节点直接整合交付。
- **代码类跨端并行**（如后端协议 + 客户端 + 音效配置）：跨天并行存在主干漂移风险，**坚持 [07-workspace-and-isolation.md](../design/07-workspace-and-isolation.md) 底线——严禁拼装节点静默自动 `lease.land`**。磁盘隔离由画布级策略决定（§5.3）；汇合节点只做集成验证与汇总 Diff，最终合回仍由人在 `⚑ Gate` 白盒审阅后显式拍板。
- **三种「合」不得混按钮**：① Case 汇合卡（消费摘要/产物、开集成验证）；② 同一 `Work` 内 `fork/join` 的子租约 `merge_children`（[07 §6](../design/07-workspace-and-isolation.md)）；③ `lease.land`（合回主干，只许人显式拍板）。

---

## 5. 拉分支 / 挂汇合 / 画布隔离（产品拍板）

> 品鉴收敛结论：拓扑编辑人机同权；助理是否代劳由开关约束；拉/合是系统指令；整张工作画布有明确的隔离策略且可切换（有门闩）。

### 5.1 系统指令：人与助理同权

画布上的拉分支、删分支、挂汇合、拆汇合是 **一等 Command**，不是聊天副产物。人点 UI / 下指令，与助理 Planner 产出，走**同一条校验、事件流与审计**。

| Command（示意名） | 语义 |
|---|---|
| `case.branch_add` | 在 Case 规划树新增子节点（Work / Run / Wait 等；默认可先落灰卡草稿） |
| `case.branch_remove` | 删除或摘除分支节点 |
| `case.join_add` | 新增汇合拼装卡并写入 `dependsOn` |
| `case.join_remove` / `case.join_patch` | 拆掉汇合卡，或改 `dependsOn` |

**删 / 拆门闩**：

| 节点状态 | 处理 |
|---|---|
| 灰卡草稿、未绑定运行实体 | 直接删，无磁盘副作用 |
| 已绑定 `Work`/`Run` 且 running | 先取消运行，再按策略 `lease.release`，然后摘边 |
| 仍被某汇合卡 `dependsOn` 引用 | 禁止删，或强制先 `join_patch` 去掉依赖 |
| 已 Land / 交付已被下游消费 | 默认不可硬删；仅允许归档隐藏或标记作废 |

**打回重做 ≠ 新分支**：Gate 打回默认同节点 `Attempt++`；只有人明确要求或助理在开关允许下提议「换路重做」时才 `branch_add`。

### 5.2 助理「帮拉 / 帮合」开关

人手动拉/合/删 **永远可用**，与开关无关。开关只约束助理。

建议全局设置（Case 可覆盖），拆成两个独立项 + 强度档：

| 设置 | 取值 | 含义 |
|---|---|---|
| `assistant.branchAssist` | `off` \| `propose` \| `auto` | 助理不可拉 / 只出灰卡或 Inbox 建议、人确认后发 Command / 在自动协作模式下可直接发 `branch_add` |
| `assistant.joinAssist` | `off` \| `propose` \| `auto` | 同上，针对汇合 |
| （建议默认）助理代发删除 | **关** | `branch_remove` / `join_remove` 助理默认仅 `propose`，避免误拆拓扑 |

默认推荐：`branchAssist = propose`，`joinAssist = propose`。

**助理何时提议拉分支**（策略提示，写入 orchestrator 资产）：

- 该拆：不同交付物 +（可真正并行或可独立失败）+ 常伴不同 Agent/停机语义（Gate vs Wait）。
- 不该拆：强顺序且共享同一工作目录语义 → 一条 Work 卡链；同角色多轮细活 → 同卡多 step；会抢同一文件又无法分区 → 先串行或「先冻结接口再扇出」。

**助理何时提议挂汇合**：

- ≥2 条兄弟分支最终需要「一个可联调/可交付的整体」→ 挂汇合卡；
- 需要「先冻协议再并行实现」→ 允许多级汇合（小汇合 Gate → 再扇出 → 末端大汇合）；
- 单分支失败挡汇合 → Inbox 提供重试 / 从 `dependsOn` 摘掉并改规划 / 暂停 Case，不静默跳过。

跑中动态追加仍走同一套 Command：先灰卡（或 `auto` 下直接 `branch_add` + 必要时 `join_patch`），**不抢当前 Gate 焦点**（Inbox 多一条待并入即可）。

### 5.3 画布级隔离策略（worktree）

**画布共享的是 Case 上下文与依赖图，不是默认共享一个磁盘目录。** Case 根卡（orchestrator）仍 **不持有** 代码 worktree（与 [19](../design/19-assistant-and-case.md) 一致）；租约属于下属 Work / chat Run。

每张工作画布（Case，必要时也可落在「升格后的多节点壳」）有明确的 **`canvas.isolation`**，创建时选定，之后可改（§5.4）：

| 策略 | 含义 | 典型场景 |
|---|---|---|
| **`shared`** | 整张画布共用 **一条** Lease（一个 worktree）；拓扑仍可多分支，但对同一仓的写操作串行/互斥 | 强耦合改同一仓、不想多目录；或本质串行的大项 |
| **`parallel`** | 拓扑并行 ⇒ 各代码分支 **独立 Lease**；汇合卡使用 **集成 Lease**（新建，从约定 base 拉）做验证与汇总 Diff，仍不静默 `land` | 跨角色/跨天并行改代码（**代码大项默认**） |
| **`direct`** | 不挂 worktree；走主目录 + [07](../design/07-workspace-and-isolation.md) 的 `direct`/`serial` 锁语义 | 文档/策划、只读规划、或不适合 worktree 的仓 |

与 Workspace 配置的关系（两层）：

- Workspace：该仓「允许哪些隔离能力、默认策略」；
- 画布 `canvas.isolation`：本次大项选用 `shared` / `parallel` / `direct`；
- **画布不得选用 Workspace 不支持的档**（例如仓禁止 worktree 则不能选 `shared`/`parallel`）。

与「拉分支」的耦合：拉分支始终是拓扑 Command；**要不要新目录由当前 `canvas.isolation` 决定**——`parallel` 下代码分支默认独立 mount；`shared` 下复用画布级单 Lease 并排队写；`direct` 下不 mount。

同一 Work 内部的短并行仍走 07 的父/子 worktree + `merge_children`，不要用 Case 树模拟「改两个文件的小并行」。

### 5.4 切换 `canvas.isolation` 的门闩

切换必须可判定、可审计（写 Case 决策事件：谁、从哪到哪、当时活跃节点）。

| 灯 | 条件 | 行为 |
|---|---|---|
| **绿** | 无已挂载且 dirty 的相关 Lease；或全部相关 Work 仍为 draft / 未 mount；`direct → shared` 且主仓干净可立刻 mount | 允许直接切换 |
| **黄** | 有已完成未 land 的分支；或 `parallel → shared` 前仍有多条并行代码分支 | 确认后切换：用户选择保留租约只读归档 / 快照 / 丢弃未合回改动；`parallel → shared` 须先汇合或取消到只剩一条可折叠租约 |
| **红** | 任意相关 Lease 处于 `landing` / `syncing` / `conflict`；或多树 dirty 且用户拒绝处理；或目标档与 Workspace 能力冲突 | 禁止切换，UI 说明原因与解除条件 |

### 5.5 注意力与停机态（配套约束，回写时一并钉死）

- **Inbox**：唯一「现在需要你」清单；**Canvas**：地图；**Drawer**：选中节点工作台。产品按实体类型（Case / Work / 单聊）开同一画布壳，**不做**「三模式 Tab」切换。
- **Gate / Wait / Ask** 三类停机态动词必须区分（拍板 / 投喂 / 答复），Inbox 按动词分组，Drawer 按节点类型决定首屏。
- 子 Work 就地展开：画布上建议同时只展开一个，或展开进 Drawer，避免大 Case 满屏步骤。

---

## 6. Web 落地验收场景（前端全量重做）

独立线稿已废弃；实现 `apps/web` 运行态画布时按下列场景做验收（交互壳从零按本文重做，不沿用旧步骤轨道过渡态）：

1. **规划**：助理或人手动 `branch_add` 出灰卡；图上轻量改 Agent / 插 Gate / 删卡；确认开跑。
2. **并行 + Wait**：外部等待卡显式阻塞下游；子 Work 折叠/展开（互斥或进 Drawer）。
3. **投喂与 Gate**：Inbox → Wait 投喂唤醒；两段式 Diff + 批准/打回写入 `decision_chain`。
4. **动态追加**：跑中 `branch_add` + 必要时 `join_patch`；不抢当前 Gate 焦点。
5. **汇合与 Land**：汇合卡消费摘要/产物；按 `canvas.isolation` 展示共享或多次汇总 Diff；显式 Land，禁止静默合回。
6. **设置面**：`branchAssist` / `joinAssist`；`canvas.isolation` 切换及红黄绿灯门闩。

---

## 7. 建议回写范围与里程碑顺序调整

正式收敛进 design 时，建议同步更新以下文档，避免 R2 返工并把高价值的大项工作提前交付：

| 目标文档 | 建议回写内容 |
|---|---|
| [design/16-review-and-web.md](../design/16-review-and-web.md) | R2 Web 的 Work 详情主视口**直接采用正交节点图 + 选中节点侧栏（吐字 / 两段式 Diff / Gate / 决策链）+ 根节点旁 Inbox**，跳过过渡版线性步骤轨道；Inbox / Canvas / Drawer 注意力分工 |
| [design/18-agent-center-and-chat.md](../design/18-agent-center-and-chat.md) | 单聊统一落入 1 张卡画布壳（单节点时右侧对话抽屉加宽）；handoff 交互升级为支持就地唤助理从单聊卡长出规划灰卡 |
| [design/19-assistant-and-case.md](../design/19-assistant-and-case.md) | 升级 `CaseState` 为带拓扑的规划树；写入 `case.branch_*` / `case.join_*` 系统指令、灰卡确认、`assistant.branchAssist` / `joinAssist`、`canvas.isolation`；汇合与 land 语义分层 |
| [design/07-workspace-and-isolation.md](../design/07-workspace-and-isolation.md) | 对齐画布级 `shared` / `parallel` / `direct` 与 Workspace 策略的两层关系；`parallel` 下汇合集成 Lease；切换门闩与 Case 决策审计 |
| [README.md](../README.md)（§7 里程碑） | 建议将原 R5 的 **Case 活树（大项工作多分支并行、外部等待、拼装）提前到 R4**，将原 R4 的 **深度蓝图编辑器（强类型引脚 + 黑板 + 条件循环）后置到 R5** |

# 19 · 助理（Assistant）与长线 Case

> 依赖：[01](01-kernel-and-events.md)、[03](03-persistence-and-recovery.md)、[05](05-execution-model.md)、[06](06-agent-run-and-engines.md)、[07](07-workspace-and-isolation.md)、[09](09-gateway-protocol.md)、[10](10-configuration-and-agents.md)、[17](17-assets-and-native-loop.md)、[18](18-agent-center-and-chat.md)。
> 落地：答疑与资产规划随 **R3**（Lite + `orchestrator` 内置 Agent/assets）；Case 长线调度以 **R5** 为准。R3 `run.handoff` → draft Work 由本专题认领（18 §6）。
> IM：**第一期不做**（扩展点见 [21](21-channels-extensibility.md)）；**Hub 联邦**：已按 research H4/H5/A5 纳入 [22](22-hub-federation-and-remote-workspace.md)。

---

## 1. 解题思路（先品矛盾）

### 1.1 助理 = 内置「流程编排师」+ 内置提示词资产

旧插件里曾拆成「轻度流编排师」「智能体规划师」两个写死角色。本品 **合并为一个** 内置 Agent：

| id | 显示名 | 本质 |
|---|---|---|
| `orchestrator` | 流程编排师 | 与 `developer` 一样是 **Agent 定义文件 + 挂载的 builtin assets**；不是第二套运行时 |

产品上的「助理」入口 = **打开与 `orchestrator` 的会话**（同一套 Run/单拉壳，18），不再做第三个聊天产品。

三类能力 **主要靠内置提示词 / rules / skills 资产表达**（17 的 `builtin/assets`），而不是再发明一个「助理专用推理引擎」：

| 职责 | 内置资产大致放什么 | 对话产出 |
|---|---|---|
| **① 平台使用答疑** | 平台说明书摘录、概念对照（Work/单拉/gate/租约…） | 自然语言说明；默认不写盘 |
| **② 规划智能体与轻度流** | 草稿输出格式（Agent md / **FlowDocument** lite JSON，见 [20](20-blueprint-and-flow-authoring.md)）、推荐模板 | 结构化草稿 → 人确认 → `flows/`（不产 Canvas） |
| **③ 长线 Case 推进** | 「何时 spawn_work / 等待 / 请示人」的策略说明；Context 由 Studio 注入 Brief/Timeline | 结构化步骤 → Case 校验后 Effect |

业务三件套 `researcher` / `developer` / `reviewer` 仍是 **干活** 的 Agent；`orchestrator` 是 **编排与教练**。人可以把单拉结论 handoff 给编排师，让它用 ②③ 继续展开。

### 1.2 North Star 怎么落

| 黑盒自主推进 | 白盒可控验收 |
|---|---|
| ③ Case：编排师建议下一步 Work / 等待 | gate / Diff / 合回仍由人拍板（16） |
| ② 编排师写出 Agent/Lite 草稿 | **写入 config 前必须人确认**（或显式自动采纳 + 审计） |
| ① 提示词里的平台知识降低上手成本 | 答疑默认只读 |

### 1.3 核心拆法

```text
builtin/agents/orchestrator.md     人设（编排师）
builtin/assets/**                  答疑知识、草稿格式、Lite 模板提示…（提示词资产）
        │
        ▼  PromptAssembler（与其它 Agent 相同，17）
人 ↔ Run(agentId=orchestrator)     同一 EngineDriver（外部 CLI 或 native-loop）
        │  结构化片段（约定 fence / tool）
        ▼
Studio 解析为 AssistantStep         薄适配（校验、确认卡、写 config、Case Effect）
Case / config / Work                领域状态与落盘；编排师不直接改业务仓
```

**一句话：助理能力 = 内置编排师 Agent + 内置提示词资产；Studio 只做解析、确认与 Case/配置副作用；不另起一套「助理大脑」。**

> 按工作/工作区设置**动态插拔**提示词块的机制（Facet ∪ `when` Contribution ∪ Asset，禁止枚举直出文案）见调研稿 [assistant-prompt-facets.md](../research/assistant-prompt-facets.md)。

- 改答疑口径、改草稿格式 → **改 builtin 资产 / 另存覆盖 orchestrator**，不必改状态机。  
- `AssistantPlanner` 端口 **降级为可选**：默认实现就是「对 `orchestrator` 跑一轮 Turn + 解析输出」；若将来要把解析/多步工具循环做成独立包，仍通过该端口替换，**禁止**把 Case 状态机塞进 native-loop。

### 1.4 Workspace / Global 只是 scope，不是两个助理产品

| | 工作区会话 | 全局会话 |
|---|---|---|
| 打开方式 | 当前工作区上下文下找编排师 | 明确 global scope |
| ACL | 草稿默认落到工作区层；只能派该仓 Work | 可建议全局层资产；跨仓派活更严确认 |
| 人设 | 仍是同一个 `orchestrator` id；可用工作区层另存覆盖人设/assets |

### 1.5 和单拉 / agent-center 的边界

| | 业务单拉（developer 等） | 编排师会话（助理入口） | agent-center |
|---|---|---|---|
| Agent | 业务 Agent | **固定默认** `orchestrator`（可另存覆盖） | 列表/编辑含 orchestrator |
| 提示词资产 | 各 Agent 自带 | **builtin 平台/规划资产为主** | 可浏览/另存 assets |
| 写 Agent/Lite | 一般不 | 草稿 → 确认 | 人直接编辑 |
| 改业务代码 | 可以（租约等同构） | 不自己改；派 Work 或建议人开业务单拉 | — |

---

## 2. Case 聚合（`case:<id>`）

### 2.1 为什么要有 Case

Work 是一次流程实例（有终态）；长线目标会跨多个 Work、多次唤醒、多次 handoff。Case 是 **档案 + 调度锚点**，不是又一个 Flow 解释器。

```ts
// 示意 — 锁进 protocol
export interface CaseState {
  readonly id: CaseId;
  readonly scope: { kind: 'workspace'; workspaceId: WorkspaceId } | { kind: 'global' };
  readonly brief: CaseBrief;           // 当前目标与约束的冻结+修订
  readonly status: 'active' | 'paused' | 'done' | 'cancelled';
  readonly timeline: readonly TimelineEntry[]; // 投影可物化；权威在事件
  readonly workIds: readonly WorkId[];
  readonly waits: readonly WaitArm[];  // 定时 / 条件唤醒
  readonly pendingHandoffs: readonly HandoffRef[];
  readonly lastSeq: number;
}

export interface CaseBrief {
  readonly title: string;
  readonly goal: string;
  readonly constraints?: string;
  readonly revision: number;
}

export type TimelineEntry =
  | { kind: 'note'; at: number; text: string; by: 'human' | 'assistant' }
  | { kind: 'work_linked'; at: number; workId: WorkId; role: 'spawned' | 'handoff' | 'adopted' }
  | { kind: 'wake'; at: number; waitId: string; late?: boolean }
  | { kind: 'decision'; at: number; summary: string; actions: readonly string[] }
  | { kind: 'handoff_claimed'; at: number; fromRunId: RunId; draftWorkId?: WorkId };
```

### 2.2 等待与 `rehydrate`

对齐 03 §6.5：`waits` 里 `armed` 项在加载时经 `rehydrate` 重新产出 `schedule_wake` Effect；迟到唤醒在 Timeline 标 `late`。

条件等待（文件变更、Work 终态、外部 webhook 占位）以 **Signal** 触发 `wake.fired`；具体探测器在 runtime，Case 只认 Signal。

### 2.3 Case 不做什么

- 不解释 FlowIR（那是 Work）
- 不跑 Agent 吐字（那是 Run）
- 不持有 worktree（租约仍属 Work 或 chat Run；助理若要合回，发 **人可审的意图** 或显式 `lease.land` 建议，默认仍 **不静默合回**——与 07「只能显式触发；人工或 R5 助理」一致：助理触发也必须是可审计的 Case 决策事件，而不是藏在 Loop 里）

---

## 3. 决策流水线（Studio 内）

### 3.1 触发源（三类入口）

| 入口 | 触发 | 模式 |
|---|---|---|
| **答疑 / 规划对话** | `assistant.chat{ text, scope }`（不强制已有 Case） | ①② 为主；可附带「生成草稿」 |
| **Case 推进** | `case.create` / `resume` / `ask_next` / `wake.fired` / Work 终态 Signal | ③ 为主 |
| **认领 handoff** | `case.claim_handoff`（§4） | 常接 ② 补资产 + ③ 开跑 |

答疑/规划对话 = 与 `orchestrator` 的 Run（`origin.kind = 'chat'`，`agentId = orchestrator`）。查 Studio 状态只允许只读查询 + 注入的说明书资产；写操作必须变成「草稿 / 待确认」步骤，不得让编排师临时凭证拥有静默写 config 的权限（09 白名单仍禁止拍板类指令）。

### 3.2 流水线步骤（纯编排，出数据）

```text
1. 组装 AssistantContext
   - 答疑/规划：用户问题、当前工作区、已有 agents/flows/assets 目录摘要、平台能力说明包
   - Case 推进：brief、timeline 尾、下属 Work 摘要、pending handoff、收件箱相关项
2. AssistantPlanner.propose(context) → AssistantPlan（纯数据）
3. 校验（ACL、scope、非法动作剔除）→ 事件（case.decision_recorded 或 assistant.plan_proposed）
4. react / 应用层：
   - reply → 展示给人
   - 资产草稿 → 暂存 + UI 确认 → 通过后 PUT config（10）
   - Case 动作 → Effect：create_work / start_work / arm_wait …
5. 凡写入 config 或合回类动作 → 默认待确认（白盒）
```

```ts
export interface AssistantPlan {
  readonly summary: string;
  readonly steps: readonly AssistantStep[];
}

export type AssistantStep =
  // ① 答疑
  | { kind: 'reply'; markdown: string }                 // 平台用法说明；可含指向文档锚点
  // ② 规划资产（只产草稿，确认前不落盘）
  | { kind: 'draft_agent'; layer: 'workspace' | 'global'; agentMarkdown: string; id: AgentId }
  | { kind: 'draft_lite_flow'; layer: 'workspace' | 'global'; flowJson: JsonValue; id: string }
  | { kind: 'draft_assets_ref'; agentId: AgentId; assets: { rules?: string[]; skills?: string[]; mcp?: string[] } }
  | { kind: 'propose_config_write'; paths: readonly string[] } // 确认后由 runtime 写文件
  // ③ Case 推进
  | { kind: 'spawn_work'; source: PlanSource; goal: string; workspaceId: WorkspaceId }
  | { kind: 'start_work'; workId: WorkId }
  | { kind: 'adopt_draft'; workId: WorkId; edits?: { goal?: string } }
  | { kind: 'arm_wait'; wait: WaitArm }
  | { kind: 'suggest_land'; leaseId: LeaseId }
  | { kind: 'request_human'; prompt: string }
  | { kind: 'close_case'; reason: string };
```

**计划里不允许**：直接改业务仓库文件、直接 `npm install`、直接调模型供应商 SDK（后者只许出现在 Planner 实现内部）。  
**Lite Flow / Agent 草稿**必须是可被 05/10 编译或校验的结构化结果；校验失败则退回 `request_human` 并附诊断。

### 3.3 默认路径：跑 `orchestrator`，不是另起大脑

```ts
export interface AssistantPlanner {
  propose(ctx: AssistantContext, signal: AbortSignal): Promise<Result<AssistantPlan, StudioError>>;
}
```

| 规则 | 含义 |
|---|---|
| **默认实现** | 组装 Context（含 Case/目录摘要）→ `PromptAssembler` 按 `orchestrator` + builtin assets fold → `EngineDriver.runTurn` → **解析**约定结构为 `AssistantPlan` |
| 知识来源 | **内置提示词资产**（及用户另存覆盖层）；不把整本 design 网站当运行时依赖，摘录进 builtin assets，CI 可检查断链 |
| 端口为何还留 | 单测可 mock；将来可替换「多步工具循环/解析器」而不改 Case；**不是**默认再接一套非 Agent 的专有 LLM SDK |
| 与 native-loop | 编排师会话与业务 Agent 一样走 EngineDriver；Case 校验与确认卡留在 Studio |

---

## 4. 认领 handoff（接 18）

R3：`run.handoff` → draft Work + 引用 `runId`。  
R5 补齐：

```text
人（或策略）case.claim_handoff{ draftWorkId | runId, caseId? }
  → 若无 caseId：创建 Case（brief.goal 来自 draft/结论）
  → timeline: handoff_claimed
  → 将该 draft 列入 workIds（adopt）
  → 触发决策流水线（ask_next）
  → 助理可 adopt_draft 后 start，或 spawn 新的 Lite Flow Work 继承目标
```

单拉 Run 保持 closed；**不**把助理消息追加进原 chat Run（避免双写）。需要继续人机 1:1 时，人新开单拉（18）。

---

## 5. 日常画面

| 幕 | 行为 |
|---|---|
| 1 · 打开助理 | Web/CLI 进「流程编排师」= 与 `orchestrator` 开聊（加载 builtin 答疑/规划资产） |
| 2 · 问平台 | 「怎么打回？」→ 编排师按提示词答；解析为 `reply`（①） |
| 3 · 规划资产 | 「做一条带审查的轻度流」→ 模型按资产里的格式吐草稿 → `draft_*` → 人确认 → config（②） |
| 4 · 立 Case / 推进 | 长线目标或 handoff → 同角色在 Case 上下文下建议 `spawn_work` 等（③） |
| 4 · 白盒验收 | Work gate / Diff / 合回（16）；助理不替代验收 |
| 5 · 等待 | arm_wait → rehydrate 保活 |
| 6 · 单拉转交 | 18 handoff → 认领；助理可先补 Lite/Agent 草稿再 `spawn_work` |
| 7 · 合回 | `suggest_land`；默认人确认 |

Web：助理对话入口 + 草稿确认卡 + Case Timeline；Work 台复用 16。  
CLI：`nan assistant ask …` / `nan case …`（R5 增补）；资产确认可走 `nan config`。

---

## 6. server 边界

对齐 README：助理入口（CLI/Web）经 engine 投递；日后若加 IM，`ChannelAdapter` 只在 **server**，同样经 engine，**不**直接 import `core`（01 §10 / D10 / [21](21-channels-extensibility.md)）。  
忙闲：04 已定「定时唤醒、IM 不算忙」（第一期无 IM，语义预留）。

---

## 7. 验收标准（R5 核心）

- **AC-S1 Case 事件溯源**：创建 → 决策 → 下属 Work 终态 Signal，回放 Timeline 与内存态深等价。
- **AC-S2 rehydrate**：武装中的 wait，杀进程后再启动，仍会 wake（可 late）。
- **AC-S3 handoff 认领**：R3 draft + `claim_handoff` → Case 含 `handoff_claimed` 与 workId。
- **AC-S4 不越权**：WorkspaceAssistant 不能对其他 workspaceId `spawn_work` 或写全局层 Agent。
- **AC-S5 合回不静默**：默认计划含 `suggest_land` 时未确认不得出现 `lease.landing` 成功事件。
- **AC-S6 Planner 解耦**：mock Planner 固定返回 `spawn_work`，不加载任何模型，调度仍端到端可测。
- **AC-S7 答疑只读**：`assistant.chat` 问用法时，无确认步骤则不得产生 config 写入或业务仓 git 写操作。
- **AC-S8 资产草稿**：`draft_lite_flow` 经确认前磁盘无新 flow 文件；确认后 `flows/<id>.json` 可被 compile(profile=lite) 通过（或返回明确诊断）。
- **AC-S9 与单拉分工**：业务改代码开 `developer` 等；助理入口创建的 Run 其 `agentId` 为 `orchestrator`（或用户另存的同 id 覆盖）。
- **AC-S10 资产驱动**：去掉/改坏某条 builtin 答疑资产后，同问题答复明显变化或出现诊断；不要求改 Case 代码。
- **AC-S11 合并入口**：不存在第二个内置 id「智能体规划师」；规划 Agent 与 Lite 均由 `orchestrator` 会话完成。

---

## 8. 刻意不做（本专题）

- IM 渠道（第一期不做，见 21）；Hub 联邦已移交 [22](22-hub-federation-and-remote-workspace.md) 交付
- 再拆一个内置「智能体规划师」Agent id（已合并进 `orchestrator`）
- 为助理单独实现一套不经 `EngineDriver` 的专有 LLM 运行时（默认必须走编排师 Agent）
- 用 Case 或编排师会话取代业务单拉（18）
- 编排师跳过确认、静默覆盖用户已有 Agent/Flow（除非显式自动采纳 + 审计）

---

## 9. 文档回写

- README：`assistant` 模块 → 本文；D67/D88；R3 入口+R5 Case；handoff 认领  
- 10 §10：`orchestrator` + builtin assets；17/18 边界交叉引用  

- 18 §6：R5 行改为指向本文 §4  
- 01：Case Effect `schedule_wake` 从注释升为正式引用  
- 03：保持 rehydrate 示例，链到本文

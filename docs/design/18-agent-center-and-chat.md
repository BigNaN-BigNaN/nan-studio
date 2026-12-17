# 18 · Agent 中心与单拉对话（人↔单 Agent）

> 依赖：[06](06-agent-run-and-engines.md)、[07](07-workspace-and-isolation.md)、[09](09-gateway-protocol.md)、[10](10-configuration-and-agents.md)、[11](11-cli-surface.md)、[16](16-review-and-web.md)、[17](17-assets-and-native-loop.md)。
> 落地：**R3**。Assistant / Case 调度见 R5（本稿只定「转交」接口形状，不实现助理决策）。
> 定位：管理 Agent 定义 + **与 Work 同构的执行体验**下的单拉对话；**不是**第二个聊天产品，也**不是**助理。
> 补充：Web C0 单聊卡通过 `run.handoff` + `case.claim_handoff` 优先实现原地升格进入 Case 活树画布，完整细节见 [research/work-canvas-and-case-tree.md](../research/work-canvas-and-case-tree.md)。

---

## 1. 解题：单拉到底是什么

### 1.1 易错定位（否定）

| 错法 | 为什么不行 |
|---|---|
| 做成瘦聊天框（只能主目录闲聊） | 试 Agent / 改代码场景立刻缺 worktree、锁、Diff、sys-op；与 Work 两套体验 |
| 另起 Chat 聚合 / 私有会话状态机 | 与 Run→Turn 重复；续接、权限、流式、恢复全要重做 |
| 单拉绑死 native-loop API | 违反 D86；外部 CLI Agent 无法单拉试用 |

### 1.2 本品定位（采纳）

**单拉 = 同一套执行底座（Run + 可选 Lease/锁/sys-op/Diff），调度者换成「只有人 ↔ 某一个 Agent」，没有助理、没有多节点 Flow 编排。**

```text
Work 路径：  助理或人启动 Flow → 多节点 / 多 Agent → gate…
单拉路径：  人打开某 Agent → 同一 Run 多轮 → 人直接拍板权限/合回…
转交：      人把「当前结论」交给助理 → 助理再展开成 Work/Case（R5）
```

呈现上与 Work **刻意接近**（16 的 Work 详情 / Lease / Diff / 收件箱模式可复用），差别在：

- 没有步骤图上的多 task 编排（轨道上主要是 **Turn 列表**，而不是 Flow 节点）
- 没有助理自动派活；下一步永远是人打字或人点系统动作（挂租约、加锁、跑 sys-op、合回）
- 可以一键 **转交助理**（§6）

---

## 2. 执行模型

### 2.1 仍是 AgentRun，origin = chat

```ts
RunOrigin = { kind: 'chat'; agentId: AgentId; workspaceId: WorkspaceId }
```

- 开聊时冻结：`engine` / `cwd`（主目录或租约 effectiveCwd）/ 人设与 assets 快照（17），与 Work 开 Run 相同。
- 多轮：`run.send{ runId, text, images? }`；流式、transcript、权限 `ask`、临时凭证——全走 06，不另开通道。
- **引擎任意**：外部 CLI 或 `@nan-studio/native-loop`，只经 `EngineDriver`（D86）。

### 2.2 turnId 分配（修订 06）

| 来源 | turnId |
|---|---|
| Work task | 由 Work 分配（过期结果、寻址不变） |
| 单拉 `run.send` | 由 **Run** 在接受 Command 时用 `ctx.newId('turn')` 分配 |

### 2.3 与 Work 同构的「系统能力」（不是瘦聊天）

单拉 Run **可以**（R3 起开放，UI/CLI 都要暴露）：

| 能力 | 怎么挂上 | 说明 |
|---|---|---|
| **Worktree / shadow** | `LeaseOwner = { kind: 'run', runId }`（07 已留口） | 人显式 `lease.mount`；默认可不挂，在主目录聊；需要改隔离代码再拉 |
| **资源锁 / serial** | 与 Work 相同的锁调度；owner 为该 run | 长轮次改代码时避免撞车 |
| **sys-op** | 人在单拉台触发（或 Agent 经 `nan` + 临时凭证调白名单） | 与 Work 内 sys_op 同一 runtime；**不是**助理调度出来的步骤 |
| **Diff / 合回** | 16 的两段式 Diff + 07 `lease.land` | 呈现与 Work 合回屏类似 |
| **收件箱** | gate 无；`ask` 权限项仍进 inbox | 人裁决 `permission.decide` |

**不做**：多 Agent 自动接力、Lite/Blueprint 图编译与画布（[20](20-blueprint-and-flow-authoring.md)）、助理唤醒——那些是 Flow / Assistant。

### 2.4 和 Work 列表怎么分开

- `origin.kind === 'chat'` → Agent 中心「对话」列表与单拉台  
- `work` / `lease` → Work / 合回  
- 一个 Run **开跑时冻死 origin**，禁止把 chat Run 改挂成 Work task，也禁止反向焊死

---

## 3. agent-center 是什么（仍不是聚合）

| 是 | 不是 |
|---|---|
| Agent 定义的浏览 / 另存 / 校验（三层，10） | 新的事件溯源聚合 |
| assets 引用编辑入口（17；文件仍可手改） | Provider 协议实现（在 Loop / 外部引擎） |
| **开单拉 / 附着已有 chat Run** 的入口 | 助理决策流水线 |
| Web 配置写入页（从 16「R3 再做」落到本专题） | 自动按 tags 选 Agent（R3 仅筛选；自动路由归 R5） |

包落位：`apps/web` 的 agent-center 路由 + `protocol` 聊天 Command；规则仍在 Run/Lease decide，**无** `packages/core/src/agent-center` 状态机（`impact-map` 的 sources 以 web + 相关 protocol/config 为准，可调）。

---

## 4. 日常画面

| 幕 | 行为 |
|---|---|
| 1 · 管 Agent | 列表、看人设/引擎/权限/assets 引用；另存到全局或工作区 |
| 2 · 开单拉 | 选 Agent + 工作区 → 开 chat Run；UI 布局对齐 Work 详情（流式区 + 侧栏租约/锁/Diff） |
| 3 · 干活 | 人说话；需要时人点「挂 worktree / 抢锁 / 合回」；Agent 也可经凭证调 `nan`（白名单同 09） |
| 4 · 权限 | `ask` → 收件箱 → 人允许/拒绝（与 Work 相同组件） |
| 5 · 转交助理 | 人点「按当前结论交给助理继续」→ §6 |
| 6 · 结束 | `run.close`；租约不自动释放（对齐 D40：显式合回或释放） |

CLI（11 已留域）：

```text
nan run new --agent <id> --workspace <id> [--mount]
nan run send <runId> --text …
nan run attach <runId>
nan run close <runId>
nan run handoff <runId> [--note …]    # §6；R3 可先落到 draft Work，R5 接助理
```

---

## 5. 呈现：与 Work「区别不大」的含义

> Turn / Part 的**统一渲染契约**（Markdown、Thinking、ToolCard、防抢滚动等）见调研稿 [conversation-transcript-ui.md](../research/conversation-transcript-ui.md)；落地前以该文为实现预期，落地后收敛进本文或 16。
>
> 引擎 **默认模型 / 假名** 的配置真源、资产中心消费方式与 `nan engine default|alias` 同构见 [agent-center-engine-defaults.md](../research/agent-center-engine-defaults.md)。

复用 16 工作台模式，差异仅在信息架构标签：

| 区域 | Work | 单拉 |
|---|---|---|
| 主列 | 步骤轨道（Flow 节点） | **Turn 轨道**（同一 Agent 的多轮） |
| 流式 | 当前节点 Turn | 当前 chat Turn |
| 侧栏 | 租约 / 锁 / Diff / 决策链 | **同一套**；决策链可弱化（无 gate 则主要是权限与合回事件） |
| 顶栏动作 | 批准/打回/重试 | 发送 / 中止轮次 / 挂载租约 / 合回 / **转交助理** |

不另发明一套「Chat UI 设计语言」。

---

## 6. 转交助理（handoff）

### 6.1 产品语义

人在单拉里已经形成「当前结论」（最后几轮摘要、可选 Diff、目标描述），点转交后：

- **调度权交给助理**（R5），由助理决定如何展开成 Case / 多个 Work / Lite Flow；
- 单拉 Run **不删除**；默认 `run.close` 或标 `handoff_pending` 后关闭，避免人与助理双写同一会话。

### 6.2 R3 / R5 分层落地

| 阶段 | 行为 |
|---|---|
| **R3** | `run.handoff{ runId, note? }` → 创建一条 **draft Work**（或 `handoff` 记录投影）：`goal` = 结论摘要 + note，`source` 引用 `runId` / 关键 `BlobRef`（transcript 摘要、可选 diff summary）；**尚未**启动 Assistant。人可在 Work 台改 draft 后自行 `work.start`，或等到 R5 由助理认领 |
| **R5** | 由 Case / 助理 **认领** handoff（[19 §4](19-assistant-and-case.md)）：写入 Timeline，决策流水线 `adopt_draft` / `spawn_work`，再启动 Flow |

R3 就把 Command、投影与 UI 入口做掉，避免 R5 再挖一次协议。

### 6.3 结论摘要怎么来

1. 默认：最近一轮 `summary` + 人设/任务首条 user 文本截断；  
2. 人可在转交对话框改写 `note` / 覆盖 goal 文本；  
3. 若有 Lease：附带 `leaseId` 与 `baseCommit` 提示「改动仍在租约内」，助理/后续 Work 可选择继承租约或重新挂载（R5 定细则；R3 draft 只存引用）。

---

## 7. 与相邻模块边界

| 模块 | 边界 |
|---|---|
| 06 Run | 执行与事件唯一权威；本专题只加 chat 路径的 Command/UI/handoff |
| 07 Lease | `owner.kind = 'run'` 正式用于单拉 |
| 16 Web | Work 三屏组件复用；agent-center 为新入口；配置写入归本专题 |
| 17 assets / native | 单拉与 Work 共用组装与驱动；不进 Loop 内部 |
| 流程编排师 / 助理 | 即内置 `orchestrator` + builtin 提示词资产（10 §10.2、19）；agent-center 列表可见、可另存覆盖；人可 handoff 把结论交给编排师；业务单拉不自动变成编排师调度 |

---

## 8. 验收标准（R3）

- **AC-C1 同构能力**：chat Run 可 `lease.mount`（owner=run），Diff summary 的 left 为 `baseCommit`；与 Work 路径共用 sys-ops。
- **AC-C2 非瘦盒**：无租约时也可 `run.send`；有租约时 Agent 的 `cwd` 为 `effectiveCwd`。
- **AC-C3 turnId**：连续两次 `run.send`，两次 `turn.started.turnId` 不同且均非 Work 分配。
- **AC-C4 引擎解耦**：同一套 UI 对 `engine: codex` 与 `engine: native` 都能开聊（native 可用 fake driver 测）。
- **AC-C5 handoff**：`run.handoff` 产生带 `source.runId` 的 draft Work（或等价投影），原 Run 进入 closed；UI 可跳到该 draft。
- **AC-C6 无自动路由**：tags 仅过滤列表；不存在「自动挑选 Agent 开聊」的 R3 API。

---

## 9. 文档回写要点

- 06：补充 chat 的 turnId 分配；`run.handoff` Command；列表按 origin 过滤  
- 07：确认 `LeaseOwner.run` = 单拉正式用途  
- 11：补齐 `nan run new|send|attach|close|handoff`  
- 16：配置写入与「对话台复用 Work 壳」指向本文  
- README：模块 `agent-center` 指向本文；D87  

---

## 10. 刻意不做

- 单拉里内置多 Agent 群聊或自动接力  
- R3 实现助理认领与 Case（只留 handoff 契约）  
- 为单拉单独做一套 Diff/租约协议  
- 在 agent-center 实现模型供应商协议（17）

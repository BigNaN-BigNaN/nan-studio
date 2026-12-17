# 全量 Review：过夜梭哈交付（对照 research / UML / design）

> **审查日**：2026-12-17  
> **对照权威**：`docs/research/work-canvas-and-case-tree.md`、`docs/research/hub-federation-and-remote-workspace.md`（H*/A*）、`docs/uml` M12/M15/M18、`docs/design/01–22`、`docs/ACCEPTANCE-OVERNIGHT.md`  
> **门禁复测**：`pnpm check` exit 0（Biome 12 warnings）；`pnpm test:all` **26 files / 74 tests 全绿**  
> **总评**：骨架与主路径远超「空仓库过夜」预期，Case 拓扑 / 联邦 / Web 三栏 / 显式 Land 等核心拍板大多落地。但 **ACCEPTANCE 自评偏满**；仍有若干 **blocker/major** 与规格漂移，需改完才能称「docs 全量验收通过」。

---

## 0. 总览评分

| 域 | 自评 (ACCEPTANCE) | Review 判定 | 一句话 |
|---|---|---|---|
| 工程骨架 / 内核 / FlowIR / sys-ops / 持久化 | ✅ | **扎实** | 包拓扑、纯净度门禁、编译与事件模型可用 |
| 工作区 / Lease / 两段 Diff / 显式 Land | ✅ | **扎实**（有测） | worktree + dirty-carry + land 有集成测 |
| Case 拓扑 / branch·join / assist / isolation | ✅ | **大体可用 · 有洞** | 核心指令在；助理删分支无闸；画布布局简陋 |
| Web 运行态画布 | ✅ | **可用 · UX 未达 research** | 三栏有；Inbox 未按动词分组；latch 色语义错；布局非依赖图 |
| Hub 联邦 | ✅ | **主路径通 · A2/Case 同步偏粗** | join/拉/转发/代理/offline 有 E2E；摘要白名单过宽且 case 流未真正折叠 |
| AgentRun / 四家 CLI / orchestrator | ⚠️ | **同意偏黄** | 替身测为主；Planner 脆弱（cwd/`Date`/裸 JSON） |
| Blueprint 编写面 | ✅ | **夸大** | JSON+位移旋钮 ≠ design 20 引脚/连线编写器 |
| IM | ✅ | **正确占位** | 符合「不做」 |
| 文档回写 | ✅ | **基本到位** | 22 / D90 / README R5 已改口 |

---

## 1. Blocker（必须先改）

### B1 · Web 把 `canvas.isolation` 当前值误映射为红黄绿灯

**规格**：红黄绿灯是 **切换 isolation 的门闩**（绿可切 / 黄确认 / 红禁止），不是「direct=红、shared=黄、parallel=绿」。

**现状**：[apps/web/src/views/RuntimeCanvasShell.tsx](../apps/web/src/views/RuntimeCanvasShell.tsx) `latchStatus`：无 `isolation_changed` timeline 时，用当前 isolation 硬编码配色。

**后果**：用户把「当前模式」当成「能否切换」，与 Case `case.set_isolation` 真实 latch（[packages/core/src/case/decider.ts](../packages/core/src/case/decider.ts) `evalIsolationSwitch`）不一致。

**改法**：展示两列——`isolation=parallel|shared|direct` + `switchLatch`（仅在尝试切换或最近一次 `isolation_changed` / 预检 API 时取真实 latch）；默认未切换时不要用 isolation 冒充 latch。

---

### B2 · 助理可直接 `branch_remove`（违反「助理代删默认关」）

**规格**：人手动可删；助理删默认仅 propose / 或禁止代发删除。

**现状**：`case.branch_add` / `join_add` 有 `branchAssist`/`joinAssist` 校验；**`case.branch_remove` 无 `by`/assist 闸**（[packages/core/src/case/decider.ts](../packages/core/src/case/decider.ts) ~440 行）。

**改法**：

- Command 增 `by?: 'human'|'assistant'`（与 add 对齐）  
- `by=assistant` 默认 `FORBIDDEN`，或强制只产生「建议删除」Inbox/灰态，须人确认后再 remove  
- 补 T0 用例  

---

### B3 · 联邦摘要白名单过宽 + `case.*` 名存实亡（A2 漂移）

**规格 A2**：必同步健康、列表状态、Inbox、**Case 拓扑摘要**、Lease 布尔；**不**自动同步吐字/patch/blob；Case 权威在 Hub。

**现状**：

- [packages/server/src/federation/sync.ts](../packages/server/src/federation/sync.ts) 允许整前缀 `work.*|node.*|run.*|permission.*|lease.*|case.*`  
- `applySummaryEnvelope` **只 evolve work/run**，完全忽略 `case:` stream —— 白名单含 `case.*` 却无消费  
- 对 work/run 是用事件 **全量 evolve 出状态**，不是「摘要 DTO」，体积与敏感字段边界不清（接近把对方聚合状态在 Hub 内存重建）

**改法**：

1. 定义显式 `FederatedSummaryDto`（id/status/title/inbox 项/拓扑节点摘要/lease flags），Node 端投影后下发，**不要**默认转发任意 `*.*` 事件  
2. Case 以 Hub 本地事件为准；Node 不向 Hub 推 Case 权威流（除非明确「只读镜像字段」）  
3. 收紧前缀或改为 allowlist **事件 type 枚举**  
4. 补测试：断言 transcript/frame/blob 永不出现在 summary-events  

---

## 2. Major（验收前应改）

### M1 · 运行态画布布局未表达依赖（research / M15）

**现状**：`layoutCaseNodes` 按 kind 分三列、按数组下标分行（RuntimeCanvasShell），**不读 edges/dependsOn/blocks**。

**改法**：按 `CaseEdge` + wait.blocks + join.dependsOn 做正交分层布局（root→branch→join）；Wait 虚线指向被阻塞节点；单测或视觉 e2e 断言边存在。

---

### M2 · Inbox 未按 Gate / Wait / Ask 动词分组（research §5.5）

**现状**：Inbox 平铺 `item.kind` pill；permission≈Ask 已有，但无分组与 Drawer 首屏策略绑定。

**改法**：

- Inbox UI 分组：`拍板(gate)` / `投喂(wait)` / `答复(permission)` / `确认规划(draft)`  
- 点选后 Drawer 默认首屏：Gate→Diff；Wait→投喂；Ask→decide；draft→灰卡编辑  

---

### M3 · Blueprint 编写面名不副实（design 20 / UML M16）

**现状**：`BlueprintView` = JSON textarea + 按钮微移位置 + 存 `.canvas.json`；编译器侧 pin/黑板校验在 `compile.ts` 有，**UI 无引脚连线编辑**。

ACCEPTANCE 标 ✅ 过满。应改为 ⚠️ 或补齐：

- 最小：画布上拖节点 + 拉边生成/改 FlowDocument edges  
- 显示 pin 类型错误诊断（已有 compile diag 可接）  
- 或诚实降级 ACCEPTANCE，并开「编写面 M2」任务  

---

### M4 · AssistantPlanner 脆弱（design 19）

**现状**：[packages/runtime/src/assistant/planner.ts](../packages/runtime/src/assistant/planner.ts)

- `asRunId(\`planner_${caseId}\`)` + `Date.now()` 临时 turn，非正式 orchestrator Run  
- `cwd: process.cwd()`（A5：编排在 Hub 时也应明确 workspace/hub home）  
- 指望模型吐纯 JSON，失败则整段 markdown reply —— 与「结构化 AssistantStep → 灰卡 Command」流水线不稳  

**改法**：

- 在 Hub/本机开 **正式** `Run(origin=assistant, agentId=orchestrator)` 或复用 Case 绑定会话  
- 解析 fence/tool → `AssistantPlan`；`branchAssist=propose` 时只发 draft 事件  
- 禁止 Planner 热路径依赖墙钟/`process.cwd`（经 port 注入）  

---

### M5 · 子 Work 折叠/展开互斥未做

**规格**：画布同时只展开一个子 Work（或展开进 Drawer）。

**现状**：协议有 `folded`，未见 Web「仅一卡 expanded」互斥。

**改法**：展开 A 时自动 fold 其他 work 节点；或展开只进 Drawer 步骤轨。

---

### M6 · 联邦下「Case@Hub / Work@Node」端到端叙事仍偏隐式

**现状**：`spawn_work` Effect 可经 `federationRouter` 转发（host.ts）——方向对；但 Web/文档缺少「在 Hub 建 Case → 分支 nodeId=node-b → 只在 B 落 Lease」的 **强制 E2E**（现有 federation e2e 偏 Work/Diff/offline，弱于 Case 活树跨机）。

**改法**：补 E2E：Hub Case `branch_add`（nodeId=B）→ confirm → B 上出现 Work/Lease；Hub Inbox Gate → FederatedCommand 批准。

---

### M7 · Biome warnings 与 impact-map 空测试占位

`pnpm check` 仍报 core/runtime 多处 `useOptionalChain` / unused import；impact-map 对 sys-ops/assets 空 tests 仅 warning。全面验收应 `biome check --write` 清零或升 error。

---

## 3. Minor / 已知可接受（可次日）

| ID | 项 | 说明 |
|---|---|---|
| m1 | 真实四家 CLI 联网 | ACCEPTANCE 已诚实；需本机 Key 冒烟 |
| m2 | tsdown define 警告 | 构建仍成功 |
| m3 | Blueprint 自由拖拽/连线 | 归 M3 |
| m4 | CI provenance / 三平台 | 未接公网 publish |
| m5 | native-loop 真实 Provider | 包边界正确，联网次日 |
| m6 | 画布视觉 polish | 结构优先于皮肤 |

---

## 4. 做得好的地方（保留，勿回退）

1. **默认零联邦壳（A1）** + 显式 join/bind；Web 隐藏 Federation —— 与拍板一致，有 Playwright。  
2. **显式 Land**、两段式 Diff「点文件才拉 patch」—— E2E 有网络拦截证据。  
3. **Case 灰卡 draft 事件（A6）**、isolation 默认 parallel（A7）、assist propose、join 引用删分支门闩 —— core 单测覆盖。  
4. **禁静默 land** 叙事贯穿 CLI/Web/联邦。  
5. **core 纯净度门禁**、7+3 包、sys-ops 集成测、通道 cookie 隔离 —— 工程底子真。  
6. **design/22 + D90/README** 已改「Hub 做、IM 不做」。  

---

## 5. 建议修改优先级（给下一轮 agent）

1. B1 latch UI  
2. B2 助理删分支闸  
3. B3 联邦摘要 DTO / 收紧白名单  
4. M1 依赖布局 + M2 Inbox 动词分组  
5. M4 Planner 正式 Run  
6. M6 Case 跨机 E2E  
7. M3 Blueprint 诚实降级或最小连线编辑  
8. M5 折叠互斥 + M7 lint 清零  

---

## 6. 验收口径建议

在 B1–B3、M1–M2、M4、M6 关闭前：

- 可称：**「主路径可演示的过夜垂直整合」**  
- **不可称**：**「docs 全量验收通过」**

改完后重跑：`pnpm check`、`pnpm test:all`，并更新 `ACCEPTANCE-OVERNIGHT.md` 将 Blueprint/CLI 联网等项改为诚实 ⚠️。

---

## 7. 整改记录（2026-12-17）

- [x] **B1 · 修复 Web isolation latch 语义** → ✅：`apps/web/src/views/RuntimeCanvasShell.tsx` 分离展示 `isolation-mode` 与 `isolation-latch`，移除用当前 `canvasIsolation` 映射红黄绿灯的逻辑；默认未尝试切换时显示 `idle`，仅在最近 `isolation_changed` 事件或 `case.set_isolation` 阻塞/预检回显真实 latch；`tests/e2e/web/canvas-and-review.e2e.test.ts` 已更新断言（`idle` 未切换 → 切 `direct` 得 `green`）。
- [x] **B2 · 助理删除分支默认禁止** → ✅：`packages/protocol/src/case/commands.ts` 为 `case.branch_remove` / `case.join_remove` 增加 `by?: 'human' | 'assistant'`；`packages/core/src/case/decider.ts` 对 `by === 'assistant'` 返回 `FORBIDDEN`；`packages/core/src/case/decider.spec.test.ts` 新增助理删除失败、人工删除成功单测。
- [x] **B3 · 联邦摘要收紧（A2）** → ✅：`packages/protocol/src/federation/types.ts` 定义显式 `FederatedNodeSummaryDto`、`FederatedLeaseFlagSummary`、`FederatedCaseSummaryView` 与 `FederatedSummaryEvent`；`packages/server/src/federation/sync.ts` 与 `index.ts` 移除对 `evolveWork` / `evolveRun` 的远端重放，新增 `GET /api/federation/summary` 投影下发 DTO 并将 `summary-events` 收紧至严格事件枚举白名单（永不含 `case.*`、`turn.frame`、`transcript`、`patch`、`blob` bytes）；同步更新 `docs/design/22-hub-federation-and-remote-workspace.md`、`packages/server/src/server.test.ts` 与 `tests/e2e/federation.e2e.test.ts`。
- [x] **M1 · Case 画布按边布局** → ✅：新增 `apps/web/src/views/caseLayout.ts` 并接入 `RuntimeCanvasShell.tsx`，基于 `CaseEdge`、`join.dependsOn` 与 `wait.blocks` 做拓扑分层正交布局，Wait / `wait_blocks` 渲染虚线边；`canvas-and-review.e2e.test.ts` 验证下游 Join 横坐标与 Wait 虚线边。
- [x] **M2 · Inbox 按动词分组 + Drawer 首屏** → ✅：`RuntimeCanvasShell.tsx` 将 Inbox 分组为 `拍板 · Gate` / `投喂 · Wait` / `答复 · Ask` / `确认规划 · Draft`，点选后自动切换 Drawer 首屏模式（`diff` / `wait` / `permission` / `draft`）；Playwright 验证通过。
- [x] **M3 · Blueprint 诚实降级** → ✅（采用方案 A）：`docs/ACCEPTANCE-OVERNIGHT.md` 将 **Flow 编写** 降级为 `⚠️`，明确标注为 JSON 源码 + 节点位置微调 + `.canvas.json` 侧车落盘与校验（非 design 20 引脚/连线编辑器，留作编写面 M2），并在 `apps/web/src/views/BlueprintView.tsx` 标题同步标明。
- [x] **M4 · AssistantPlanner 正规化** → ✅：`packages/protocol/src/run/state.ts` 扩展 `assistant` Run/Turn 来源，`packages/engine/src/host.ts` 提供正式 `Run(origin=assistant, agentId=orchestrator)` 驱动回合；`packages/runtime/src/assistant/planner.ts` 消除热路径 `Date.now()` / `process.cwd()` 并通过 port 注入 `clock`/`ids`/`defaultCwd`，新增 `parseAssistantPlan`（支持 fenced JSON 提取、非法/禁令步骤过滤与 `branchAssist`/`joinAssist` 门控）；`packages/runtime/src/assistant/planner.spec.test.ts` 用 fake driver 验证通过。
- [x] **M5 · 子 Work 展开互斥** → ✅：`packages/protocol/src/case/evolve.ts` 在展开某 `work` 节点（`folded: false`）时自动折叠其余 `work` 节点，`RuntimeCanvasShell.tsx` 画布卡片提供 `Expand / Fold` 互斥开关；`decider.spec.test.ts` 与 Playwright 均已验证同时仅 1 张 Work 卡展开。
- [x] **M6 · Case 跨机 E2E** → ✅：`packages/engine/src/host.ts` 与 `packages/server/src/lifecycle.ts` 接通 Hub `federationRouter` 及远端 Work 状态回传 `syncRemoteWorkSummaries`；`tests/e2e/federation.e2e.test.ts` 新增 Hub 建 Case → `branch_add(nodeId=node-b)` → `branch_confirm` → Node B 落地 Work + Lease（Hub 零 Work/Lease）→ Hub 代理审批 Gate → 状态同步且不静默 land 的端到端测试。
- [x] **M7 · Lint 与 impact-map 清零** → ✅：清理 `packages/core` 与 `packages/runtime` 全部 12 处 Biome warnings，补齐 `tests/impact-map.json` 中 `sys-ops` / `assets` 测试映射；`pnpm check` 零 warning 退出码 0。

### 整改后复测门禁

- `pnpm check`：`tsc -b` + `biome check .`（0 errors, **0 warnings**）+ `check-core-purity` + `check-impact-map`（**0 warnings**）+ `test:fast`（11 files / 41 tests）→ **exit 0**
- `pnpm build:release` → **exit 0**
- `pnpm test:all` → **27/27 files / 78/78 tests 全绿**
- `docs/ACCEPTANCE-OVERNIGHT.md` → 已按诚实状态更新。

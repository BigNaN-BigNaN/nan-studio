# AGY 任务：一步到位本地 Web + 用 NaN-Studio 持续自研本仓

> 全文丢给 AGY orchestrator（建议 Neon 主导）。  
> 仓库：`D:\nan-studio`。  
> **目标**：人双击/一条命令即可本地 Web 登录，并且**用本平台对 `D:\nan-studio` 持续开发迭代自己**（dogfood），不是空壳页面。

---

## 0. 产品认知（禁止跑偏）

你要交付的是「**多 Agent 工程驾驶舱**」的自研闭环：

- Web：Inbox / Canvas / Drawer；Case 活树；灰卡确认；显式 Land  
- 默认单机零联邦壳（dev channel）；IM 不做  
- 跑 Agent/改代码可在本机 worktree；看与拍板在 Web  
- 权威：`docs/research/work-canvas-and-case-tree.md`、`hub-federation-and-remote-workspace.md`、`docs/REVIEW-OVERNIGHT.md`、`docs/design/14/15`、若已存在则含 `23`  
- 并行参考：`temp/prompt-draft-23-reliability-and-iteration.md`、`temp` 下其它提示（可一并落地 23，但**本任务主路径是 dogfood 可跑**）

**成功标准（人验收一句话）**：

> 打开 `cmd\start.bat` → 浏览器进 **好看且专业的** Studio → 已有「自研本仓」Case 活树可点 → 能挂本仓 worktree → 能走 Diff/Gate/Land（或明确模拟路径）→ Agent/`developer` 改本仓后用 `pnpm test:affected` 自检 → 每天可重复开新 Case 迭代。

**观感标准（人验收一眼）**：

> 打开 Web 不像「默认 Bootstrap / 紫渐变 AI 后台 / 纯灰表格工具」；品牌 **NaN** 在首屏有存在感；画布驾驶舱像一台精密仪器，而不是学生作业页。

---

## 1. 阶段总览（按序，可并行标出）

| 阶段 | 名称 | 必交付 | 依赖 |
|---|---|---|---|
| **P0** | 一键点火 | `cmd` 增强 + 本仓 Workspace 自动登记 + 富 demo/自研种子 | 无 |
| **P0.5** | **整体 UI 视觉升级** | 设计 token + 全局壳 + 画布/Inbox/Drawer 视觉；见 §1.5 | 可与 P0/P1 并行，**P6 前必须完成** |
| **P1** | 可体验活树 | 种子 Case 含灰卡/Wait/Join/Gate 叙事；Canvas 可确认开跑 | P0 |
| **P2** | 真改本仓 | isolation=worktree（或 canvas parallel）挂本仓；两段 Diff；显式 Land；禁静默 land | P0 |
| **P3** | 关 Dogfood 挡路 Bug | REVIEW **B1 B2 B3** + M1/M2 至少做完影响日常体验的部分 | 可与 P1 并行 |
| **P4** | 真引擎通路 | 文档+配置：本机 agy/cursor 等如何接到 `developer`/`orchestrator`；无 Key 时诚实降级 | P2 |
| **P5** | 持续迭代操作系统 | 自研 Case 模板库、`nan dogfood` CLI、runbook、与 23 DoD 对齐；可选 CI | P1–P4 |
| **P6** | 验收包 | `temp/DOGFOOD-ACCEPTANCE.md`（含 **UI 观感清单**）+ cmd 说明；`pnpm check`/`test:all` 绿 | 全部 |

---

## 1.5 P0.5 · 整体界面必须好看（一等需求，不是抛光可选项）

主改：`apps/web/src/styles.css`、`App.tsx`、各 `views/*`（尤其 `RuntimeCanvasShell`、`OverviewView`、登录门）。可小幅调结构，**不破坏** Inbox | Canvas | Drawer 信息架构。

### 1.5.1 视觉方向（定死，避免 AI 套娃脸）

选定一个清晰方向并写进 CSS 变量（推荐）：

> **「石墨仪器台 / Graphite Instrument」**  
> 深石墨底 + 面板灰 + **唯一强调色琥珀 `#e6a23c`** + 精密等宽编号；工程驾驶舱气质。  
> **完整规格与三张预期图说明**见 [`temp/web-ui-interaction-spec.md`](web-ui-interaction-spec.md)（导航 Desk+Canvas 主轴，以此为准）。

强制：

- 定义完整 CSS 变量：`--bg` `--surface` `--text` `--muted` `--accent` `--danger` `--ok` `--gate` `--wait` `--ask` `--draft` `--border` `--font-ui` `--font-display` `--font-mono`
- **字体**：有表现力的组合，**禁止**默认栈只有 Inter / Roboto / Arial / system-ui 了事。建议：UI 用 `IBM Plex Sans` 或 `Source Sans 3`；Display/品牌用有性格的（如 `Instrument Sans` / `Schibsted Grotesk` / `Space Grotesk`）；Mono 用 `IBM Plex Mono` / `JetBrains Mono`。用 `@fontsource` 或 Google fonts 本地化到构建，离线可开。
- **背景**：禁止死平单色整页；用极轻网格/噪点/径向暗角或纵向微渐变做「台面」氛围（克制，不要赛博霓虹雨）。
- **品牌**：顶栏或登录页 **NaN** 必须是可识别的主信号（字标/徽标），不能只剩小号 muted 文字。
- **动效**：至少 2～3 个有意动作（例如：页面进入淡入、选中节点边框/脊光过渡、Inbox 新项轻微高亮、抽屉展开 height/opacity）。禁止无意义闪烁。

### 1.5.2 禁止清单（违反视为 UI 未完成）

- 紫配白 / 紫到靛蓝大渐变「AI SaaS」脸  
- 暖奶油底 + 衬线大标题 + 陶土橙（另一套 AI 套娃）  
- 报纸细线密栏、零圆角复古报排  
- 默认「处处卡片 + 多层阴影 + rounded-full 胶囊」堆砌  
- 英雄区贴纸/徽章乱飞（本产品是工具壳，不是营销落地页）  
- Emoji 当图标体系  
- 无障碍对比度崩溃（正文与底对比不足）

### 1.5.3 按表面验收

| 表面 | 要求 |
|---|---|
| **登录门** | 有品牌、有短说明、输入区干净；一张构图，不要仪表盘感 |
| **顶栏** | 通道 pill、buildId、导航清晰；当前页有状态；Federation 仅启用时出现 |
| **Overview** | 列表/Inbox 分层清楚；空态有好看的 CTA（引导 seed），不是一片白 |
| **Canvas 壳** | 三栏比例舒适（建议 Inbox 窄、Canvas 主、Drawer 可读宽）；节点卡有状态脊；选中态明确；连线不脏 |
| **灰卡 draft** | 与正式卡一眼可分（虚线/降透明度/角标），精致不要「半残」 |
| **Gate / Wait / Ask** | 颜色语义分词（拍板/投喂/答复），Inbox 分组标题有设计感 |
| **Diff / Land** | Diff 区等宽可读；Land 危险操作有重量感（确认层），不要像普通小按钮 |
| **Blueprint / Settings / Federation** | 同一设计系统，禁止一页一个皮肤 |

### 1.5.4 交付物

- 升级后的 `apps/web` 视觉（`pnpm build:release` 后 `dist/web` 一致）  
- `temp/DOGFOOD-ACCEPTANCE.md` 增加 **UI 截图要点清单**（文字勾选即可，可附 `temp/ui-notes.md` 说明选的强调色与字体）  
- Playwright 选择器尽量靠 `data-testid` 稳定，不靠脆弱 class 文案颜色  

### 1.5.5 与功能的关系

- UI 升级**不得**毁掉 T4 e2e；改完重跑 `tests/e2e/web/**`  
- B1 latch 语义与好看同时做：latch 用独立徽章，**不要**用整卡染色冒充 isolation 模式

---

## 2. P0 · 一步到位点火（最优先）

### 2.1 增强 `cmd/`（Windows）

在现有 `cmd/start.bat` `stop.bat` `web.bat` `status.bat` 上扩展：

| 脚本 | 行为 |
|---|---|
| `cmd/start.bat` | 起 **dev** server → 确保本仓 Workspace 已登记 → 跑 **自研种子**（若尚无）→ 签 ticket → 开浏览器 → 打印「下一步点 Canvas」 |
| `cmd/stop.bat` | 停 server（保持） |
| `cmd/seed.bat` | 仅灌/刷新自研种子 Case（幂等） |
| `cmd/dogfood.bat` | 别名：start + 打开 Canvas 深链说明（若 Web 支持 `?view=canvas&case=` 则带上） |

约束：

- 默认 `NAN_CHANNEL=dev`，**永不**写 `~/.nan-studio`（prod）  
- 仓库根用 `%~dp0..`  
- 失败时打印可读原因（server 未起 / ticket 失败 / 无 pnpm）

### 2.2 本仓 Workspace 自动登记

实现一条稳定命令（CLI 或 seed 内）：

```text
workspaceId 建议：nan-studio-self
rootPath    = 仓库绝对路径（解析 cmd 上级目录，勿写死 D:）
isolation   = worktree（若环境不支持则降级 serial/direct 并在 Web 提示）
title       = NaN-Studio (self-host)
```

写入 **dev home** 下配置（`workspaces.json` 或现有 config put API），热更新后 `getWorkspaceTopology` 可用。

若缺少 `nan config`/`workspace register` 子命令：**补上最小 CLI**（或 seed 用 client.dispatch/config API）。

### 2.3 富种子替代瘦 `nan demo`

扩展 `nan demo` 或新增 `nan dogfood seed`（推荐独立，避免弄坏旧 demo 测试）：

**幂等**：相同 `caseId`（如 `case:self-host-boot`）已存在则跳过或 `--force` 重建。

种子内容建议：

1. **Case** `Self-host NaN-Studio`  
   - `defaultWorkspaceId` = 本仓  
   - `canvasIsolation` = `parallel`  
   - `branchAssist`/`joinAssist` = `propose`  
2. **灰卡树（可先 draft 或已 confirm 一版）** 至少：  
   - N0 root（orchestrator）  
   - N1 work「修 Web latch 语义 (REVIEW B1)」  
   - N2 work「助理删分支闸 (REVIEW B2)」  
   - N3 wait「等人确认引擎 API Key / 本机登录」  
   - N4 join「集成验证 + 显式 Land」dependsOn N1,N2（及 N3 若需要）  
3. 可选：一条 **已 start 的 simulated Work**（带 gate）方便立刻点 Diff/Approve（无 git 时用 simulated；有本仓 git 则挂 lease）

Web 打开后 **Canvas 选中该 Case 即有东西可点**，禁止只给空 Overview。

### 2.4 深链 / 空态引导

- 空 Inbox/空 Case 时 Overview/Canvas 显示 CTA：「运行 cmd\seed.bat」或一键 seed 按钮（调 API）  
- 若易实现：登录后 `?view=canvas` 默认进画布  

---

## 3. P1 · 活树可玩

- Canvas：对种子 Case 可 `branch_add` / `join_add` / 删（人）/ confirm  
- Wait 可投喂；Inbox 能看到 wait/draft/gate  
- **P3-B1**：latch UI 勿用 isolation 冒充红黄绿（见 REVIEW）  
- **P3-M2**：Inbox 按 Gate/Wait/Ask/draft 分组（至少 UI 分组）  
- **P3-M1**：边布局读 edges（至少 join/wait 连线可见）

---

## 4. P2 · 真对本仓改代码

1. 从种子 work 或 Web「挂 Lease」：`lease.mount` → workspace `nan-studio-self`  
2. 两段式 Diff：Summary → 点文件才 file  
3. Gate 批准写 `decision_chain`  
4. **Land 必须二次确认**；无自动 land  
5. Land 后主仓可见提交/合并结果（按 07 landing 模式）  
6. Windows 路径、`.nan-worktrees` 位置符合 07；失败有明确错误  

无本仓 git 时：seed 检测并提示 `git init`/`git status`；不要假装 Land 成功。

---

## 5. P3 · Dogfood 挡路缺陷（与 REVIEW 对齐）

必须关：

| ID | 项 |
|---|---|
| B1 | latch UI 语义 |
| B2 | 助理 `branch_remove` 默认禁 |
| B3 | 联邦摘要收紧（即使 dogfood 单机，也别留错误协议；单机可先修类型/DTO 与测试） |

应当关（体验）：M1 布局、M2 Inbox 分组、M5 展开互斥。  

Planner M4：至少注入 clock/cwd port + 正式一点的计划输出，避免 dogfood 时 orchestrator 完全不可用。

参考：`docs/REVIEW-OVERNIGHT.md`、`.nan-studio/prompts/fix-from-overnight-review.md`。

---

## 6. P4 · 真引擎（诚实可配）

1. 文档：`docs/runbooks/dogfood-self-host.md`  
   - 如何配置 `developer`/`orchestrator` 使用本机 agy 或其它已装 CLI  
   - 无 Key：仅 simulated + 人工改码，仍可走 Case/Lease  
2. Settings 或 config 示例：`config/agents` 覆写片段（dev home 或 repo `config/` 层，按 10）  
3. ACCEPTANCE/NOTES 标明：联网引擎 ⚠️ 直到用户本机冒烟  

禁止：把替身测标成「四家 CLI 完成」。

---

## 7. P5 · 持续迭代「操作系统」

### 7.1 自研 Case 模板库（builtin 或 seed 包）

至少 3 个模板（灰卡 JSON/Flow 均可）：

| 模板 id | 用途 |
|---|---|
| `self/fix-bug` | 单缺陷：reproduce → fix → test:affected → gate → land |
| `self/feat-slice` | 小功能：design 摘录 → implement → check → gate → land |
| `self/review-batch` | 一批 REVIEW 项：多 branch + join |

Web 或 CLI：`nan dogfood new --template self/fix-bug --title "..."`

### 7.2 迭代闭环（写进 runbook）

```text
每天/每需求：
  1. cmd\start.bat（若未起）
  2. nan dogfood new --template …   或 Web 选模板
  3. Canvas 确认灰卡 / 调 nodeId（单机可忽略）
  4. 分支 Work 挂本仓 lease，Agent 或人改代码
  5. Gate：Diff + 人拍板；Land 显式
  6. Agent 交卷：pnpm test:affected；合并前 pnpm check
  7. Case 归档 / 开下一张
```

### 7.3 与 23 对齐

若 `docs/design/23-reliability-and-iteration.md` 尚无：按 `temp/prompt-draft-23-reliability-and-iteration.md` **一并起草**（可同一 orchestrator 任务）。  
Dogfood DoD = 23 DoD；`AGENTS.md` 加一行指向 dogfood runbook + 23。

### 7.4 可选 CI

`.github/workflows/ci.yml`：`pnpm check` + `test:all`（ubuntu）。不挡 P0–P2。

---

## 8. 文档交付（必须）

| 文件 | 内容 |
|---|---|
| `docs/runbooks/dogfood-self-host.md` | Day-0 到 Day-N；cmd 用法；种子；模板；引擎；故障（ticket/lock/worktree） |
| `temp/DOGFOOD-ACCEPTANCE.md` | 对照 P0–P6 逐项 ✅/⚠️/❌ + 人工点击路径 |
| 更新 `docs/ACCEPTANCE-OVERNIGHT.md` 或加注 | 指向 dogfood runbook；瘦 demo 与富 seed 区别 |

---

## 9. 明确不做

- IM / 公网联邦表演（单机 dogfood 优先；联邦保留已有能力即可）  
- 重写 monorepo / 推翻 7+3  
- 深度蓝图引脚大编辑器（可保持 ⚠️）  
- 静默 land、默认 prod home、默认开联邦壳  

---

## 10. 执行纪律

1. Todo 按 P0→P6；P0 当天必须可点  
2. 每完成阶段更新 `temp/DOGFOOD-ACCEPTANCE.md`  
3. `pnpm check` 与关键 e2e/playwright 保持绿；新增 seed/dogfood 测（至少 CLI 幂等 + 一则 Web 打开有 Case）  
4. 结束输出：启动三步、种子 CaseId、已知缺口  

---

## 11. 粘贴头

```text
按 D:\nan-studio\temp\prompt-dogfood-self-host-nan-studio.md 执行。
目标：一步到位本地 Web + 用 NaN-Studio 对 D:\nan-studio 持续自研（dogfood）+ 整体界面必须好看（P0.5 石墨仪器台，禁紫渐变/AI套娃脸）。
优先 P0 一键 start+本仓 Workspace+富种子；P0.5 设计 token/字体/画布壳视觉；P2 worktree/Diff/Land；关 REVIEW B1/B2；runbook + temp/DOGFOOD-ACCEPTANCE.md（含 UI 观感清单）。
默认 dev；不做 IM；不静默 land。可一并 design/23。
```

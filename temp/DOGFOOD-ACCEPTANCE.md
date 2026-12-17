# Dogfood Self-Host 验收报告（temp/DOGFOOD-ACCEPTANCE.md）

> 依据：`temp/prompt-dogfood-self-host-nan-studio.md`、`docs/design/23-reliability-and-iteration.md §8`（诚实验收铁律）、`docs/REVIEW-OVERNIGHT.md`。
> **通道声明**：全部自研命令默认走 `dev` 通道（`~/.nan-studio-dev`，端口 `47220`），绝不触碰 `prod`（`~/.nan-studio`）。

---

## 1. P0–P6 阶段交付状态

| 阶段 | 内容 | 状态 | 落点与验证证据 | 诚实备注 / 限制 |
|---|---|---|---|---|
| **P0** | 一键点火 + 本仓 Workspace + 富种子 | ✅ | `cmd/{start,seed,dogfood,web,stop,status}.bat`、`apps/cli/src/commands/{workspace,dogfood,web}.ts`；`nan workspace register` 幂等登记 `nan-studio-self`（自动解析根目录，检测 `.git` 决定 `worktree` 或降级 `serial`）；`nan dogfood seed` 幂等灌入 `self-host-boot` + `work-self-host-gate`；T3 `dogfood.e2e.test.ts` 验证通过 | 若主仓无 git 历史或处于未初始化目录，CLI 会诚实警告并降级 `serial` |
| **P0.5** | 石墨仪器台（Graphite Instrument）视觉升级 | ✅ | `apps/web/src/styles.css`、`main.tsx`、`App.tsx`、`components/Icons.tsx`、`StudioContext.tsx`、全部 `views/*`；本地打包 `@fontsource/{syne,ibm-plex-sans,ibm-plex-mono}`；暖石墨底 `#12141a` + 琥珀强调色 `#e6a23c` + Topbar `NaN / Desk / Canvas / More` IA + 默认路由（有活动 Case 进 Canvas）；T4 Playwright 验证通过 | 对齐 `temp/web-ui-interaction-spec.md` 与三张 mock |
| **P1** | 可体验活树 + Inbox 分组 + 深链 | ✅ | `StudioContext.tsx` 支持 `?view=canvas&case=self-host-boot` 深链；`OverviewView` 与 `RuntimeCanvasShell` 空态提供一键 **Seed Self-Host Case**；Inbox 按 `拍板·Gate / 投喂·Wait / 答复·Ask / 确认规划·Draft` 分组联动 Drawer；Canvas 边布局与 Wait 虚线边正常 | 无 |
| **P2** | 真改本仓（worktree / 两段 Diff / 显式 Land） | ✅ | Drawer 支持挂载本仓 Lease（`Mount worktree Lease`）、两段式 Diff（先 `diff/summary`，点文件才拉取 `diff/file`）、`decision_chain` 审批、`.land-confirm-box` 二次确认显式 Land；T4 Playwright 在真实 sandbox git repo 中验证通过 | 禁止静默 `lease.land` |
| **P3** | 关闭 REVIEW 挡路缺陷（B1/B2/B3 + M1–M7） | ✅ | B1（`isolation-mode` 与 `isolation-latch` 分离，默认 `idle`）、B2（助理 `branch_remove`/`join_remove` 返回 `FORBIDDEN`）、B3（显式 `FederatedNodeSummaryDto` + 严格事件白名单）、M1–M7 均在 `docs/REVIEW-OVERNIGHT.md §7` 落地且在本轮回归中保持全绿 | 无 |
| **P4** | 真实引擎通路与诚实降级文档 | ⚠️ | `docs/runbooks/dogfood-self-host.md §5` 给出 `nan engine probe` 与 `dev` home `~/.nan-studio-dev/config/agents/{developer,orchestrator}.md` 覆写片段及无 Key 降级说明 | **未在本机用真实联网付费 Key / 已登录外部 CLI 做实网冒烟**（自动化测试使用 fake engines，按 23 §8 严禁标 ✅） |
| **P5** | 持续迭代 OS（模板库 + Runbook + 23 对齐） | ✅ | CLI 与 Web 共用 3 套模板（`self/fix-bug`、`self/feat-slice`、`self/review-batch`）；`nan dogfood new` 与 Web 下拉即开 Case；`docs/runbooks/dogfood-self-host.md`、`AGENTS.md`、`docs/ACCEPTANCE-OVERNIGHT.md` 已对齐 `docs/design/23` | `.github/workflows/ci.yml` 已存在；公网 runner 需推送 GitHub 后触发 |
| **P6** | 验收包与全门禁全绿 | ✅ | 本文档 + `temp/ui-notes.md` + `tests/e2e/dogfood.e2e.test.ts` + 扩展 T4 Playwright；`pnpm check`、`pnpm build:release`、`pnpm test:all` 全部 exit 0 | 见 §4 实测门禁记录 |

---

## 2. UI 观感验收清单（对齐 `web-ui-interaction-spec.md §6` 一眼验收）

### 2.1 一眼验收 & 禁用清单核查
- [x] **顶栏 NaN 是主信号**：大号 `Syne` 字标 **NaN | Studio** + `dev` 琥珀通道标 + `buildId` 等宽标
- [x] **非 Inter 独苗；强调色为琥珀**：`Syne`（Display）+ `IBM Plex Sans`（UI）+ `IBM Plex Mono`（代码/ID/Diff）全部离线打包进 `dist/web/assets/*.woff2`；唯一主强调色 `--accent: #e6a23c`
- [x] **Canvas 为默认主舞台；Inbox 四组可见**：存在活动 Case 自动进入 Canvas 三栏（`244px Inbox | flex Map | 416px Drawer`），空库自动进 Desk 空态 CTA；Inbox 分组 `拍板 · Gate` / `投喂 · Wait` / `答复 · Ask` / `确认 · Draft` 完整可见
- [x] **选中琥珀脊；draft ≠ 正式卡**：节点左状态脊分色；选中节点 2px `#e6a23c` 边框且与 Inbox 双向高亮；Draft 虚线降透明；底栏提供「确认并开跑 ›」实心琥珀主按钮
- [x] **无紫渐变 / 无胶囊海 / 无 AI 套娃脸**：暖石墨 `#12141a` + `#1a1d26`，无紫靛渐变、无暖奶油衬线营销页、无圆角胶囊堆砌、无 Emoji 图标

### 2.2 按表面逐项核查
- [x] **Login（登录门）**：居中单构图（大号 `NaN Studio` + 短说明 + 锁 icon Bearer 输入 + 实心琥珀 `Sign In` + `cmd\web.bat` 提示），无侧栏无仪表盘
- [x] **Topbar（顶栏）**：`NaN Studio` + `Desk` / `Canvas` 主导航（2px 琥珀激活下划线）+ `More ▾`（Agent Center / Blueprints / Settings）+ `Federation`（仅启用时出现）
- [x] **Desk（原 Overview）**：左栏全局 Inbox 动词分组；右栏轻行列表（Recent Cases / Recent Works）+ 空态「灌入自研种子」CTA + C0 Quick Chat
- [x] **Canvas 驾驶舱**：三栏比例舒适；正交连线带箭头（Wait 虚线琥珀色）；B1 `isolation-mode` 与 `isolation-latch`（`idle|green|yellow|red`）分离展示；Drawer Stage 1 苔绿脊 / Stage 2 雾蓝脊 + Decision Chain 竖轨 + 重型砖红框 `Land... -> Confirm Land`（视觉重于 `Approve Gate`）
- [x] **其它页（Agents / Blueprints / Settings / Federation）**：全部复用同一暖石墨 + 琥珀 token，无混合皮肤

---

## 3. 人工点击验收路径（3 分钟走通）

1. **一键启动**：在 `D:\nan-studio` 双击或运行 `cmd\start.bat`
   - 预期：自动使用 `dev` 通道（端口 `47220`），登记 `nan-studio-self`，灌入 `self-host-boot` 与 `work-self-host-gate`，浏览器直接打开 `/?view=canvas&case=self-host-boot`。
2. **体验活树与 Inbox**：
   - 在 Canvas 查看 `Self-host NaN-Studio`：可见 N0 `root` → N1/N2 虚线斜纹灰卡 → 琥珀虚线 `wait_blocks` → N4 汇总 `join` 灰卡；
   - 在工具栏确认 `mode: parallel` 与 `latch: idle` 分离；
   - 点击左栏 `确认规划 · Draft` 中任意一项，Drawer 自动进入 Draft 编辑面板，点击 **Confirm Draft** 转为正式分支；
   - 点击 `投喂 · Wait` 项，输入确认信息并 **Feed Wait Arm**；
   - 点击 `拍板 · Gate` 中的 `Self-Host Gate & Diff Walkthrough`，在 Drawer 点击 **Approve Gate**，观察 `Decision Chain` 记录 `approved`。
3. **每日开新任务**：
   - 切到 Overview 或在 Canvas 顶栏 `+ Template...` 选择 `self/fix-bug`，或终端执行：
     `pnpm nan dogfood new --template self/fix-bug --title "Fix item"`
   - 在真实 git 分支挂载 worktree Lease → 改码后跑 `pnpm test:affected` → Drawer 审阅两段式 Diff → 显式 `Land... -> Confirm Land` 合回。

---

## 4. 门禁实测记录

- `pnpm check`（`tsc -b` + `biome check .` 208 files / **0 errors, 0 warnings** + `check-core-purity: OK` + `check-impact-map: OK` + `test:fast` **11 files / 41 tests**）→ **exit 0**
- `pnpm build:release`（Vite 打包 `dist/web/` 含本地 `.woff`/`.woff2` 字体 + tsdown 打包 `dist/{cli,sys,server}.js`，零 `.node` 二进制）→ **exit 0**
- `pnpm test:all`（T0–T4 全量：含新增 `tests/e2e/dogfood.e2e.test.ts` 与扩展 Playwright `tests/e2e/web/canvas-and-review.e2e.test.ts`）→ **28/28 files、80/80 tests 全绿，exit 0**
- `pnpm test:affected --dry-run` → **exit 0**

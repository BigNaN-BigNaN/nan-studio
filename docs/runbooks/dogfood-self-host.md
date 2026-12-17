# Dogfood Runbook：用 NaN-Studio 自研迭代本仓库（Day-0 到 Day-N）

> 权威依据：[23 · 可靠稳定与可持续迭代基建 §7 / §10](../design/23-reliability-and-iteration.md)、[12 · 通道隔离](../design/12-channels-and-isolation.md)、[10 · 配置与 Agent](../design/10-configuration-and-agents.md)。
> **铁律**：本仓日常 dogfood 强制走 **`dev` 通道**（`~/.ns-dev`，端口 `47220`），永不触碰 `prod`（`~/.ns`，47120），也不要与 Vitest（`test` 通道）混用同一 home。

---

## 1. Day-0 一步到位点火（Windows & 跨平台）

### Windows 一键启动

```powershell
# 启动 dev server -> 登记本仓 Workspace (nan-studio-self) -> 灌入自研种子 -> 签 ticket 打开 Canvas 深链
cmd\start.bat
```

全部 `cmd\` 脚本（默认 `NAN_CHANNEL=dev`）：

| 脚本 | 行为 |
|---|---|
| `cmd\start.bat` | 自检 `pnpm` 与 `dist\web`，起 `dev` server，幂等跑 `nan dogfood seed`，签发 `/?view=canvas&case=self-host-boot` 一次登录链接并拉起浏览器 |
| `cmd\seed.bat` | 仅灌/检查自研种子（幂等；加 `--force` 可新建一版时间戳 Case；加 `--with-lease` 同时挂载 Walkthrough worktree） |
| `cmd\dogfood.bat` | 启动 `cmd\start.bat` 并打印常用模板命令 |
| `cmd\web.bat` | 重新签发一次性登录 ticket 打开浏览器（支持透传 `--next "/?view=canvas&case=self-host-boot"`） |
| `cmd\status.bat` | 查看当前 `dev` server 健康与 buildId |
| `cmd\stop.bat` | 优雅关闭 `dev` server |

### 跨平台 CLI

```bash
pnpm nan server start
pnpm nan dogfood seed --repo .
pnpm nan web --next "/?view=canvas&case=self-host-boot"
```

---

## 2. 本仓 Workspace 登记与 Worktree 隔离

`nan dogfood seed` 会自动登记（也可单独执行）：

```bash
pnpm nan workspace register nan-studio-self --path . --title "NaN-Studio (self-host)"
pnpm nan workspace topology nan-studio-self
```

默认配置：
- `isolation`: 检测到 `.git` 时默认 **`worktree`**（worktree 目录位于主仓同级 `.nan-worktrees/<slug>/<leaseId>`，分支前缀 `nan/dogfood/`，`carry: "move"`）；若目录无 `.git`，自动降级为 `serial` 并输出提示。
- `landing`: `mode = "merge_local"`、`style = "squash"`、`verifyCommand = "pnpm check"`。
- **永不静默 Land**：必须通过 Web Drawer `Land... -> Confirm Land` 二次确认或显式执行 `pnpm nan workspace lease land <leaseId>`。

---

## 3. 富自研种子 vs 瘦 `nan demo`

| 命令 | 定位 | 产物 |
|---|---|---|
| `pnpm nan demo` | 最小快速演示（旧 test 兼容） | 随机后缀 `demo-case-*` + `demo-work-*` |
| `pnpm nan dogfood seed` | **Dogfood 自研富种子（幂等）** | Workspace `nan-studio-self` + Case `self-host-boot`（含 N1/N2 灰卡分支、N3 阻塞 Wait、N4 Join 灰卡）+ 已推进至 Gate 的 `work-self-host-gate` |

在 Web 空态页（Overview / Canvas）也可直接点击 **Seed Self-Host Case** 一键注入，效果等价。

---

## 4. Day-N 持续自研迭代闭环

### 内置自研 Case 模板

| 模板 ID | 适用场景 | 拓扑结构 |
|---|---|---|
| `self/fix-bug` | 单缺陷修复 | `Reproduce & Isolate` + `Implement Fix & Tests (Gate)` -> `Verify pnpm test:affected & Land` |
| `self/feat-slice` | 小功能垂直切片 | `Design Audit` + `Wait: Confirm Spec` -> `Implement Slice (Gate)` -> `Check & Land` |
| `self/review-batch` | 批量 REVIEW 整改 | `Batch A (Core/Protocol)` + `Batch B (Web/UX)` -> `Batch Integration & Honest Acceptance` |

每日循环：

```text
1. cmd\start.bat（若尚未启动；或直接进已打开的 Web）
2. 创建新任务 Case：
   pnpm nan dogfood new --template self/fix-bug --title "Fix <issue>"
   （或在 Web Overview / Canvas 工具栏下拉选择模板）
3. 在 Canvas 确认灰卡（Confirm），或给 Wait Arm 投喂约束说明
4. 给工作分支 Work 挂载本仓 Worktree Lease（Web Drawer 点击 Mount Lease，或 CLI `nan workspace lease mount nan-studio-self --work <workId>`）
5. 由 Agent（developer）或人工在 worktree 内改码，并执行：
   pnpm test:affected
6. 在 Web Inbox / Drawer：
   - 查看两段式 Diff（Summary -> 点文件才拉取 patch）
   - 审批 Gate（Approve Gate，写入 decision_chain）
   - 确认无误后点击 Land... -> Confirm Land 显式合回主仓
7. 合回前执行硬门禁：pnpm check
8. 关闭/归档 Case，开下一张任务
```

---

## 5. P4 · 真实外部引擎接入与诚实降级

### 5.1 探测本机已安装 CLI

```bash
pnpm nan engine probe
```

输出会逐项报告 `agy`、`cursor`、`codebuddy`、`codex`、`native` 的可用状态与版本。

### 5.2 在 dev home 覆写 Agent 配置

不要修改仓库默认 builtin 源码，直接在 **`~/.ns-dev/config/agents/`**（或 `<工作区>/.ns/agents/`）新增覆写文件（立即热更新，仅作用于 `dev` 通道）。

示例 1：`~/.ns-dev/config/agents/developer.md`（绑定本机 `agy` 或 `codex`）：

```markdown
---
schemaVersion: 1
name: Developer (Self-Host)
engine: agy
permission: auto
description: Self-host developer bound to local agy CLI
---
You are Developer working inside a NaN-Studio git worktree for D:/nan-studio.
Follow AGENTS.md 7+3 dependency boundaries and always run pnpm test:affected before reporting done.
```

示例 2：`~/.ns-dev/config/agents/orchestrator.md`（将流程编排师绑定到本机已登录 CLI）：

```markdown
---
schemaVersion: 1
name: 流程编排师
engine: codex
permission: read_only
studioAccess:
  - config.write:flows
  - config.write:agents
description: Local orchestrator for NaN-Studio dogfood planning
---
You are the NaN-Studio Orchestrator. Propose draft Case branches and joins; never execute lease.land silently.
```

> Windows 提示：若 `agy` 不在默认 `PATH`，可设置环境变量 `NAN_AGY_BIN` 指向 `agy.cmd` 或可执行文件绝对路径；若使用 `native` 引擎，需在 `~/.ns-dev/config/settings.json` 配置 `providers` 并设置对应 `apiKeyEnv`。

### 5.3 无 API Key / 未登录外部 CLI 时的诚实降级

- 未配置外部 CLI 登录态或 Key 时，`nan dogfood seed` 与 `work-self-host-gate` 使用 `simulated` 执行器跑通全链路；
- 仍可使用 `nan workspace lease mount` 在真实 `.nan-worktrees/` 隔离目录中**人工改码**，再走 Web 两段式 Diff、Gate 拍板与显式 Land；
- **禁止**把 fake/simulated 测试结果标注为「真实联网四家 CLI 已验收」。

---

## 6. 常见故障排查

| 现象 | 排查与恢复 |
|---|---|
| `cmd\start.bat` 提示 `studio.lock` 占用 | 运行 `cmd\status.bat` 或 `pnpm nan server status`；确认无存活实例后重试，切勿多进程同时指向同一 `--home` |
| 浏览器提示 `Authentication Required` 或 Cookie 失效 | 运行 `cmd\web.bat --next "/?view=canvas&case=self-host-boot"` 重新签发一次性 ticket URL |
| 提示 `git` 非仓库或 worktree 挂载失败 | 在仓库根目录确认 `.git` 存在与 `git status` 正常；无 `.git` 时 `workspace register` 会诚实降级 `serial` |
| 存在孤儿 worktree 占用磁盘 | `pnpm nan workspace orphans nan-studio-self` 查看 → 先快照清理 `pnpm nan workspace gc <path> --mode snapshot` |
| Windows 路径 / `dist\web` 未构建 | `cmd\start.bat` 会检查 `dist\web\index.html`，也可手动执行 `pnpm build:release` 后重开服务 |
| `settings.channels` 报错 `CONFIG_FEATURE_UNAVAILABLE` | IM 渠道（Doc 21）故意保持未实现占位，请保持 `channels: []` |

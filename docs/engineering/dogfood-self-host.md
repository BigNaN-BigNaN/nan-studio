# 用 NaN-Studio 开发本仓库

> 参见[验收要求](./delivery.md)、[通道隔离](../specs/07-channels-and-release.md)与[工作区配置](../architecture/09-configuration-and-assets.md)。
> **铁律**：本仓日常 dogfood 强制走 **`dev` 通道**（`~/.ns-dev`，端口 `47220`），永不触碰 `prod`（`~/.ns`，47120），也不要与 Vitest（`test` 通道）混用同一 home。

---

## 1. 首次启动与初始化

### Windows 启动

```powershell
# 启动开发服务并打开首页。需要示例规划时再执行后两步。
cmd\start.bat
cmd\seed.bat
cmd\web.bat --next "/?view=canvas&plan=self-host-boot"
```

全部 `cmd\` 脚本（默认 `NAN_CHANNEL=dev`）：

| 脚本 | 行为 |
|---|---|
| `cmd\build-dev.bat` | 双击重新编译 Web，启动或空闲时重启本机 dev。看到「dev 已就绪」后打开或刷新[开发工作台](http://127.0.0.1:47220/)。固定使用 `~/.ns-dev`，编译失败时保留现有服务。命令行可加 `--no-pause` 跳过按键等待 |
| `cmd\start.bat` | 检查 Web 构建产物，启动或复用开发服务并打开首页。示例数据由 `cmd\seed.bat` 单独初始化 |
| `cmd\seed.bat` | 仅灌/检查自研种子（复用已有规划。加 `--force` 可新建一版时间戳规划；加 `--with-lease` 同时挂载 Walkthrough worktree） |
| `cmd\dogfood.bat` | 启动 `cmd\start.bat` 并打印常用模板命令 |
| `cmd\web.bat` | 签发 24 小时内可复用的登录链接并打开浏览器（支持透传 `--next "/?view=canvas&plan=self-host-boot"`） |
| `cmd\status.bat` | 查看当前 `dev` server 健康与 buildId |
| `cmd\stop.bat` | 优雅关闭 `dev` server |

### 跨平台 CLI

前两条命令在无网页环境可独立完成。第三条只在需要浏览器查看时使用。外部脚本的建图、确认与读回示例见[无网页操作](../guides/headless.md)。自举模板分步保存，遇到半成品先核对节点和目标工作区。复用同名规划不会重放缺失步骤。

```bash
pnpm nan server start
pnpm nan dogfood seed --repo .
pnpm nan web --next "/?view=canvas&plan=self-host-boot"
```

---

## 2. 本仓 Workspace 登记与 Worktree 隔离

`nan dogfood seed` 会自动登记（也可单独执行）：

```bash
pnpm nan workspace register nan-studio-self --path . --title "NaN-Studio (self-host)"
pnpm nan workspace topology nan-studio-self
```

命令行登记行为见 `apps/cli/src/commands/workspace/workspace.ts`。重复初始化会复用已有示例规划，但仍会重新登记工作区，已有自定义设置时先核对配置。
- `isolation`: 检测到 `.git` 时默认 **`worktree`**（worktree 目录位于主仓同级 `.nan-worktrees/<slug>/<leaseId>`，分支前缀 `nan/`，`carry: "move"`）；若目录无 `.git`，自动降级为 `serial` 并输出提示。
- 默认登记不写入合入设置。需要自动校验时应另行配置。合入前仍需执行 `pnpm check`。
- **永不静默 Land**：必须通过 Web Drawer `Land... -> Confirm Land` 二次确认或显式执行 `pnpm nan workspace lease land <leaseId>`。

---

## 3. 自研示例与最小演示

| 命令 | 定位 | 产物 |
|---|---|---|
| `pnpm nan demo` | 最小快速演示（旧 test 兼容） | 随机后缀 `demo-plan-*` + `demo-work-*` |
| `pnpm nan dogfood seed` | **Dogfood 自研富种子（按标识复用示例）** | Workspace `nan-studio-self` + 规划 `self-host-boot`（含 N1/N2 灰卡分支、N3 阻塞 Wait、N4 Join 灰卡）+ 已推进至 Gate 的 `work-self-host-gate` |

初始化后检查工作区、示例规划和待审批工作是否可见。若目标规划已存在，先核对已有数据。

---

## 4. Day-N 持续自研迭代闭环

### 内置自研规划模板

| 模板 ID | 适用场景 | 拓扑结构 |
|---|---|---|
| `self/fix-bug` | 单缺陷修复 | `Reproduce & Isolate` + `Implement Fix & Tests (Gate)` -> `Verify pnpm test:affected & Land` |
| `self/feat-slice` | 小功能垂直切片 | `Design Audit` + `Wait: Confirm Spec` -> `Implement Slice (Gate)` -> `Check & Land` |
| `self/review-batch` | 批量 REVIEW 整改 | `Batch A (Core/Protocol)` + `Batch B (Web/UX)` -> `Batch Integration & Honest Acceptance` |

每日循环：

```text
1. cmd\start.bat（若尚未启动；或直接进已打开的 Web）
2. 创建新规划：
   pnpm nan dogfood new --template self/fix-bug --title "Fix <issue>"
   （已登记工作区且还没有规划时，也可以打开空画布选择模板）
3. 在 Canvas 确认灰卡（Confirm），或给 Wait Arm 投喂约束说明
4. 给工作分支 Work 挂载本仓 Worktree Lease（Web Drawer 点击 Mount Lease，或 CLI `nan workspace lease mount nan-studio-self --work <workId>`）
5. 由 Agent（developer）或人工在 worktree 内改码，并执行：
   pnpm test:affected
6. 执行 pnpm check，门禁通过后在工作台审阅：
   - 查看两段式 Diff（Summary -> 点文件才拉取 patch）
   - 审批 Gate（Approve Gate，写入 decision_chain）
7. 核对目标分支，获得明确授权后再确认合入。
8. 关闭或归档规划，开下一张任务
```

---

## 5. 外部引擎接入与离线演练

### 5.1 探测本机已安装 CLI

```bash
pnpm nan engine probe
```

输出会逐项报告 `agy`、`cursor`、`codebuddy`、`codex`、`native` 的可用状态与版本。

### 5.2 在 dev home 覆写 Agent 配置

不要修改仓库默认 builtin 源码，直接在 **`~/.ns-dev/config/agents/`**（或 `<工作区>/.ns/agents/`）新增覆写文件。前者属于开发通道，后者随项目共享。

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
You are the NaN-Studio Orchestrator. Propose draft Plan branches and joins; never execute lease.land silently.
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
| 浏览器提示「请登录后访问工作台」或 Cookie 失效 | 运行 `cmd\web.bat --next "/?view=canvas&plan=self-host-boot"` 重新签发临时登录链接 |
| 提示 `git` 非仓库或 worktree 挂载失败 | 在仓库根目录确认 `.git` 存在与 `git status` 正常；无 `.git` 时 `workspace register` 会诚实降级 `serial` |
| 存在孤儿 worktree 占用磁盘 | `pnpm nan workspace orphans nan-studio-self` 查看 → 核对持久化租约与实际目录，确认已无引用且获准后再快照清理 `pnpm nan workspace gc <path> --mode snapshot` |
| Windows 路径 / `dist\web` 未构建 | `cmd\start.bat` 会检查 `dist\web\index.html`，也可手动执行 `pnpm build:release` 后重开服务 |
| `settings.channels` 报错 `CONFIG_FEATURE_UNAVAILABLE` | IM 渠道故意保持未实现占位，请保持 `channels: []` |

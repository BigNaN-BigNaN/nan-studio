# GitHub 对标调研：自动化测试体系与按模块最小测试范围

> [!NOTE]
> **状态：已收敛进 [design/14-testing.md](../design/14-testing.md)，纳入第一版（R1）。** 本文保留为调研记录，不再维护；口径（分层 7+3、模块数、行号锚点、命令名等）以 design 文档为准。

> 本文为 NaN-Studio R0 开工前的专项调研结论，配套文档：
> - [TS 工程规范与 GoF 设计模式实践](ts-standards-and-gof-practices.md)
> - [测试 / 开发版与正式版本机隔离](local-multi-channel-isolation.md)
> - [npm 单包发布与自我更新](npm-self-update.md)
>
> 目标：
> 1. 完整覆盖 [设计总纲](../README.md) 规划的 R0–R5 全部 9 大功能模块与验收标准（AC）；
> 2. 能根据代码改动精准识别**受影响的功能模块与最小测试范围**，避免“全跑太慢”或“漏跑黑盒测试”。

---

## 1. GitHub 标杆项目对标矩阵

| 对标维度 | GitHub 标杆项目 | 对应 NaN-Studio 场景 | 可直接吸收的实践 |
|---|---|---|---|
| **Monorepo 分层与文件级增量测试** | [`vitest-dev/vitest`](https://github.com/vitest-dev/vitest) | 7+3 包的统一测试编排与快速增量回归 | 使用根 `vitest.config.ts` 的 `test.projects`（替代已弃用的 `vitest.workspace`）按包和层级划分项目；用 `vitest run --changed <base>` 沿静态 import 图跑受影响文件 |
| **包级拓扑受影响分析** | [`pnpm/pnpm`](https://github.com/pnpm/pnpm)<br>[`vercel/turborepo`](https://github.com/vercel/turborepo) | `protocol` / `core` / `engine` 改动触发下游包回归 | `pnpm --filter "...[origin/main]" test` 自动覆盖改动包及其下游依赖包；包规模扩大后再按需叠加 Turborepo 输入哈希缓存 |
| **纯核规格测试 + 属性测试** | [`event-driven-io/emmett`](https://github.com/event-driven-io/emmett)<br>[`dubzzz/fast-check`](https://github.com/dubzzz/fast-check) | `Decider` 转移规则与事件回放一致性（AC-8） | Emmett 的 `Given-When-Then` 规格单测范式；`fast-check` 的 `fc.commands` 随机指令序列模型测试，自动验证 `events.reduce(evolve, initial)` 与内存状态深等价 |
| **真实 Git / Worktree 沙箱测试** | [`git/git`](https://github.com/git/git)（`t/test-lib.sh`）<br>[`desktop/dugite`](https://github.com/desktop/dugite) | `sys-ops` Git 执行、`workspace` Worktree/Shadow/合回 | 在 `os.tmpdir()` 现建真实 Git 仓库，注入 `GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=/dev/null`、`GIT_CONFIG_SYSTEM=/dev/null`，完全屏蔽宿主 `~/.gitconfig` |
| **外部 CLI 离线契约与录屏回放** | Record / Replay Golden Fixtures（通用 CLI 测试范式） | 4 家外部 AI CLI（AGY / Cursor / CodeBuddy / Codex）适配 | **CI 与日常测试绝不调用真实外部模型/账号**；通过本地 Node Fake CLI 脚本模拟 NDJSON 流、超时、崩溃、子进程树与 `sessionId` 续接，配合真实录制样本（Golden Fixtures）做流解析回归 |
| **Web UI + WS 端到端测试** | [`microsoft/playwright`](https://github.com/microsoft/playwright) | `apps/web` 可视化工作台、审批流与 Diff Review | 独立 `BrowserContext` + 动态 `baseURL`，覆盖 `nan web` 一次性 ticket 换 Cookie、WS 断线重连补齐、`buildId` 更新提示与实时步骤轨道 |

---

## 2. 覆盖 NaN-Studio 全功能的 5 层测试金字塔

按「越底层越快、越稳定，越上层只验证跨进程/真实环境集成」原则，将全部预期功能分层落位：

| 层级 | 执行耗时 | 运行环境 | 覆盖的包与领域模块 | 核心验证内容 |
|---|---|---|---|---|
| **T0 · 纯核规格与属性测试** | 毫秒级（全同步、零 I/O） | Vitest（Node，无外部依赖） | `protocol`、`core`（`workflow` / `agent-run` / `workspace` 锁与租约规则 / `review` / `assets` / `assistant`） | `FlowIR` 线性/轻度/蓝图编译正反例；支配关系与重置候选集；全部 `decide` / `evolve` / `react` 的 Given-When-Then 表驱动用例；`fast-check` 随机指令回放深等价（AC-8） |
| **T1 · 内存引擎与协议契约测试** | 毫秒级（内存端口 + `FakeClock`） | Vitest（Node） | `engine`（邮箱、双通道广播、流合并、`InProcessStudioClient`） | 串行邮箱无竞态；落盘失败不广播不改状态（AC-10）；过期 `turnId` 静默忽略；`getWork → subscribe(afterSeq)` 任意时机接入一致；`subscribeStream(fromOffset)` 历史补发无缝接实时帧（AC-9） |
| **T2 · 真实基础设施集成测试** | 秒级（`tmpdir` 沙箱） | Vitest（Node，真实 SQLite / Git / Fake CLI） | `sys-ops`、`runtime`（持久化、引擎驱动、工作区隔离与合回） | `node:sqlite` WAL/乐观锁 `expectedSeq`/强杀后 `studio.lock` 自释放/`host.recovered` + `rehydrate`/迁移前自动备份；真实临时 Git 仓测 `worktree`/`shadow`/Windows Symlink 探测/`dirty-carry` 失败 `stash pop` 回滚/并行子 worktree/合回冲突与 `index.lock` 残留/孤儿扫描；Fake CLI + Golden NDJSON 测 4 家流解析、看门狗空闲超时、Windows `taskkill /t /f` 与 POSIX 进程组强杀 |
| **T3 · 进程级 Daemon & CLI 黑盒测试** | 数秒级（真实 `spawn` 子进程） | Vitest + `TestSandbox`（临时 home + 端口 0） | `server`、`apps/cli`（`gateway`、生命周期、鉴权、自更新） | CLI 自动拉起 server（AC-S1）；5 并发 CLI 抢锁只起 1 个 server（AC-S2）；强杀 server 后立即重拉（AC-S3）；Host/Origin/Token/一次性 Ticket 鉴权（AC-S4）；`buildId` 空闲自动重启与忙时「待重启」（AC-S5/S6）；`--non-interactive` 退出码（AC-11）；本地 Mock Registry 实测 `nan update` 升级与降级 |
| **T4 · Web + WS 端到端测试**（R2 起） | 十秒级 | Playwright（Chromium）+ `TestSandbox` | `apps/web` + `server` | 浏览器经 ticket 鉴权进入工作台；WS 实时事件折叠渲染；批准/打回/重试闭环；两段式 Diff 与多版本 Review；WS 断线按 `afterSeq` 补齐；server 升级后页面 `buildId` 变更刷新提示 |

### 2.1 R0–R5 里程碑测试准入基线
- **R0**：完整跑通 T0 + T1 + CLI `--memory --non-interactive`（T3 轻量切片），验收 [02-work-aggregate-r0.md §9](../design/02-work-aggregate-r0.md#L270-L289) 的 AC-1..AC-11。
- **R1**：补齐 T2（SQLite 持久化/恢复、Fake CLI 4 家驱动、锁调度）+ T3（常驻 server 生命周期 AC-S1..AC-S8、`nan update` 本地 Mock Registry）。
- **R2**：补齐 T2（真实 Git Worktree / Shadow / 合回 / 孤儿清理）+ T4（Playwright 最小 Web 工作台与 Diff Review）。
- **R3–R5**：新增模块一律同步在 T0 补齐 `Decider` 规格测试，在 `tests/impact-map.json` 注册模块映射。

---

## 3. 按功能模块识别「最小测试范围」架构

### 3.1 必须规避的行业盲区
仅靠 `vitest run --changed` **会漏测黑盒测试**：Vitest 通过 Vite 的静态模块 `import` 图推导受影响测试文件，但 T3 子进程测试（`spawn('node', ['apps/cli/dist/main.js'])`）与 T4 Playwright 浏览器测试不直接 `import` 业务源码，修改 `server`、`runtime` 或 `cli` 内部文件时静态图无法触达它们。

### 3.2 三层联动最小选测方案（无需重型 Nx）

采用 **Vitest 原生 `--changed` + pnpm 包级拓扑 + 声明式功能模块映射清单**：

1. **层 1 · 文件级静态图（覆盖 T0 / T1 / T2）**
   - 根 `vitest.config.ts` 用 `test.projects` 统一纳管所有包，开发期直接解析 TS 源码（对齐 D6）：
     ```ts
     import { defineConfig } from 'vitest/config';

     export default defineConfig({
       test: {
         projects: ['packages/*', 'apps/*'],
       },
     });
     ```
   - `vitest run --changed <baseRef>` 秒级定位直接或间接导入变更文件的单元测试。
2. **层 2 · 包级拓扑兜底（跨包导出/类型变更）**
   - `pnpm --filter "...[<baseRef>]" test:unit` 确保改动上游包（如 `protocol` / `core`）时覆盖所有依赖它的下游包。
3. **层 3 · 功能模块影响映射表（解决 T3 / T4 黑盒盲区）**
   - 在仓库维护 `tests/impact-map.json`，与 [docs/README.md §6](../README.md#L112-L125) 的 9 个领域模块一一对应：
     ```json
     {
       "fullTrigger": [
         "packages/protocol/src/kernel/**",
         "packages/engine/src/mailbox.ts",
         "packages/engine/src/aggregate-host.ts",
         "tsconfig.base.json",
         "pnpm-lock.yaml",
         "vitest.config.ts"
       ],
       "modules": {
         "workflow": {
           "sources": [
             "packages/protocol/src/flow/**",
             "packages/protocol/src/work/**",
             "packages/core/src/flow/**",
             "packages/core/src/work/**"
           ],
           "tests": [
             "packages/protocol/src/{flow,work}/**/*.test.ts",
             "packages/core/src/{flow,work}/**/*.test.ts",
             "tests/e2e/cli/workflow-*.e2e.test.ts"
           ]
         },
         "agent-run": {
           "sources": [
             "packages/protocol/src/run/**",
             "packages/core/src/run/**",
             "packages/runtime/src/engines/**"
           ],
           "tests": [
             "packages/core/src/run/**/*.test.ts",
             "packages/runtime/src/engines/**/*.test.ts",
             "tests/e2e/server/agent-run-*.e2e.test.ts"
           ]
         },
         "workspace": {
           "sources": [
             "packages/sys-ops/src/git/**",
             "packages/core/src/locks/**",
             "packages/core/src/workspace/**",
             "packages/runtime/src/workspace/**"
           ],
           "tests": [
             "packages/sys-ops/src/git/**/*.test.ts",
             "packages/core/src/{locks,workspace}/**/*.test.ts",
             "packages/runtime/src/workspace/**/*.test.ts"
           ]
         },
         "gateway-lifecycle": {
           "sources": [
             "packages/server/src/**",
             "apps/cli/src/attach/**"
           ],
           "tests": [
             "packages/server/src/**/*.test.ts",
             "tests/e2e/server/lifecycle-*.e2e.test.ts",
             "tests/e2e/server/auth-*.e2e.test.ts"
           ]
         },
         "self-update": {
           "sources": [
             "apps/cli/src/update/**",
             "packages/runtime/src/update/**"
           ],
           "tests": [
             "tests/e2e/cli/self-update-*.e2e.test.ts"
           ]
         }
       }
     }
     ```
   - 配套轻量调度脚本 `scripts/test-affected.ts`（约 60 行）：
     - 自动读取 `git diff --name-only <base>`（默认含未提交工作区变更）；
     - 命中 `fullTrigger` → 触发全量回归；
     - 否则输出命中的 **模块清单 + 合并去重后的最小测试文件集合**（文件级 `--changed` ∪ 模块映射 `tests`）；
     - 支持 `--module <name>` 手动指定单模块回归，以及 `--dry-run` 仅打印最小范围供开发者/Agent 确认。

### 3.3 日常与 CI 分档命令约定

| 命令 | 触发时机 | 覆盖范围 | 目标耗时 |
|---|---|---|---|
| `pnpm test:affected` | 每次开发改完代码、AI 自检 | `vitest --changed` + `impact-map` 命中模块 | 2–15 秒 |
| `pnpm test:module <name>` | 专注开发某一功能模块 | 指定模块的 T0–T3 全部用例 | 2–10 秒 |
| `pnpm test:fast` | pre-push / 快速 PR 校验 | 全量 T0 + T1 | < 5 秒 |
| `pnpm test:all` | PR 合并 / 发版前全量 CI | 全量 T0 + T1 + T2 + T3 + T4（含属性测试与跨平台矩阵） | 1–3 分钟 |

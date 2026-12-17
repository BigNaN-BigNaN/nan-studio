# 14 · 测试体系与按模块最小测试范围

> 依赖：[01 §11](01-kernel-and-events.md)、[12](12-channels-and-isolation.md)、[13](13-release-and-self-update.md)。R0 起生效，按里程碑逐层补齐（§3）。
> 合并 DoD、CI 矩阵、兼容样本目录与 dogfood 黄金路径见 [23 · 可靠稳定与可持续迭代基建](23-reliability-and-iteration.md)。
> 来源：[research/automated-testing-and-impact-selection.md](../research/automated-testing-and-impact-selection.md)。本文是收敛后的权威规格：模块表以 [README §6](../README.md) 为准（12 个模块，含 `cli` 与 `release`）。
> 各专题文档里的「测试要点」「验收标准」仍是该模块的用例清单；本文规定**日常怎么测**、分层、基础设施和选测机制。

---

## 1. 目标

1. 覆盖 R0–R5 全部模块与各文档中的验收标准（AC）；
2. 人与 Agent 日常只记少数命令，就能在秒级完成自检，同时不漏黑盒测试；
3. CI 和日常自动化测试**绝不调用真实的外部模型与账号**，也不碰宿主环境（12 §7）；
4. 与手工 dogfood（`pnpm nan` / 正式版 `nan`）分家：自动化走临时沙箱，dogfood 走开发版或正式版 home。

---

## 2. 日常开发画面（设计入口）

同一台机器上允许三件事并行，互不串台（通道细节见 [12](12-channels-and-isolation.md)）：

| 角色 | 入口 | 数据与端口 |
|---|---|---|
| 正式版 | 全局 `nan` | `~/.ns` · 47120 |
| 开发版 dogfood | `pnpm nan` | `~/.ns-dev` · 47220 |
| 自动化测试 | Vitest / Playwright | 临时 home · 端口 0 |

**硬规矩**：测完后正式版数据、宿主 `~/.gitconfig`、正在跑的正式版任务必须纹丝不动。

### 2.1 五幕日常路径

| 幕 | 你在做什么 | 怎么测 | 期望 |
|---|---|---|---|
| 1 · 改纯规则 | 改 `core` / `protocol` 状态机、编译规则 | 同目录 `*.spec.test.ts` / `*.prop.test.ts` → `pnpm test:affected` 或 `test:fast` | 毫秒～数秒；不拉 server、不建 Git |
| 2 · 改真干活 | 改 SQLite / Git / 假引擎 / 配置热更 | `*.int.test.ts`，经 `createTestSandbox()` | 秒级；假 CLI + 临时仓；结束必清进程与目录 |
| 3 · 改 CLI/server | 改鉴权、退出码、拉起逻辑 | `tests/e2e/**/*.e2e.test.ts`，spawn **发布同构** `dist/cli.js` / `dist/server.js` | 数秒；禁止 import 内部源码 |
| 4 · 自检 / PR | 人改完或 Agent 改完 / 合并前 | Agent 与日常：`test:affected`；提交前：`pnpm check`；合并/发版：`test:all` | 人选测靠文件算出，不全靠手抄清单 |
| 5 · 手工 dogfood | 真连 Cursor 等试流程 | `pnpm nan …`（dev home） | **不算**自动化测试；可碰真模型；勿与 Vitest 混用同一 home |

### 2.2 人只记这些命令

| 命令 | 时机 | 范围 | 目标耗时 |
|---|---|---|---|
| `pnpm test:affected` | 每次改完、AI 自检 | §6 | 2–15 秒 |
| `pnpm test:module <name>` | 盯着一个领域模块 | 该模块 T0–T3（有则含已登记的 T4） | 2–10 秒 |
| `pnpm test:fast` | 含在 `pnpm check` 里 | 全量 T0 + T1 | < 5 秒 |
| `pnpm test:all` | 合并 PR、发版前 CI | 全量 T0–T4，含属性测试与三平台矩阵 | 1–3 分钟（单平台） |
| `pnpm fixtures:record <engine>` | 外部 CLI 流格式变了 | 人手动录制样本；**不进 CI** | — |
| `pnpm nan …` | dogfood | 开发版；非测试 | — |

NaN-Studio 自己的 Agent（`developer` 等）改完代码后，自检统一用 `pnpm test:affected`，写进根目录 `AGENTS.md`（15 §5）。

### 2.3 功能完成定义（加用例的规矩）

一个功能（或一则专题 AC）在测试侧算闭环，当且仅当：

1. 专题文档里有可执行的 AC 条目；
2. 对应测试层有用例（见 §3、§4）；
3. 若涉及黑盒（T3/T4），`tests/impact-map.json` 能从源码路径指到该用例。

R2 及以后尚未开工的模块（`review` / `assets` / `agent-center` / `assistant` 等）允许在 `impact-map` 中**先登记 `sources`、`tests` 为空数组**：脚本对空 glob 只提示不报错；**不得**在文档或 CI 中宣称该模块「已覆盖」，直到专题 AC 与用例补齐。

> **跨模块合并与演进补充**：PR/合并级 DoD（含 `protocol` / `dbSchema` / `configSchema` 兼容要求、T4 Web 要求、诚实验收标准）、CI 触发策略与 `tests/fixtures/compat/` 兼容回归约定见 [23 · 可靠稳定与可持续迭代基建](23-reliability-and-iteration.md)（§3–§8）。

---

## 3. 五层测试（由日常画面落位）

| 层 | 耗时 | 环境 | 覆盖 | 核心内容 |
|---|---|---|---|---|
| **T0 纯核规格与属性测试** | 毫秒 | Vitest，全同步，零 I/O | `protocol`、`core`（workflow / agent-run / workspace 锁与租约 / review / assets / agent-center / assistant 的规则部分） | FlowIR 编译正反例；支配关系与重置候选集；全部 `decide` / `evolve` / `react` 的 Given-When-Then；`fast-check` 的 `fc.commands` 验证 `fold(事件)` 与内存状态深等价（AC-8） |
| **T1 内存引擎与协议契约** | 毫秒 | Vitest，内存端口 + `FakeClock` | `engine`、`client`（对接假 server） | 串行邮箱；落盘失败不广播（AC-10）；过期 `turnId`；`getWork → subscribe(afterSeq)`；`subscribeStream(fromOffset)`（AC-9）；zod 与 protocol 类型一致（AC-G8） |
| **T2 真实基础设施集成** | 秒 | Vitest + `TestSandbox`，真实 SQLite / Git / 外部 CLI 替身 | `sys-ops`、`runtime`、`config` | WAL、`expectedSeq`、`studio.lock`、`host.recovered` / `rehydrate`、迁移备份；临时仓上 worktree / shadow / 合回 / 孤儿；替身测流解析与进程树；配置热更新 |
| **T3 进程级 server 与 CLI 黑盒** | 数秒 | Vitest + `TestSandbox`，spawn 构建产物 | `server`、`apps/cli`、`release` | AC-S、AC-G、AC-L、AC-I、AC-U、AC-11 |
| **T4 Web 与 WS 端到端** | 十秒 | Playwright + `TestSandbox` | `apps/web` + `server` | ticket/cookie、WS 折叠、批准/打回、两段式 Diff / Review、`afterSeq`、`buildId` 刷新、同浏览器 prod+dev（AC-I4） |

### 3.1 写法约定

- **T0**：01 §11 与 [15 §2.6](15-engineering-standards.md)，零 mock、零 I/O。每个 Decider 一个 `*.spec.test.ts`；属性测试 `*.prop.test.ts`；CI 固定并打印 `seed`。
- **T2 / T3 / T4**：只能通过 `@nan-studio/test-sandbox` 的 `createTestSandbox()`（12 §7）拿目录、环境和进程。后缀：`*.int.test.ts`（T2）、`*.e2e.test.ts`（T3/T4，位于 `tests/e2e/**`）。`tests/e2e/**` 只允许依赖 `@nan-studio/test-sandbox`、`protocol`、`client`，严禁导入 `core` / `engine` / `runtime` / `server`。
- **T3/T4 测构建产物**：与 13 §2 同构的 `dist/cli.js` / `dist/server.js`（及 Web 静态资源）；不另维护 `apps/cli/dist/main.js`。

### 3.2 改了什么 → 加哪一层

| 改动类型 | 加 | 位置 |
|---|---|---|
| 状态机 / 编译规则 | T0 | 与源码同目录 |
| 邮箱 / 双通道 / client 契约 | T1 | `engine` / `client` 旁 |
| SQLite / Git / 假引擎 / 配置 | T2 | `*.int.test.ts` + 沙箱 |
| CLI 退出码、拉起、鉴权、更新 | T3 | `tests/e2e/**` |
| Web 拍板 / Diff / 多通道登录 | T4 | `tests/e2e/web/**` |

---

## 4. 里程碑准入基线

| 里程碑 | 必须全绿 |
|---|---|
| **R0** | T0 + T1 + T3 轻量切片（`nan demo … --non-interactive`，memory，AC-11）；02 §9 AC-1..AC-11；`pnpm check`；`impact-map` 的 `workflow` 与 `test-affected` 可用 |
| **R1** | T2（持久化、4 家替身、锁调度、配置、sys-ops R1 子集）+ T3（AC-S/G/I/U 全部）；三平台 CI；`TestSandbox` 为唯一 spawn 入口；**T4 基建**（Playwright + 沙箱 + 用 server 最小静态页跑通 AC-I4） |
| **R2** | T2 补 worktree/shadow/合回/孤儿；T4 补 Web 工作台与 Diff Review 完整 UI 用例 |
| **R3–R5** | 新模块同步补 T0 Decider 规格，并在 `impact-map` 登记；有黑盒 AC 时补 `tests` |

---

## 5. 外部 CLI 替身与录制样本

- 每家引擎一个替身 `tests/fakes/engines/<id>.mjs`，沙箱置于 `PATH` 最前，**可执行文件名与真 CLI 相同**（Windows 另生成 `.cmd` 垫片）。
- 行为由 `NAN_FAKE_SCRIPT=<场景文件>` 驱动：逐行回放 NDJSON，可模拟延迟、空闲超时、崩溃、孙进程、`sessionId` 续接、权限请求。
- **录制样本** `tests/fixtures/engines/<id>/<版本>/*.ndjson`：人手动 `pnpm fixtures:record <id>`（唯一碰真 CLI 的脚本，不进 CI）；新旧样本并存，解析器必须全过。

---

## 6. 按模块选测

### 6.1 为什么只用 `vitest --changed` 不够

T3/T4 不直接 `import` 业务源码，静态图走不到黑盒用例。

### 6.2 三层联动

1. **文件级**（T0–T2）：根 `vitest.config.ts` 的 `test.projects` 纳管 `packages/*`、`apps/*`、`tests/sandbox`、`tests/e2e`；`vitest run --changed`。
2. **包级**：由 `test-affected.ts` 根据变更文件映射到包，用 `pnpm --filter "...<pkg>"` 拉下游（**必须包含未提交工作区与暂存区**，不能只依赖 `...[origin/main]` 的已提交 diff）。
3. **模块级**（T3/T4）：`tests/impact-map.json`。

### 6.3 `tests/impact-map.json`

```json
{
  "fullTrigger": [
    "packages/*/src/index.ts",
    "packages/{protocol,core}/src/kernel/**",
    "packages/protocol/src/{client.ts,system/**}",
    "packages/engine/src/*.ts",
    "packages/engine/src/{ports,memory,testing}/**",
    "packages/runtime/src/{sqlite,store,blobs}/**",
    "tsconfig.base.json", "biome.json", "pnpm-lock.yaml",
    "vitest.config.ts", "tests/sandbox/**", "tests/impact-map.json",
    "scripts/check-*.ts", "scripts/test-affected.ts", "tests/fakes/**"
  ],
  "modules": {
    "workflow":     { "sources": ["packages/{protocol,core}/src/{flow,work}/**", "packages/engine/src/work/**"],
                      "tests":   ["tests/e2e/cli/workflow-*.e2e.test.ts"] },
    "agent-run":    { "sources": ["packages/{protocol,core,engine}/src/run/**", "packages/runtime/src/engines/**", "tests/fakes/engines/**"],
                      "tests":   ["tests/e2e/server/agent-run-*.e2e.test.ts"] },
    "workspace":    { "sources": ["packages/{protocol,core,engine}/src/{locks,workspace,lease}/**", "packages/runtime/src/workspace/**", "packages/sys-ops/src/{git,fs}/**"],
                      "tests":   ["tests/e2e/server/workspace-*.e2e.test.ts"] },
    "sys-ops":      { "sources": ["packages/sys-ops/src/**"],
                      "tests":   ["tests/e2e/cli/nan-sys-*.e2e.test.ts"] },
    "gateway":      { "sources": ["packages/server/src/**", "packages/client/src/**", "apps/web/src/**"],
                      "tests":   [
                        "tests/e2e/server/{lifecycle,auth,gateway,channel}-*.e2e.test.ts",
                        "tests/e2e/web/auth-*.e2e.test.ts"
                      ] },
    "cli":          { "sources": ["apps/cli/src/**"],
                      "tests":   ["tests/e2e/cli/{cli,demo}-*.e2e.test.ts"] },
    "config":       { "sources": ["packages/protocol/src/config/**", "packages/runtime/src/config/**", "packages/server/src/schema/config/**"],
                      "tests":   ["tests/e2e/server/config-*.e2e.test.ts"] },
    "release":      { "sources": ["packages/runtime/src/home/**", "apps/cli/src/update/**", "scripts/build-release.ts", "tsdown.config.ts"],
                      "tests":   ["tests/e2e/cli/self-update-*.e2e.test.ts", "tests/e2e/server/channel-*.e2e.test.ts"] },
    "review":       { "sources": ["packages/{protocol,core,runtime}/src/review/**", "apps/web/src/review/**"], "tests": ["tests/e2e/web/review-*.e2e.test.ts"] },
    "assets":       { "sources": ["packages/{protocol,core,runtime}/src/assets/**"],      "tests": [] },
    "agent-center": { "sources": ["packages/{protocol,core,runtime}/src/agent-center/**"], "tests": [] },
    "assistant":    { "sources": ["packages/{protocol,core,engine,server}/src/assistant/**"], "tests": [] }
  }
}
```

- `assistant` 的 server 侧只做 HTTP / `ChannelAdapter` 接入并经 engine 交互，不直接 import `core`（01 §10）。
- 包内同目录单测由第 1、2 层覆盖，**不写进** `tests`；`tests` 只写黑盒。
- `scripts/check-impact-map.ts`（`pnpm check` 的一部分）：
  - 检查范围：`packages/*/src` 与 `apps/*/src` 下的源文件，**排除** `**/*.{spec,prop,int,}test.ts` 与 `**/*.e2e.test.ts`；
  - 每个源文件至少被某个模块的 `sources` 或 `fullTrigger` 覆盖；
  - 每个 `*.e2e.test.ts` 至少被一个模块的 `tests` 引用；
  - 模块 `tests` 的 glob 当前匹配为空 → **提示、不失败**（占位模块）。

### 6.4 `scripts/test-affected.ts`

1. 收集变更：`git diff --name-only <base>`，默认 `base = origin/main`，**含未暂存与已暂存**；
2. 命中 `fullTrigger` → 全量回归；
3. 否则合并：文件级 `--changed` ∪ 包级下游 ∪ 命中模块的 `tests`；
4. **若合并结果含任何 `*.e2e.test.ts` 且非 `--dry-run`**：先执行 `pnpm build:release`，再跑用例（杜绝测旧 `dist` 假绿）。连续本地调试可用 `--skip-build`；
5. 参数：`--module <name>`、`--dry-run`、`--json`、`--skip-build`。

---

## 7. 验收标准（R0 / R1）

- **AC-T1 选测正确**：只改 `packages/core/src/run/` 下某一文件 → `test:affected --dry-run` 含 `agent-run` 及其 e2e，不含 `workflow` e2e；改 `tsconfig.base.json` → 全量。
- **AC-T2 映射不过时**：新增 `packages/server/src/foo.ts` 不改表 → `pnpm check` 仍过；新增未被引用的 `*.e2e.test.ts` → 失败。
- **AC-T3 离线**：断网下 `pnpm test:all` 全绿。
- **AC-T4 可复现**：属性测试失败打印 `seed`，同 seed 可复现。
- **AC-T5 未提交也生效**：改 `packages/server` 某文件且未 commit，`test:affected`（非 dry-run）会先 `build:release` 再跑命中的 e2e；产物反映本次改动（无 `--skip-build` 时）。
- **AC-T6 正式版零污染**：全量测试前后比对宿主 `~/.ns`、`~/.gitconfig` 与正式版 server `instanceId` 不变（与 AC-I7 一致）。

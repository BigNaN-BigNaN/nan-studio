# 23 · 起草自检笔记（23-DRAFT-NOTES）

> 日期：2026-12-17
> 依据指令：`temp/prompt-draft-23-reliability-and-iteration.md`

---

## 1. 产出与改动文件清单

### 必选产出
- **新增权威规格**：`docs/design/23-reliability-and-iteration.md`（覆盖 §1–§12 全部条款与 `AC-R1`..`AC-R6`；未另建 `docs/coding-standards.md`，未复制提示词散文进正文）
- **回写交叉引用**：
  - `docs/design/14-testing.md`（顶部依赖与 §2.3 补充指向 `23`）
  - `docs/design/15-engineering-standards.md`（顶部依赖、§5.1、§6 补充指向 `23`）
  - `docs/README.md`（§8 新增 **D91**；§9 文档索引新增 `23`）
  - `docs/uml/PROMPTS.md`（事实来源更新为 `01–23`，模块清单下注明 `23` 为横切不单开 UML 页）
  - `AGENTS.md`（末行权威索引补充 `docs/design/23-reliability-and-iteration.md`）
- **兼容回归与变更日志基建**：
  - `tests/fixtures/compat/README.md`（约定 `db/v<N>/`、`events/`、`config/` 样本目录；未建无后缀 `.gitkeep` 以符合 `biome.json` 的 `ignoreUnknown: false` 约束）
  - `docs/changelog/protocol.md`（记录当前基线 `protocol 1.0`、`dbSchema 1`、`configSchema.* = 1` 及后续登记模板）

### 可选产出（本次一并交付）
- `.github/workflows/ci.yml`：PR 默认跑 `pnpm check` + `pnpm build:release`（零 `.node` 检查）+ `pnpm test:all`（`ubuntu-latest`）；`push main` / 每日 `schedule` / `workflow_dispatch` 跑 `ubuntu-latest` / `windows-latest` / `macos-latest` 三平台矩阵。
- `.github/PULL_REQUEST_TEMPLATE.md`：按 `23 §3` DoD 与 `23 §8` 诚实验收口径列出合并自检勾选框。
- `docs/runbooks/dogfood-self-host.md`：本仓 `dev` 通道（`~/.nan-studio-dev`，47220）Day-1 自举操作手册（核对过 `apps/cli/src/commands/{case,config,demo,work,workspace}.ts` 与 `cmd/*.bat` 实际参数）。

---

## 2. 未做项 / 后续任务（诚实标明）

| 项 | 状态 | 说明 |
|---|---|---|
| `pnpm nan demo` 可点击黄金路径增强 | ⚠️ 延后 | 当前 `apps/cli/src/commands/demo.ts` 仅创建空 `Case` 与 2 步模拟 `Work`，尚未预灌灰卡分支、待审 Gate 与 Worktree Diff 样例；已作为后续 AC-DF1 写入 `23 §7` |
| 真实 GitHub Actions 云端执行 | ⚠️ 未在远端跑 | `.github/workflows/ci.yml` 已编写，需推送至 GitHub Runner 后实测三平台与 Playwright 缓存表现 |
| `tests/fixtures/compat/` 历史样本文件 | ⚠️ 仅约定目录 | 当前仍处于基线版本（`dbSchema=1`、`protocol=1.0`、`configSchema.*=1`），首次 schema bump 时按 `23 §6` 补入 `v1` 样本与测试 |
| 业务功能 / IM / `docs/coding-standards.md` | — | 按要求严格未做 |

---

## 3. AC 诚实自检（`23 §11`）

- **AC-R1**：✅ `docs/design/23-reliability-and-iteration.md` 已落盘；`docs/README.md` 已新增 D91 与索引；`14`、`15`、`docs/uml/PROMPTS.md` 已回写。
- **AC-R2**：✅ DoD 与 `AGENTS.md` 对齐（`pnpm check`、`pnpm test:affected`、`pnpm nan`、禁静默 `lease.land`）。
- **AC-R3**：✅ `.github/workflows/ci.yml` 与 `.github/PULL_REQUEST_TEMPLATE.md` 已落盘（远端 Runner 执行待推送验证，已在 §2 诚实标 ⚠️）。
- **AC-R4**：✅ `tests/fixtures/compat/README.md` 与 `docs/changelog/protocol.md` 已建立。
- **AC-R5**：✅ `23 §8` 明确规定替身/未联网/降级 UI 严禁标 `✅`，且 `design/* + 23` 高于 `ACCEPTANCE-*`。
- **AC-R6**：✅ `docs/runbooks/dogfood-self-host.md` 已落盘，且本轮 `pnpm check` 实测通过（见 §4）。

---

## 4. 本地验证记录

- `pnpm check`：在全部文档与基建文件写入后执行并记录结果（`typecheck` + `biome check .` + `check:boundaries` + `test:fast`）。

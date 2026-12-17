# 23 · 可靠稳定与可持续迭代基建

> 依赖：[03](03-persistence-and-recovery.md)、[04](04-server-and-cli-lifecycle.md)、[12](12-channels-and-isolation.md)、[13](13-release-and-self-update.md)、[14](14-testing.md)、[15](15-engineering-standards.md)、[22](22-hub-federation-and-remote-workspace.md)。
> 决策锚点：[README §8 D91](../README.md)。
> **原则不变**：不另建 `docs/coding-standards.md`；人脑只记 `pnpm check` / `pnpm test:affected` / `pnpm nan`；自动化测试永不调用真实付费模型与账号，dogfood 与 Vitest 严格分家（[12](12-channels-and-isolation.md)、[14](14-testing.md)）。

---

## 1. 背景与目标

一句话目标：在 [14](14-testing.md) 与 [15](15-engineering-standards.md) 的日常门禁之上，补齐 **CI 分层门禁、契约与存储演进、兼容回归基建、dogfood 黄金路径、诚实验收标准与运维兜底**，支撑「用 NaN-Studio 开发 NaN-Studio 本仓库」的长期可持续迭代。

---

## 2. 与 14 / 15 / 12 / 13 的边界

本文不重复各专题已定规则，只补齐横跨合并、演进、交付与运维的可执行基线：

| 专题 | 已管什么 | 本文（23）管什么 |
|---|---|---|
| [14 · 测试体系](14-testing.md) | 怎么测、T0–T4 分层、`TestSandbox`、`impact-map` 与 `test:affected` | CI 触发时机与矩阵；兼容回归样本目录（`tests/fixtures/compat/`）；dogfood 与自动化分家边界 |
| [15 · 工程规范](15-engineering-standards.md) | 怎么写、7+3 分层红线、`tsconfig` / Biome / AST 纯净度、`pnpm check` | 人机共用合并 DoD；Agent 交卷扩展要求；禁止验收造假与文档冲突裁决 |
| [12 · 通道隔离](12-channels-and-isolation.md) | 本机 `prod` / `dev` / `test` 三通道与 home / port / cookie 隔离 | 强制 dogfood 走 `dev` 通道（`~/.nan-studio-dev`，47220）；严禁测试或自举误触 `prod` |
| [13 · 发布更新](13-release-and-self-update.md) | 单包发布形态、`nanStudio` 元数据、`nan update` 协议 | 发版前闸门、降级/回滚预检验收、三平台验证期望 |

---

## 3. 完成定义 DoD（人与 Agent 共用）

任意功能、缺陷修复或重构 PR 可合并（且 Agent 可宣称完成），**当且仅当**以下条款全部满足：

1. **硬门禁全绿**：`pnpm check` 退出码 `0`（`tsc -b` + `biome check .` + `check-core-purity` + `check-impact-map` + `test:fast`）。目标为 Biome **零 warning**；任何临时豁免必须在变更说明与本文或专题豁免列表中书面登记并注明收敛条件。
2. **受影响全链路通过**：`pnpm test:affected` 全绿（Agent 交卷最低必跑项；命中 `*.e2e.test.ts` 时默认先执行 `pnpm build:release`，不得跳过构建测旧 `dist`）。
3. **契约与 Schema 兼容闭环**：若改动 `packages/protocol`、领域事件载荷、`configSchema.*` 或 `dbSchema`，必须满足以下之一：
   - 向后兼容（minor）：补齐兼容回归用例或 `Upcaster` 测试；
   - 破坏性变更（major）：显式按 §4 执行版本号 bump、提供迁移脚本或 `Upcaster`、并更新 [docs/changelog/protocol.md](../changelog/protocol.md)。
4. **AC 与选测闭环**：专题文档中的 AC 条目在对应测试层（T0–T4）落地；涉及黑盒行为的源码与 E2E 用例必须在 `tests/impact-map.json` 中可互相指到（[14 §2.3](14-testing.md)）。
5. **文档与诚实验收同步**：行为、CLI 参数、配置或协议变化时，同步更新对应 `docs/design/*` 或 [docs/changelog/protocol.md](../changelog/protocol.md)。**严禁**只修改 `ACCEPTANCE-*` 或自检摘要而未同步设计文档/测试即宣称完成。
6. **Web 可见行为闭环**：凡涉及 `apps/web` 用户可见交互、状态展示或鉴权流程的改动，必须有 T4 Playwright 用例验证，或在 PR 模板中给出明确书面豁免理由。

---

## 4. 契约演进标准

### 4.1 `package.json#nanStudio` 版本号 Bump 规则

发布元数据位于根 `package.json#nanStudio`（[13 §2](13-release-and-self-update.md)）：

| 字段 | 触发条件 | 规则与强制动作 |
|---|---|---|
| `protocol.minor` | 新增可选字段、新增向后兼容事件/指令/查询 | `minor + 1`；旧客户端/旧载荷必须可被新服务端容忍；写入 [docs/changelog/protocol.md](../changelog/protocol.md) |
| `protocol.major` | 改既有字段语义、删改必填字段、不兼容 WS/HTTP 线协议 | `major + 1` 且 `minor` 归零；节点/客户端握手不匹配返回 `PROTOCOL_INCOMPATIBLE`（[22](22-hub-federation-and-remote-workspace.md) H7）；附迁移说明与 changelog |
| `dbSchema` | 新增表、列、索引或约束变更 | `dbSchema + 1`；在 `packages/runtime/src/store/migrations/NNNN_<name>.sql` **只增不改**；启动迁移前先 `VACUUM INTO` 备份（[03 §8.3](03-persistence-and-recovery.md)）；代码版本低于 DB 版本拒绝启动并提示 `--restore-backup`（[13 §4.4](13-release-and-self-update.md)） |
| `configSchema.<kind>` | `settings` / `workspaces` / `agents` / `flows` / `assets` 结构变更 | 对应分类整数 `+ 1`；读取时内存中迁移到最新版且不静默回写磁盘，仅保存时写新版（D68）；高于当前程序版本时该项标为不可用（`settings` 降级为默认值并继续启动，[10](10-configuration-and-agents.md)） |

### 4.2 领域事件与快照演进（对齐 03 §8.1–8.2）

- **只追加不改写**：事件一旦落盘永不修改或批量重写；**严禁静默丢弃未知字段或无法解析的历史事件**。
- **读取经 Upcaster**：事件载荷演进时递增 `schema_v`，并在 `packages/protocol/src/kernel/upcast.ts` 注册从 `fromV` 到 `fromV + 1` 的 `Upcaster`；每个 `Upcaster` 必须配对应旧版本样本测试。
- **快照版本隔离**：聚合状态结构改变时递增 `state_v`；加载时忽略旧 `state_v` 快照（异步清理），从事件重放折叠重建。

### 4.3 联邦摘要边界（对齐 22 / A2 / REVIEW B3）

- **显式 Summary DTO 白名单**：Node 对 Hub 暴露的 `/api/federation/summary` 仅允许返回显式 `FederatedNodeSummaryDto`（健康状态、Work/Run 摘要字段、Gate/Permission Inbox、Lease 布尔标志）；`/api/federation/summary-events` 仅允许严格枚举的生命周期事件并剥离载荷为标量摘要。
- **禁止全量事件代契约**：严禁把「向远端转发任意 `*.*` 事件并在 Hub 侧调用 `evolve` 重建状态」当作长期联邦同步协议；**永不**在联邦摘要通道携带 `case.*`、`turn.frame`、transcript、patch 或 blob bytes（[22 §1](22-hub-federation-and-remote-workspace.md)）。

---

## 5. CI 与本地门禁

| 阶段 | 执行命令 / 范围 | 平台与定位 | 阻断策略 |
|---|---|---|---|
| **本地 / Agent 交卷** | `pnpm test:affected` + `pnpm check` | 本机开发通道；Agent 交卷最低门禁 | 必绿才可交付 |
| **PR CI（默认闸门）** | `pnpm check` → `pnpm build:release`（校验零 `.node`）→ `pnpm test:all` | `ubuntu-latest`（见 [.github/workflows/ci.yml](../../.github/workflows/ci.yml)） | 硬阻断，未绿禁合并 |
| **Merge `main` / Nightly** | `pnpm check` + `pnpm build:release` + `pnpm test:all` + `npm pack` 洁净 prefix 冒烟（[13 §2.2](13-release-and-self-update.md)） | 三平台矩阵：`ubuntu-latest`、`windows-latest`、`macos-latest` | 保护主干与发版基线 |
| **手工 / 专项 Nightly** | 双机联邦联网 smoke、真实外部 CLI / 付费 Provider smoke（`pnpm fixtures:record`） | 人工或专用带 Key Runner；**永不进默认 PR** | 异常单开缺陷，不阻塞普通 PR |

> 注：若仓库仅先在 CI 中启用 `ubuntu-latest` 跑默认 PR 门禁，三平台矩阵已在 workflow 中按 `push` / `schedule` / `workflow_dispatch` 占位配置，待对应 Runner 启用后即生效。

---

## 6. 兼容与回归基建

### 6.1 兼容样本目录约定（`tests/fixtures/compat/`）

历史 schema 回归样本统一检入 `tests/fixtures/compat/`（布局约定见 [tests/fixtures/compat/README.md](../../tests/fixtures/compat/README.md)）：

```text
tests/fixtures/compat/
├── README.md
├── db/v<N>/                  # 旧版 dbSchema SQLite 样本库（或最小建库 SQL）
├── events/<agg>-v<N>.json    # 旧版 schema_v 事件片段与期望折叠结果
└── config/<kind>-v<N>.json   # 旧版 configSchema 配置样本
```

### 6.2 启动迁移与回放回归要求

- 每次递增 `dbSchema`、`schema_v` 或 `configSchema.*` 时，必须把**前一版本**的最小真实样本保留在 `tests/fixtures/compat/`，并在 T2（`store.int.test.ts` / `config.int.test.ts`）或 T0/T1 中断言：
  1. 旧版本 DB 启动迁移前生成 `VACUUM INTO` 备份，迁移后结构与业务状态完整等价（AC-P6 / AC-P9）；
  2. 旧版本事件经 `Upcaster` 链折叠后与现行状态深等价；
  3. 高于当前二进制版本的 DB / 配置触发明确拒绝或降级诊断，不静默破坏数据。

### 6.3 外部 CLI 录制样本更新时机

- 外部 CLI 样本目录：`tests/fixtures/engines/<id>/<version>/*.ndjson`（[14 §5](14-testing.md)）。
- **重录触发条件**：当 `agy` / `cursor` / `codebuddy` / `codex` 任意一家官方 CLI 升级并改变 stdout NDJSON 事件格式或续接参数时，由开发者在本机手工执行 `pnpm fixtures:record <id>`（**不进 CI**），保留旧版本目录并新增新版本样本；流解析器测试必须同时通过所有历史与当前版本样本。

---

## 7. Dogfood 黄金路径（自研自建）

用 NaN-Studio 开发 NaN-Studio 本仓库时，**强制使用 `dev` 通道**（`~/.ns-dev`，端口 `47220`，绝不触碰 `prod` `~/.ns`），操作手册见 [docs/runbooks/dogfood-self-host.md](../runbooks/dogfood-self-host.md)：

1. **启动开发通道服务与工作台**：执行 `cmd\start.bat`（或 `pnpm nan server start` + `pnpm nan web`）。
2. **纳管本仓库 Workspace**：通过 `pnpm nan config put workspaces nan-studio --file <json>` 登记 `D:\nan-studio`（配置为 `worktree` 隔离策略、显式 `lease.land`）。
3. **打开真实任务 Case**：针对仓内真实待办（如 REVIEW 缺陷修复）创建 Case 与灰卡分支（`case.create` / `case.branch_add` / `case.branch_confirm`）。
4. **隔离执行与显式合回**：挂载 Worktree Lease → 查看两段式 Diff（summary → file）→ 人工拍板后显式执行 `nan workspace lease land <leaseId>`（**严禁静默 land**）。
5. **改码后自检交卷**：Agent（如 `developer`）或人工修改代码后，统一运行 `pnpm test:affected` 与 `pnpm check` 验证全绿再合回/提交。

> **空 `start` ≠ 可体验**：仅拉起空白服务器和登录页不算完成 Dogfood 闭环。`nan demo` 后续增强必须能一键灌入「可点击的最小黄金路径」（预置 Case 灰卡拓扑 + Work + 待拍板 Gate + Worktree Diff 样例，无需真实付费 API Key 即可完整体验）；该增强项暂列为后续任务 AC：
> - **AC-DF1**：执行 `pnpm nan demo` 后，Web 端可直接看到非空 Case 灰卡、一个待 Gate 拍板或可看 Diff 的 Work，且全过程离线可复现。

---

## 8. 诚实验收标准（防过夜翻车）

为避免自评过满或掩盖占位实现，所有验收文档（`ACCEPTANCE-*`、`README` 进度表、PR 描述、阶段汇报）强制执行以下三栏分级与覆盖规则：

| 标记 | 含义 | 允许条件 | 严禁行为 |
|---|---|---|---|
| **✅** | 规格与实测闭环 | 对应 design 规格已完整落地，且在无网络替身之外的真实范围或指定 T0–T4 门禁下全部实测通过 | 严禁给「纯替身代跑」「未联网外部服务」「降级半成品 UI」「未在真实 CI 跑通的三平台发布」标 ✅ |
| **⚠️** | 部分落地 / 替身或降级态 | 主路径或骨架可用，但依赖替身、手工环境未联网、或 UI 为降级替代方案（例如 JSON 编辑替代连线编写器） | 必须紧跟注明缺口原因、当前边界与后续补齐任务 |
| **❌** | 未实现或门禁失败 | 尚未开工、核心路径阻断或关键 AC 失败 | 严禁隐瞒不报或跳过用例强行过关 |

- **冲突裁决铁律**：当 `ACCEPTANCE-*`、`README` 或个人笔记中的完成口径与 `docs/design/*`（含本文）冲突时，**一律以 `docs/design/*` + 本文（23）为准**。
- **Review 文档定位**：`docs/REVIEW-*.md` 属于阶段审查与整改追踪记录，**不得**替代正式专题 AC 或成为跳过测试门禁的依据。

---

## 9. 文档与 ADR 纪律

- **唯一流向**：`docs/research/*`（调研）→ `docs/design/*`（权威规格）→ `docs/uml/*`（架构视图）→ 代码与 T0–T4 测试。
- **决策沉淀规则**：只有**推翻或新增产品/架构/协议边界**时，才在 [docs/README.md §8](../README.md) 新增 `Dxx` 决策行或编写短 ADR；日常模块实现、bug 修复与小步重构**不写散文文档**。
- **Schema 变更日志**：每次修改 `package.json#nanStudio` 中的 `protocol`、`dbSchema` 或 `configSchema.*`，必须在 [docs/changelog/protocol.md](../changelog/protocol.md) 追加一条记录（日期、旧→新版本、变更摘要、迁移/兼容性说明）。

---

## 10. 运维 Runbook（速查）

| 场景 | 标准处置 | 禁止动作 |
|---|---|---|
| **启停与重开 Web** | `cmd\start.bat` / `cmd\stop.bat` / `cmd\status.bat` / `cmd\web.bat`（默认 `NAN_CHANNEL=dev`）；Linux/macOS 用 `pnpm nan server start\|stop\|status` 与 `pnpm nan web` | 直接 `kill -9` 正常服务或手工改写 SQLite 数据文件 |
| **Ticket 登录 / 凭证救场** | Cookie 失效或浏览器关闭后运行 `pnpm nan web` 重新签发一次性登录 URL；连接信息只读 `<home>/runtime/server.json`；多通道 Cookie 按 `nan_sid_<channel>_<port>` 隔离（D78） | 手工拼接或跨通道复用 `NAN_STUDIO_TOKEN` / `NAN_STUDIO_CRED_CHANNEL` |
| **`studio.lock` 冲突** | 先执行 `pnpm nan server status` 确认同通道是否已有实例；若确认进程已死但锁残留，检查 `admin diagnostics` 后再重启 | 两个 `server` 进程同时指向同一 `--home` |
| **孤儿 Worktree 清理** | 运行 `pnpm nan workspace orphans` 扫描；用 `pnpm nan workspace gc <path> --mode snapshot` 先打快照再清理（确认可丢弃时用 `--mode force`） | 绕过 `gc` 直接 `rm -rf` 正在被 Lease 引用的目录 |
| **`server.json` 失效** | server 崩溃后若遗留过期 `server.json`，先 `pnpm nan server status` 探测，再重新 `pnpm nan server start` 自动覆盖握手文件 | 手工伪造 `buildId` 或绕过 `channel` 校验 |
| **联邦显式启停** | 默认单机零联邦壳（仅 `127.0.0.1`）；需要跨机时显式通过 `nan hub init --federated-bind ...` 与 `nan hub join ...` 启用；Node 失联两次后触发 `503 FEDERATED_NODE_OFFLINE` | 在默认配置中开启公网监听或静默跳过离线拦截 |

---

## 11. 验收 AC（23 自身）

- **AC-R1（权威建档与互链）**：`docs/design/23-reliability-and-iteration.md` 存在；`docs/README.md` 已新增 **D91** 与索引行；`14`、`15`、`docs/uml/PROMPTS.md` 已回写交叉引用。
- **AC-R2（人机指令与 AGENTS 对齐）**：DoD 条款与根目录 `AGENTS.md` 无矛盾（共用 `pnpm check` / `pnpm test:affected` / `pnpm nan` 与禁用静默 `lease.land` 口径）。
- **AC-R3（CI 骨架与期望落地）**：`.github/workflows/ci.yml` 与 `.github/PULL_REQUEST_TEMPLATE.md` 明确 PR 门禁（`pnpm check` + `pnpm build:release` + `pnpm test:all`）与 `main`/Nightly 三平台矩阵期望。
- **AC-R4（兼容基建约定落地）**：`tests/fixtures/compat/README.md` 与 `docs/changelog/protocol.md` 存在，明确旧 DB / 事件 / 配置样本目录结构与 bump 登记流。
- **AC-R5（诚实验收条款落地）**：§8 明确规定替身、未联网服务与降级 UI 严禁标 `✅`，且 `design/* + 23` 优先级高于 `ACCEPTANCE-*`。
- **AC-R6（Dogfood 手册与硬门禁全绿）**：[docs/runbooks/dogfood-self-host.md](../runbooks/dogfood-self-host.md) 可执行，且全部文档落盘后 `pnpm check` 保持零错误、零 warning 通过。

---

## 12. 非目标

- 不在本文中设计或实现新的业务画布、Flow 编写器或联邦功能（业务功能归对应 `16–22` 与 `REVIEW` 整改任务）；
- 不实现任何 IM 渠道 SDK 或外发适配器（仍由 [21](21-channels-extensibility.md) 占位）；
- 不另建 `docs/coding-standards.md` 或任何与 [15](15-engineering-standards.md) 平行的编码规范文档。

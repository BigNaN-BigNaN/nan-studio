# AGY 任务：起草并落地「可靠稳定 + 可持续迭代」基建规格

> 把本文件全文交给 AGY orchestrator（可用 Neon）。  
> 工作区：`D:\nan-studio`。  
> **本任务以写权威 design + 最小可执行挂钩为主**；不要重写产品功能，不要做 IM，不要静默 land。

---

## 目标

新增正式专题文档，把「工程可靠 / 契约可演进 / 人机可持续迭代」写成**可执行条款**（与 14/15 同级），并做必要回写，避免双源。

**产出文件（必须）：**

1. `docs/design/23-reliability-and-iteration.md` — 权威规格（本文主体）  
2. 回写：
   - `docs/design/14-testing.md` — 增加指向 23 的「完成定义 / CI / 兼容测」交叉引用（短段落即可）  
   - `docs/design/15-engineering-standards.md` — 增加指向 23 的「DoD / PR 门禁 / Agent 交卷」交叉引用  
   - `docs/README.md` — § 文档索引表增加 23；D 决策表新增 **D91**（可靠与迭代基建）；若有模块表需要可只加索引不改模块名  
   - `docs/uml/PROMPTS.md` — 若有模块清单，注明 23 为横切（可不新开 UML 页）  
3. `temp/23-DRAFT-NOTES.md` — 你写完后的自检：改了哪些文件、未做哪些（CI 是否已加等）

**可选（有余力再做，写入 NOTES 标明）：**

- `.github/workflows/ci.yml` 骨架：`pnpm check` + `pnpm test:all`（至少 ubuntu；三平台可 matrix 占位）  
- `.github/PULL_REQUEST_TEMPLATE.md`：勾选 DoD（见下）  
- `scripts/dogfood-smoke.md` 或 `docs/runbooks/dogfood-self-host.md`：对本仓 Day-1 狗粮步骤（dev channel）

---

## 权威与对齐（必读）

| 已有 | 路径 |
|---|---|
| 测试日常画面 | `docs/design/14-testing.md` |
| 工程门禁 | `docs/design/15-engineering-standards.md` |
| 通道隔离 | `docs/design/12-channels-and-isolation.md` |
| 发布更新 | `docs/design/13-release-and-self-update.md` |
| 总纲 / D 表 | `docs/README.md` |
| Agent 交卷 | `AGENTS.md` |
| 产品拍板（勿矛盾） | `docs/research/work-canvas-and-case-tree.md`、`docs/research/hub-federation-and-remote-workspace.md` |
| 过夜审查缺口 | `docs/REVIEW-OVERNIGHT.md`（诚实 ✅/⚠️ 标准要写进 23） |

**原则（15 已定，23 必须遵守）：**

- **不另建** `docs/coding-standards.md`  
- 人脑只记：`pnpm check` / `pnpm test:affected` / dogfood 用 `pnpm nan`（dev home）  
- 自动化**永不**调真实模型账号；狗粮与 Vitest 分家  

---

## `23-reliability-and-iteration.md` 必须包含的章节

用与现有 design 相同的文风：短决策表 + 可执行条款 + AC 验收条。建议结构：

### 1. 背景与目标
一句话：在 14/15 日常门禁之上，补齐 **CI、契约兼容、狗粮黄金路径、诚实验收、演进纪律**，支撑「用本平台开发本仓」与长期迭代。

### 2. 与 14/15/12/13 的边界
| 文 | 管什么 | 23 管什么 |
|---|---|---|
| 14 | 怎么测、T0–T4、impact-map | CI 何时跑全量；兼容测层；狗粮套件与自动化分家 |
| 15 | 怎么写、分层红线、`pnpm check` | PR/合并 DoD；Agent 交卷扩展；禁止验收造假 |
| 12 | 本机三通道 | 狗粮必须用 dev；禁测碰 prod home |
| 13 | 发布与 update | 回滚验收、发版前闸 |

### 3. 完成定义 DoD（人与 Agent 共用）
功能/PR 可合并当且仅当：

1. `pnpm check` 绿（目标：Biome **零 warning** 或文档化豁免列表）  
2. `pnpm test:affected` 绿（Agent 交卷最低）  
3. 若改 protocol/事件/配置 schema/`dbSchema`：有兼容测或明确「major 破坏 + 迁移说明」  
4. 专题 AC 有对应测试层；黑盒须在 `tests/impact-map.json` 可指到  
5. 文档：若行为/契约变，更新对应 design 或 23/迁移笔记；**禁止**仅改 ACCEPTANCE 自称完成  
6. Web 用户可见行为：T4 或书面豁免  

### 4. 契约演进标准
- `protocol.major/minor`、`nanStudio.dbSchema`、`configSchema.*` 的 bump 规则  
- 只加可选字段 = minor；改语义 / 删字段 = major + upcaster / 迁移  
- 事件：禁止静默丢；读取经 upcaster（对齐 03）  
- 联邦摘要（对齐 research A2 / REVIEW B3）：Summary **DTO 白名单**，禁止把「任意事件全量 evolve」当长期协议  

### 5. CI 与本地门禁
- PR：`pnpm check` 必跑  
- merge/nightly：`pnpm test:all`  
- 联邦双机 smoke、真实 CLI：nightly 或手工，**不进默认 PR**（除非有可靠替身）  
- 三平台矩阵：写清目标；若本次只交 ubuntu workflow，NOTES 标明  

### 6. 兼容与回归基建
- 检入「旧 schema 样本库 / 旧事件片段」目录约定（如 `tests/fixtures/compat/`）  
- 启动迁移：旧 → 新进程，状态深等价或明确诊断  
- 外部 CLI：`fixtures:record` 时机（流格式变必须重录）  

### 7. Dogfood 黄金路径（自研自建）
最小路径（可先文档后脚本）：

1. `pnpm nan` / `cmd/start.bat`（dev）  
2. 登记 Workspace = 本仓库（或文档写明如何登记）  
3. 开 Case：目标示例「修 REVIEW B1」级灰卡树  
4. worktree + Diff + 显式 Land  
5. Agent/`developer` 改码后 `pnpm test:affected`  

写清：**空 start ≠ 可体验**；demo/模板必须能灌最小可点路径（可提增强 `nan demo` 为后续任务，23 里列 AC 即可）。

### 8. 诚实验收标准（防过夜翻车）
- 替身/未联网/半成品 UI 必须标 ⚠️，禁止 ✅  
- ACCEPTANCE / README 与 design 冲突时以 design+23 为准  
- Review 类文档可保留，但不得替代 AC  

### 9. 文档与 ADR
- research → design → UML → 代码  
- 仅「翻产品/协议决策」写短 ADR 或 D 表新行；日常实现不写散文  
- 每次 schema bump：changelog 段落（可放在 23 附录或 `docs/changelog/protocol.md` 新建）  

### 10. 运维 Runbook（可短）
- start/stop（`cmd/*.bat`）  
- ticket 登录 / token 救场  
- studio.lock、孤儿 worktree、`server.json` 失效  
- 联邦：显式 bind；默认无壳  

### 11. 验收 AC（23 自身）
至少包含：

- **AC-R1**：文档 23 存在且 README/D91 已链  
- **AC-R2**：DoD 条款与 AGENTS.md 无矛盾（若需改 AGENTS 一行「合并前 DoD 见 23」可改）  
- **AC-R3**：写明 CI 期望；若已加 workflow 则 PR 模拟可说明  
- **AC-R4**：兼容测目录约定存在（哪怕先 README + 空文件夹 + `.gitkeep`）  
- **AC-R5**：诚实验收条款写明替身不得标完成  

### 12. 非目标
- 不实现新业务画布/联邦功能（那是 REVIEW 整改任务）  
- 不做 IM  
- 不引入第二套编码规范文档  

---

## D91 建议文案（写入 README 决策表）

> **D91 · 可靠与迭代基建**：在 14/15 日常门禁之上，以 [23](design/23-reliability-and-iteration.md) 锁定合并 DoD、契约演进、CI/兼容回归、狗粮黄金路径与诚实验收；禁止验收文档覆盖 design；自动化与 dogfood 分家（12）。

---

## 执行纪律

1. 先读 14/15/README/REVIEW-OVERNIGHT，再写 23，避免重复或打架  
2. 改动保持最小：回写只用短交叉引用 + D91 + 索引行  
3. 写完跑：`pnpm check`（若只改 docs 仍应绿）  
4. 在 `temp/23-DRAFT-NOTES.md` 列出文件清单与「未做项」  
5. **不要**把本提示词内容复制进 design 正文当散文；design 要干净可执行  

---

## 粘贴头（可先发）

```text
按 D:\nan-studio\temp\prompt-draft-23-reliability-and-iteration.md 执行。
起草 docs/design/23-reliability-and-iteration.md，回写 14/15/README（D91），可选 CI/PR 模板/狗粮 runbook。
对齐现有 14/15，不另建 coding-standards；不做产品功能与 IM。
完成后写 temp/23-DRAFT-NOTES.md 自检，并保证 pnpm check 仍绿。
```

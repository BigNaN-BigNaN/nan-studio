# 16 · Diff Review 与 Web 验收工作台

> 依赖：[05](05-execution-model.md)、[06](06-agent-run-and-engines.md)、[07](07-workspace-and-isolation.md)、[08](08-sys-ops.md)、[09](09-gateway-protocol.md)、[12](12-channels-and-isolation.md)、[14](14-testing.md)。
> 落地：**R2**（完整工作台 + 两段式 Diff + 决策链）；**R1** 仅用 server 最小静态页跑通鉴权 / cookie / 多通道（AC-I4，14 §4），不交付本专题 UI。
> 范围：可视化验收面（`apps/web`）与 Diff / 决策链 / 增强信息块的查询契约。权威状态仍在 Work / Lease / Turn / blob；**不**新增 `review:*` 事件流聚合。
> 补充：当前 `apps/web` 主工作面已按 [research/work-canvas-and-case-tree.md](../research/work-canvas-and-case-tree.md) 交付统一三栏运行态画布壳（`Inbox / Canvas / Drawer`），并支持 Hub 联邦下通过 [22](22-hub-federation-and-remote-workspace.md) H6 反向代理执行远端两段式 Diff。

---

## 1. 日常验收画面

North Star「白盒可控验收」落在本专题。人脑记一条路径：

```text
nan web / pnpm nan web
  → 总览：并行 Work + 收件箱
  → Work 详情：步骤轨道 + 吐字/日志
  → gate：两段式 Diff + 报告块 + 决策链 → 批准 / 打回 / 重试
  → （有 worktree）合回：Diff → land / 放弃
```

| 端 | 角色 |
|---|---|
| `apps/web` | 默认可视验收面；只依赖 `protocol` + `client`；**不做**业务合法性判断 |
| `apps/cli` | 同等指令能力（拍板、打回等）；适合脚本 / SSH；不替代 Web 的 Diff 浏览体验 |
| server | 提供静态 Web、查询 API、WS；Diff 由 runtime 调 sys-ops |

### 1.1 五幕验收路径

| 幕 | 你在做什么 | 你需要看见什么 | 你能点什么 |
|---|---|---|---|
| 1 · 总览巡视 | 多个 Work 并行 | 状态、卡在哪、收件箱条数 | 进入 Work；处理 inbox |
| 2 · 跟步骤 | Work 在跑 | 步骤轨道（Node / Attempt）、当前 Turn 流式输出 | 一般不打断；可 `work.cancel`（慎） |
| 3 · gate 拍板 | 停在验收点 | 两段式 Diff、增强信息块、决策链 | `node.approve` / `reject`（意见 + 目标）/ `retry`；带 `attempt` 防过时视图（09 §6） |
| 4 · 合回验收 | worktree 要落地 | 相对基线或目标分支的 Diff；冲突态 | `lease.land` / `abort_landing` / `continue_landing`（07；Agent 凭证永不授予） |
| 5 · 重连/升级 | 刷新或换版 | `afterSeq` 对齐；`buildId` 变化提示刷新 | 刷新页面（04 / 09） |

dev 通道 Web 顶栏显示 `[DEV]`，favicon 配色独立（12 §2.2）。配置写入与单拉台（复用本专题 Work 壳）见 [18](18-agent-center-and-chat.md)。

---

## 2. 模块边界：review 不是聚合

| 概念 | 是什么 | 不是什么 |
|---|---|---|
| **review（模块）** | 查询契约 + Web UI 组装 + runtime Diff 适配 | 独立事件溯源聚合 |
| Diff | 对 Git / 工作区的只读查询，底层 `sys-ops` `diffSummary` / `diffFile` | 写入业务状态的 Command |
| `decision_chain` | Work 上 gate 相关事件的只读时间线 | 另存的审核单据表 |
| 增强信息块 | gate 面板挂载的只读展示块 | 新的领域实体 |

包落位（与 README §6、`impact-map` 一致）：

- `packages/protocol`：Diff 查询参数 / 结果类型、信息块判别联合
- `packages/runtime`：组装对比基线、调 sys-ops、投影 `decision-chain`
- `packages/server`：HTTP 路由（§4）
- `apps/web`：三屏 UI（§5）；`apps/web/src/review/**` 放 Diff / gate 面板

---

## 3. 两段式 Diff

### 3.1 语义

| 段 | 用途 | 底层 |
|---|---|---|
| **Summary** | 文件列表：路径、状态（A/M/D/R…）、增删行数 | `git.diffSummary`（name-status + numstat，**不含** patch）（08） |
| **File** | 单文件 unified patch | `git.diffFile`（单文件，上限 **1 MB**；超限返回错误码，不截断糊弄） |

Web / CLI 必须先拉 Summary，再按需拉 File；禁止一上来拉全量 patch。

### 3.2 对比基线（`DiffRef`）

```ts
// packages/protocol/src/review/diff.ts
export type DiffSide =
  | { readonly kind: 'commit'; readonly sha: string }
  | { readonly kind: 'tree'; readonly sha: string }
  | { readonly kind: 'worktree'; readonly cwd: string }; // 工作区当前内容

export interface DiffQuery {
  readonly workspaceId: WorkspaceId;
  readonly left: DiffSide;   // 旧
  readonly right: DiffSide;  // 新
  readonly pathspec?: readonly string[];
}
```

**默认解析**（runtime，调用方可不传 `left`/`right`）：

| 场景 | left（旧） | right（新） |
|---|---|---|
| gate 审 Work，节点绑定了 Lease | `LeaseMount.baseCommit`（07） | 该工作区 `effectiveCwd` 的工作区内容 |
| gate 审 Work，无 Lease（direct/serial） | 该 Attempt 开始时冻结的 `headSha`（`node.started` 时 runtime 写入 Attempt 扩展字段或 Turn 元数据） | 主仓 `cwd` 工作区内容 |
| 合回前预览 | `baseCommit` 或目标分支 tip（查询参数 `vs=targetBranch`） | worktree `cwd` |
| 显式 | 调用方传入的 `left` / `right` | 同左 |

多仓 Workspace：Summary / File 请求带 `relPath`（单仓为 `.`），按仓分别查询。

### 3.3 HTTP（写入 09 §4）

| 路由 | 说明 |
|---|---|
| `GET /api/works/:workId/diff/summary` | 查询参数：`nodeId?`、`attempt?`、`leaseId?`、`relPath?`、`vs?`（`worktree` \| `targetBranch`） |
| `GET /api/works/:workId/diff/file` | 同上 + 必填 `path` |
| `GET /api/leases/:leaseId/diff/summary` · `/file` | 合回场景；`vs=targetBranch` 时与落地目标比 |

错误：`DIFF_TOO_LARGE`（单文件 patch > 1 MB）、`DIFF_BASE_UNKNOWN`（无 baseCommit 且无冻结 headSha）、`STALE_VIEW` 不适用（只读查询）。

---

## 4. 决策链 `decision_chain`

只读时间线，条目来自 Work 事件流（及必要的关联字段），**不另持久化**：

| 触发事件 | 链上展示 |
|---|---|
| `node.approved` | 节点、attempt、操作者（人）、时间 |
| `node.rejected` | 目标 node、feedback 文本、attempt |
| `node.retried` / `node.rerun` | 原因摘要、新 attempt |
| （可选）`node.outcome_reported` 且随后进入 gate | 作为「进入验收」的锚点 |

```ts
export interface DecisionChainItem {
  readonly at: number;
  readonly kind: 'approved' | 'rejected' | 'retried' | 'rerun' | 'awaiting_gate';
  readonly nodeId: NodeId;
  readonly attempt: number;
  readonly feedback?: string;
  readonly rejectTarget?: NodeId;
}
```

- `GET /api/works/:workId/decision-chain` → `{ items: DecisionChainItem[] }`（按时间升序）
- Web gate 面板侧栏展示；打回前可一眼看到历史意见

---

## 5. 增强信息块

gate（及可选的节点详情）上可挂只读块，判别联合：

```ts
export type ReviewInfoBlock =
  | { readonly kind: 'text'; readonly title: string; readonly body: string }
  | { readonly kind: 'markdown'; readonly title: string; readonly body: string }
  | { readonly kind: 'blob'; readonly title: string; readonly ref: BlobRef; readonly mime?: string };
```

**R2 组装来源**（runtime / server 投影，不要求 Agent 写特殊协议）：

1. 进入该 gate 前、支配该 gate 的最近 task 的 `outcome` 摘要（`summary` / `text` 类字段）→ `text` 或 `markdown`
2. 该 task 最后一轮 Turn 的 transcript 短链（`GET /api/turns/:id/transcript`）→ 面板「查看完整对话」
3. outcome 中已有的 `BlobRef`（若有）→ `blob`

R4 黑板 `files.*` 可再挂文件块；R2 不依赖黑板。Web **只**按上述三种 `kind` 渲染，不解析业务私有 JSON schema。

---

## 6. Web 信息架构（R2 最小台）

三屏，禁止第一版做成「大仪表盘堆砌」：

| 屏 | 内容 | 数据 |
|---|---|---|
| **总览** | Work 列表（并行状态）、收件箱 | `subscribeList('works')`、`subscribeInbox` |
| **Work 详情** | 步骤轨道、当前/历史 Turn 流、gate 区（Diff + 信息块 + 决策链 + 拍板按钮） | `getWork` + `subscribe`；流式 `subscribeStream`；§3–§5 查询 |
| **Lease / 合回** | 租约状态、合回 Diff、land / abort | `getLease` + lease Diff；指令走 `dispatch` |

- 入口：`nan web` → ticket → cookie（04）；静态资源由 server 内存提供（04 §3.4）
- 断线：client 透明重订；`buildId` 变 → 顶栏「已更新，点击刷新」
- R1 占位页：仅登录态 / 通道演示，路径可挂在 `tests/e2e/web/auth-*.e2e.test.ts`（14）
- **不做**：配置编辑、Agent 管理、蓝图画布、助理对话（分属 R3–R5）

---

## 7. 与 CLI 的分工

| 能力 | CLI | Web |
|---|---|---|
| 批准 / 打回 / 重试 | ✓（11） | ✓（同 Command） |
| 两段式 Diff 浏览 | 可选：summary 表格 + 单文件 dump；不追求 UX | 主路径 |
| 决策链 | `nan work show` 可附摘要 | 主路径 |
| 合回 | `nan workspace` / lease 相关命令 | 合回屏 |

---

## 8. 测试要点（R2）

- **T0**：`DiffQuery` 默认基线解析纯函数（有/无 Lease、多仓 `relPath`）正反例
- **T2**：临时仓改数文件 → summary 条数与 status 正确；单文件 > 1 MB → `DIFF_TOO_LARGE`
- **T4**：gate 面板先 summary 再点开 file；打回带 feedback 后 decision-chain 多一条；AC-I4 仍绿；`buildId` 提示可点

验收条目（写入本专题 AC）：

- **AC-V1 两段式**：只请求 summary 时 sys-ops 不被调用 `diffFile`；点开文件才调用一次
- **AC-V2 基线**：挂载 worktree 后 gate Diff 的 left 等于 `baseCommit`
- **AC-V3 决策链**：批准再打回，chain 含两条且顺序正确
- **AC-V4 过时视图**：Web 用旧 `attempt` 点批准 → `STALE_VIEW`，UI 提示刷新
- **AC-V5 包边界**：`apps/web` 无法 import `runtime`（与 AC-E1 一致）

---

## 9. 里程碑

| 里程碑 | 交付 |
|---|---|
| R1 | 无本专题 UI；T4 基建 + 最小静态页 AC-I4 |
| R2 | 三屏 Web、两段式 Diff API、decision-chain、信息块（outcome/transcript）、合回屏与 07 衔接 |
| R3+ | 配置页与单拉台归 [18](18-agent-center-and-chat.md)；信息块可接黑板文件等 |

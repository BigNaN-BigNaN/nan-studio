# 22 · Hub 联邦与远端工作区（已实现 · H1–H12 / A1–A8）

> 状态：**已落地**。本文从 [research/hub-federation-and-remote-workspace.md](../research/hub-federation-and-remote-workspace.md) 收敛并对齐当前代码实现（替代早期 `21` 中"Hub 联邦延后"表述）。
> 默认单机无联邦壳（A1）；IM 渠道仍由 [21-channels-extensibility.md](21-channels-extensibility.md) 占位不做。

---

## 1. 核心架构裁决（H1–H12 / A1–A8）

| 编号 | 裁决 | 当前实现落地 |
|---|---|---|
| **A1** | **默认单机零联邦壳** | 未显式传 `--federated-bind` / `NAN_FEDERATED_BIND` 或 `federation.json` 时，`server` 仅监听 `127.0.0.1`，`GET /api/hello` 返回 `federationEnabled: false`，其余 `/api/federation/*` 返回 `403 FEDERATION_DISABLED`，Web 端隐藏 Federation 导航与控件。 |
| **A2** | **显式 Summary DTO + 严格事件白名单（不复制库）** | Node 通过 `GET /api/federation/summary` 投影下发显式 `FederatedNodeSummaryDto`（健康状态、Work/Run 摘要字段、Gate/Permission Inbox、Lease `dirty`/`landing` 布尔标志），`GET /api/federation/summary-events` 仅允许严格枚举的 `work/node/run/turn/permission/lease` 生命周期事件并剥离载荷为标量摘要；**永不**包含 `case.*`、`turn.frame`、transcript、patch 或 blob bytes。 |
| **A3** | **Hub 主动拉取（`global_pos` 游标 + 权威 Case 归 Hub）** | Hub `SummarySyncPoller` 按成员 `lastGlobalPos` 增量拉取 `summary-events` 游标并拉取 `FederatedNodeSummaryDto` 更新联邦视图与全局 Inbox，**不在 Hub 重放远端事件流重建状态**；`Case` 活树以 Hub 本地事件为准，Node 不向 Hub 推送权威 Case 流。 |
| **A4** | **交付物按需代理拉取** | 跨 Node Wait/Join 引用使用 `ArtifactTransferRef`（含 `nodeId` + `BlobRef`），Hub 通过 `GET /api/federation/nodes/:nodeId/blobs/:sha256` 按需拉取，不预同步。 |
| **A5** | **Orchestrator 位于 Hub，分支在 Node** | `Case` 活树与跨节点规划在 Hub 侧管理；具体 `Work`/`Run`/`Lease` 路由到对应 `nodeId` 的 Node 执行。 |
| **H4/H5** | **Hub 可兼任 Node** | 支持 `roles: 'hub' | 'node' | 'both'`；`both` / `hub` 模式下 Hub 本地工作区与远端 Node 工作区在同一联邦目录下协同展示。 |
| **H6** | **两段式 Diff 反向代理** | Hub 不存远端 Git 仓库，审批时按两段式反向代理：<br>1. `GET /api/federation/nodes/:nodeId/works/:workId/diff/summary`<br>2. 点击文件后 `GET /api/federation/nodes/:nodeId/works/:workId/diff/file?path=` |
| **H7** | **显式 Join Token + 通道/协议匹配** | Node 通过 `POST /api/federation/join` 提交 `joinToken`、`channel`、`protocolMajor`、`baseUrl` 与本地工作区声明；校验不通过返回 `FEDERATED_AUTH_FAILED` / `CHANNEL_MISMATCH` / `PROTOCOL_INCOMPATIBLE`。成功后 Hub 签发每节点独立 `memberToken` 并持久化 `<home>/federation.json`。 |
| **H8** | **显式 Federated Bind** | 非回环地址绑定必须显式开启 `--federated-bind`（或配置 `settings.server.federatedBind`），否则服务端拒绝启动。 |

---

## 2. 状态与离线保护

- **成员健康状态**：`online` → 单次同步失败记 `degraded` → 连续 2 次失败转 `offline` → 恢复同步后重回 `online`。
- **离线防误投**：`POST /api/federation/commands`（`FederatedCommand`）校验目标节点非 `offline`；离线时直接拒绝并返回 `503 FEDERATED_NODE_OFFLINE`。
- **幂等与并发透传**：指令转发到目标 Node `POST /api/commands` 时完整透传 `Idempotency-Key`（`422 IDEMPOTENCY_MISMATCH`）与 `STALE_VIEW`（`409`）。

---

## 3. CLI 与 Web 控制面

- **CLI（`apps/cli/src/commands/hub.ts`）**：
  - `nan hub init [--port] [--federated-bind] [--roles hub|both] [--node-id] [--join-token]`
  - `nan hub join <hubUrl> --token <joinToken> [--node-id] [--roles node|both]`
  - `nan hub status | members | workspaces | sync | dispatch | diff`
- **Web（`apps/web/src/views/FederationView.tsx`）**：
  - 仅在 `hello.federationEnabled === true` 时渲染 `Federation` 导航与控制台。
  - 展示成员在线/离线徽章、联邦工作区、聚合 Work 列表，并支持点击远端 Work 拉起 Hub 代理的两段式 Diff 审阅。

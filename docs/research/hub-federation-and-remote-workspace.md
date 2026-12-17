# 对标调研：Hub 联邦与远端工作区（同期规划）

> [!NOTE]
> **状态：决策已拍（H1–H12）；UML：[uml/18-hub-federation.html](../uml/18-hub-federation.html)。待扩写 design/22 并回写 D 表 / 里程碑。**
> **本期范围**：真联邦（Hub 汇总多 Node + 摘要同步 + 跨机转发 Command/Gate）+ **远端工作区与联邦同专题规划**。
> **本期明确不做**：IM（飞书/企微等）——与联邦解绑；继续由 [21](../design/21-channels-extensibility.md) 只管 IM 扩展预留。
> 与运行态画布调研正交：[work-canvas-and-case-tree.md](work-canvas-and-case-tree.md)（Case 活树编排在 Hub，子 Work 在执行 Node）。

---

## 1. 背景与拍板

现稿（[21](../design/21-channels-extensibility.md)、D90、README R5）把 **IM** 与 **Hub 联邦** 捆成「第一期不做」。产品已改口：

| 项 | 本期 |
|---|---|
| **Hub-Node 真联邦（方案 B）** | **要做**：Hub 聚合多 Node 视图；按 `global_pos` 增量同步摘要；Hub 可转发 Gate/Command 到执行 Node |
| **远端工作区** | **与联邦同专题必须一起规划**（执行落点、`workspaceId`↔Node、不可达态、spawn 带 node） |
| **IM / 公网渠道** | **不做**；21 收缩为仅 IM 扩展点，联邦从 21 拆出独立 design |

本机单机路径（`127.0.0.1` + 本机 token）仍是默认；联邦是显式开启的多机拓扑，不是替换本机模型。

---

## 2. 两个概念必须同规划、勿混名

### 2.0 对齐认知（产品一句话）

> **运行时全在远端 Node 上跑；人要看的状态与数据，与主机（Hub）侧一起呈现在同一张 Web 里。**

- **跑**：Agent、Flow、Lease、worktree、sys-ops、blob 落盘 —— 都在执行 Node。
- **看 / 点**：列表、Inbox、画布、Gate、两段式 Diff、决策链 —— Hub Web（及 CLI）统一呈现；写操作经 Hub **转发**到 Node，不是在浏览器本机执行。
- **不是**：把远端目录 FUSE/SMB 挂到主机再当本地仓跑；也不是把 Node 的 DB/worktree 全量复制到 Hub。

### 2.1 概念表

| 概念 | 是什么 | 不是什么 |
|---|---|---|
| **Hub 联邦** | 多台机器各跑 Studio **Node**（独立 DB、本地磁盘、本地 Lease）；**Hub** 做目录/摘要/路由与 **统一 Web 呈现**，不跨机复制全库、不直改对方 SQLite/worktree | 不是把多机合成一个 DB |
| **远端工作区** | 逻辑工作区的 **执行落点** 在指定 Node 的本地 `rootPath`（及该 Node 上的 isolation/Lease）；主机 Web 看得到、拍得了，活只在 Node 上跑 | 不是 VS Code Remote-SSH 式「本机挂远端盘再本地执行」；本期不把 worktree 目录同步到 Hub 磁盘 |

**同规划原因**：没有「Work/Case 绑在哪台 Node、哪条本地 root」，Hub 上的 Inbox/画布/Gate 转发无处落地；没有联邦路由，远端工作区只是另一台孤立 Studio，主机 Web 无法「一起呈现」。

```text
人 ↔ Hub Web/CLI（统一呈现：状态、Inbox、画布、Diff 视图 + 转发拍板）
        │  HTTP/WS（复用 09 StudioClient；跨机鉴权）
        ▼
   Node A / Node B / …（全部运行时：独立 events DB + WorkspaceOps + Agent）
        │
        ▼
   远端工作区 = 登记在某 Node 上的 WorkspaceConfig.rootPath
   Lease / Diff 权威数据 / Agent cwd 只存在于该 Node；Hub 按需拉摘要或代理正文供展示
```

---

## 3. 目标拓扑（方案 B 最小可交付）

### 3.1 角色

| 角色 | 职责 |
|---|---|
| **Node** | 完整 Studio server：聚合、持久化、sys-ops、Lease、跑 Agent；对外暴露已鉴权 HTTP/WS |
| **Hub** | 联邦控制面：成员目录、摘要投影、跨机 Command 转发、统一 Inbox/列表 UI；**默认不**在 Hub 本机跑业务 Work（可配置「Hub 兼 Node」但语义上仍是成员之一） |
| **客户端** | `nan --server <hub-or-node-url>` / Web 连 Hub（或直连 Node 做运维） |

### 3.2 本期最小切片（建议 AC 边界）

**做：**

1. ≥2 Node 注册到 1 Hub（内网）；显式 `--server` / Hub URL。
2. Hub 按各 Node 的 `global_pos` **增量拉摘要**（白名单字段）；断线补齐；每机 DB 独立。
3. Hub UI：跨机 Work/Case/Run **列表 + 状态 + Inbox**；点进详情可看摘要；需要全文 transcript/blob/Diff 时 **按需向所属 Node 拉取**（或深链打开 Node）。
4. Hub **转发**人闸 Command（`node.approve` / `reject` / `lease.land` 建议确认等）到目标 Node；幂等键带 `nodeId`；遵守对方 `STALE_VIEW`。
5. **远端工作区登记**：`WorkspaceRef = { nodeId, workspaceId }`；`spawn_work` / Case 分支必须带执行 Node；Node 不可达时 Inbox 显示机器态，禁止假装本地可写。

**不做（本期）：**

- IM / 公网 webhook / 任意公网裸露（可文档预留，不实现）
- 跨机复制 events 全量、同步 worktree 目录到 Hub
- 多 Hub 高可用、复杂组织目录 ACL
- Hub 静默代执行 `lease.land`（合回仍在目标 Node 上、人显式拍板）

---

## 4. 远端工作区模型（与 07 对齐的增量）

### 4.1 配置分层

```text
Hub 联邦目录（成员）
  nodeId, baseUrl, channel, displayName, status, lastHelloAt, protocol…

各 Node 本地 config/workspaces.json（仍属该机）
  WorkspaceConfig { id, rootPath, isolation, … }   // rootPath 永远是该 Node 本机路径

联邦可见引用
  FederatedWorkspace = { nodeId, workspaceId, title, isolation, topologySummary? }
```

- **不**在 Hub 上存一份可执行的 `rootPath` 拷贝当权威；权威在 Node。
- Hub 投影只存引用 + 健康/摘要，供 Case/画布选「在哪台机器的哪个仓」干活。

### 4.2 与 Case / 画布

- Case 可在 Hub 侧创建与编排（事件可落 Hub 或「编排 Node」——正式 design 二选一锁死；**推荐 Case 事件落 Hub 编排流，子 Work 事件落执行 Node**）。
- `case.branch_add` / `spawn_work` 的 Effect 必须带 `nodeId`（或默认策略：继承 Case 绑定 Node / 人在灰卡上选 Node）。
- 画布 `canvas.isolation`（shared/parallel/direct）语义落在 **执行 Node 本地**；Hub 只展示，不在 Hub 盘上 mount。
- 外部等待卡（Wait）可在 Hub Inbox 投喂元数据；附件 blob **写入执行 Node**（或 Hub 收后转发存储到 Node），避免 Hub 成文件中转黑洞——正式稿需定一种。

### 4.3 不可达与降级

| Node 状态 | Hub 行为 |
|---|---|
| online | 摘要同步 + 可转发 Command + 可按需拉 Diff |
| degraded（慢/部分失败） | 列表标黄；写 Command 前确认 |
| offline | Inbox 保留待办但标记「机器不可达」；禁止新建绑该 Node 的 Work；已有运行态显示最后已知快照 |

---

## 5. 同步与协议 gap（正式 design 必须锁）

基于现有地基：[03](../design/03-persistence-and-recovery.md) `global_pos` 增量读、[09](../design/09-gateway-protocol.md) 复用 HTTP/WS、[01](../design/01-kernel-and-events.md) 多客户端还原。

| 缺口 | 要锁的内容 |
|---|---|
| **摘要白名单** | 哪些 envelope/投影字段进 Hub（Work 状态、Case 拓扑摘要、Inbox 项、Gate 元数据）；哪些永不跨机（全量 transcript、patch 正文默认按需） |
| **拉推模型** | Hub 拉 Node vs Node 推 Hub；心跳与 `global_pos` 水位；背压 |
| **Command 路由** | `FederatedCommand { targetNodeId, command, idempotencyKey }`；Hub 不 interpret 业务，只转发；错误码映射（含 `STALE_VIEW`） |
| **鉴权** | 跨机 token / 成员配对；只读观察 vs 可拍板角色；替换「仅 127.0.0.1 Host 白名单」为 **绑定模式**：本机模式保持旧规则，联邦监听模式另开 bind + 成员 TLS/token（内网默认） |
| **`--server`** | CLI/Web 可指向 Hub 或 Node URL；与 12 channel 握手仍校验 `channel` |
| **blob/Diff** | 按需：`GET` Node 既有 Diff API；Hub 代理或浏览器直连 Node（CORS/cookie 策略要定） |
| **版本门闩** | 成员 `protocol.major` / `buildId` 不兼容时拒绝入联邦或只读 |

---

## 6. 对现有文档的冲击（回写清单）

| 文档 | 动作 |
|---|---|
| **新 design**（建议 `22-hub-federation-and-remote-workspace.md`） | 本文收敛后的权威规格：拓扑、远端工作区引用、同步、路由、鉴权、AC |
| [21](../design/21-channels-extensibility.md) | **收缩为仅 IM**：删「Hub 第一期不做」捆绑；联邦改外链 22 |
| [README](../README.md) §7 / D90 | 拆分：IM 延后；Hub+远端工作区进本期里程碑（R 序号与 Case 活树一并重切） |
| [03](../design/03-persistence-and-recovery.md) | 「远端联邦日后」→ 指向 22；补摘要同步与水位 |
| [04](../design/04-server-and-cli-lifecycle.md) | 本机 vs 联邦监听；Host 白名单分模式；成员 hello |
| [09](../design/09-gateway-protocol.md) | 联邦转发信封、角色 token；仍复用 StudioClient |
| [11](../design/11-cli-surface.md) | 开放 `--server`；`nan hub` / `nan node` 成员管理（命令名正式稿定） |
| [07](../design/07-workspace-and-isolation.md) | `FederatedWorkspace` 引用；Lease 仍仅 Node 本地 |
| [19](../design/19-assistant-and-case.md) | spawn/分支带 `nodeId`；去掉「联邦第一期不做」一口吻 |
| [12](../design/12-channels-and-isolation.md) | 联邦成员上的 prod/dev channel 不得跨 channel 联邦混连 |

---

## 7. 与 Case 活树、画布的交界

- 活树/灰卡/拉合指令仍按 [work-canvas-and-case-tree.md](work-canvas-and-case-tree.md)；**多一列：节点执行 Node**。
- 汇合卡跨 Node 时：只汇合**摘要与产物引用**；集成验证必须落在**明确选定的一个集成 Node**（新建集成 Lease 在该机），禁止 Hub 本机假装合码。
- `canvas.isolation` 切换门闩仍在执行 Node 上判定；Hub 只发起经转发的设置 Command。

---

## 8. 建议里程碑切法（待与 Case 活树一并拍）

| 切片 | 内容 |
|---|---|
| **联邦 M1** | 成员注册 + hello/健康 + `--server` 连 Hub/Node + Host/鉴权分模式 |
| **联邦 M2** | `global_pos` 摘要同步 + Hub 跨机列表/Inbox |
| **联邦 M3** | Command 转发（Gate/Land 确认）+ 按需 Diff/blob |
| **联邦 M4** | 远端工作区引用进 Case/spawn + 不可达态 + 跨 Node 汇合选集成 Node |

IM 全程不在上述切片内。

---

## 9. 开放问题（下一轮对话优先锁）

1. **Case 事件权威落在哪**：Hub 编排流 vs 指定「编排 Node」？
2. **Hub 是否允许兼 Node**：同一进程双角色，还是强制分离部署？
3. **Diff 路径**：Hub 反向代理 vs 浏览器/CLI 直连 Node？
4. **成员配对 UX**：预共享 token 文件 / 一次性 join 码 / mTLS？
5. **与 R 编号**：联邦 M1–M4 挂入 R1–R5 的哪几格（需和 Case 活树提前、蓝图后置一起改 README）？

---

## 10. 一句话

**运行时全在远端 Node；状态与数据在主机 Hub Web 统一呈现（摘要同步 + 按需拉取 + Command 转发）。本期做真 Hub 联邦并同规划远端工作区；本期不做 IM；21/D90「联邦延后」作废，拆出独立 design；本机单机模式仍为默认。**

---

## 11. 已对齐决策（对话收敛）

| # | 决策 | 结论 |
|---|---|---|
| H1 | 联邦形态 | 方案 B：Hub 汇总多 Node + 摘要同步 + 跨机转发 Command/Gate |
| H2 | IM | 本期不做；与联邦解绑 |
| H3 | 远端工作区认知 | 运行时全在 Node；主机 Web 统一呈现状态与数据（§2.0） |
| H4 | Case 事件权威 | 落 Hub 编排流；子 Work/Lease 在执行 Node |
| H5 | Hub 兼 Node | 允许同一进程双角色 |
| H6 | Diff/blob 展示 | Hub 反向代理按需拉取 |
| H7 | 成员配对 | 预共享 join token + 内网 baseUrl |
| H8 | 监听模式 | 默认本机 `127.0.0.1`；显式联邦 bind 才听内网 |
| H9 | 跨 Node 汇合 | 汇合卡显式选集成 Node |
| H10 | Wait 附件 | 写入执行 Node blob（Hub 可转发投喂） |
| H11 | spawn Node | Case 默认 `nodeId`，灰卡可改 |
| H12 | 最小刀 | 2 Node + 1 Hub；不复制 DB/worktree；不 IM |
| A1 | 单机默认形态 | **普通单机 server（非联邦壳）**；显式开启/加入联邦后才有成员目录与跨机 Inbox；Hub 兼 Node 是开启后的角色，不是默认身份 |
| A2 | 摘要白名单 | **必同步**：健康、Work/Run/Case id+状态+标题、Inbox 项、Case 拓扑摘要、Lease dirty/landing 布尔。**按需拉**：吐字/transcript/patch/blob/decision 细目。**永不自动同步**：worktree、全库、临时凭证、本机 token |
| A3 | 同步方向 | **Hub 拉 Node**（`global_pos` 增量）；断线由 Hub 补拉；Node 不承担推送 |
| A4 | 跨 Node 汇合拿码 | **交付物引用 + 按需取**：上游登记摘要/BlobRef/路径/分支；集成 Node 经 Hub 向源 Node 拉取所需产物再验证。共享 remote 上的 branch ref 可作为 A 的特例（集成机 git fetch），不默认 rsync worktree |
| A5 | orchestrator Run 位置 | **在 Hub**：人连 Hub 聊编排师；Context 用联邦摘要；spawn 转发到执行 Node |
| A6 | 灰卡草稿存储 | **写入 Case 事件流并标 `draft`**：刷新可恢复、可审计；确认后转正式并 spawn；删灰卡亦为事件 |
| A7 | canvas.isolation 默认 | **默认 `parallel`**；创建时可改；Workspace 不允许 worktree 时自动降为 `shared`/`direct` |
| A8 | 里程碑与闸门 | **docs 全量交付**：design 01–21 + research 覆盖项均落地；README 改为 Hub 做、IM 不做；Case 活树与运行态画布按 research；实现同时回写 design/22 与相关文；不接受「最小 Demo」砍刀 |

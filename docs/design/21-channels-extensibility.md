# 21 · IM 渠道扩展点：本期不做 SDK，仅留占位

> 依赖：[01](01-kernel-and-events.md)、[04](04-server-and-cli-lifecycle.md)、[09](09-gateway-protocol.md)、[19](19-assistant-and-case.md)。
> **本期不交付**：飞书/企微等 IM 渠道、对外公网 webhook。
> 注：Hub 联邦与远端工作区（含 CLI `--server <url>`）已按 research H1–H12 / A1–A8 裁决转至 [22-hub-federation-and-remote-workspace.md](22-hub-federation-and-remote-workspace.md) 交付。本文仅锁 **IM 扩展点与 `settings.channels: []` 校验规则**。

---

## 1. 决策

| 项 | 本期状态 | 说明 |
|---|---|---|
| IM `ChannelAdapter` | **不实现**；保留端口与 `REGISTERED_CHANNELS` 注册位 | 按渠道增量加适配器，`settings.channels` 非空报 `CONFIG_FEATURE_UNAVAILABLE` |
| 条件唤醒探测器（文件/webhook 等） | Case 具备 `WaitArm`（19）；**不**接外部 IM 推送 | 接 runtime 端口即可 |
| Hub-Node 联邦 | **已移交 [22](22-hub-federation-and-remote-workspace.md) 交付** | 默认单机仍零联邦壳（A1），显式开启后复用 HTTP/WS |
| CLI `--server <url>` | **已随网关与联邦交付** | 连接指定 server（[11](11-cli-surface.md)） |

**一句话：IM 本期零 SDK、零公网 webhook；server 边界保留平级 `ChannelAdapter` 扩展位。**

---

## 2. 必须预留的扩展点

### 2.1 分层（不可破）

```text
ChannelAdapter（日后，packages/server）
        │  只依赖 protocol 信封 + StudioClient / engine 门面
        ▼
   POST /api/commands · WS 订阅 · 配置写入     ← 与 CLI/Web 同一条路
        │
        ✗ 禁止 Adapter → import core / 直开 SQLite / 直改 worktree
```

与 01 §10、15（Adapter 模式）、19（助理 HTTP 经 engine）一致。第一期即使没有 Adapter 实现，也 **禁止** 在 `core` / `apps/web` 里写死「唯一入口是浏览器」的假设。

### 2.2 `ChannelAdapter` 端口形状（占位，不落业务）

第一期可只在 `protocol` 或 `server` 放 **空接口 + 注释**，或 `channels: []` 注册表；不接真实 SDK。

```ts
/** 日后实现；第一期无实现类注册 */
export interface ChannelAdapter {
  readonly id: string;             // 'feishu' | 'wecom' | …
  start(ctx: ChannelContext): Promise<void>;
  stop(): Promise<void>;
  send?(out: OutboundMessage): Promise<void>;
}

export interface ChannelContext {
  readonly dispatch: StudioClient['dispatch'];   // 或等价：只暴露经鉴权的 command 入口
  readonly notify: (msg: OutboundMessage) => void; // 由 server 注入；Adapter 不自己推 WS
}
```

- 入站最终必须变成 **已有** Command / Signal（`assistant.chat`、`case.*`、`node.approve`…），不新增「IM 专用聚合」。
- 出站只消费 server 已有的通知/投影钩子，不复制一套事件总线。

### 2.3 忙闲与生命周期（已定，保持）

04 已定：**定时唤醒、IM 渠道不算忙**。第一期实现 `BusyReport` 时继续遵守——日后挂上 Adapter 时不必改「忙」语义，也避免更新/重启逻辑把渠道重连当成运行中任务。

### 2.4 协议复用（已定，保持）

09：远端/联邦 **复用** 同一 HTTP + WS，不另起 SSE/私有 RPC。第一期：

- 保持 `StudioClient` 为唯一客户端抽象（CLI/Web 已走这条）；
- 不在协议里删除「可多客户端」的假设（幂等键、`STALE_VIEW`、WS 补发）；
- **不**提前实现 Hub 同步 API；若有预留路径，仅文档级，不暴露半成品路由。

### 2.5 配置挂钩（空壳即可）

```text
config/settings.json（或日后 channels.json）
  channels: []          // 第一期恒为空数组；校验：未知字段 warning，非空则「本版本不支持」诊断
```

- 第一期读到非空 `channels` → `CONFIG_FEATURE_UNAVAILABLE`（或等价），**不静默忽略**（与「不静默丢能力」一致）。
- 密钥、租户映射表结构 **不在第一期定死**；只保证设置项有扩展位，避免把 `settings` 收成「无额外键」的死 schema。

### 2.6 Case / 编排师

- 19 的决策流水线、handoff、本地唤醒形状可按 R5 做；**入口**仍是 CLI/Web/`orchestrator` 会话。
- 文档与 UML 写「日后 IM 经 Adapter 投递同一 Command」，不写具体飞书字段。
- 不把「必须有 IM」写进 Case 的 AC。

---

## 3. 第一期明确不做（防范围爬升）

- 任何飞书/企微/Slack SDK 依赖进入默认安装包
- `--server`、跨机 token 联邦、公网 webhook 入站
- 为 IM 单独做 Diff/gate UI
- 在未有 Adapter 前假装「渠道已接通」的 UI 入口（可有「即将支持」文案，不可半残连接按钮）

---

## 4. 日后补专题时再定的内容（此刻不锁死）

以下 **故意留空**，避免第一期设计过度：

- 各 IM 的消息 ↔ Command 字段映射与线程模型
- `(channel, externalUser) → Case/编排师` 路由表精细 ACL
- Hub `global_pos` 摘要白名单与只读 token 角色
- 出站通知级别（哪些 gate 推 IM）
- 多租户机器人与组织目录

启用时新开 design（或扩写本文），并回写 D 决策表；**不得**借机改 Command 语义或让 Adapter 进 core。

---

## 5. 验收（第一期只需这些）

- **AC-X1**：代码检索无 IM SDK；`channels` 配置非空时启动/加载给出明确「不支持」诊断。
- **AC-X2**：`BusyReport` 语义与 04 一致（文档 + 测例注明渠道未来不计忙）。
- **AC-X3**：server 包边界测试（15）：不存在 `core` 被 `channels/*` 反向依赖的结构；占位模块目录可空。
- **AC-X4**：09 `StudioClient` 仍是 CLI/Web 共用；无第二套「仅 Web」写入路径。

---

## 6. 文档同步

- README：R5 拆成「Case/编排师（做）」与「IM/Hub（不做，见本文）」；D90
- 09/04/11/19：外链本文，去掉「第一期就要接 IM」的口吻
- 03 远端联邦行：改为「日后；扩展约束见 21」

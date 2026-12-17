# 09 · 网关协议（HTTP + WebSocket）

> 依赖：[01](01-kernel-and-events.md)、[04](04-server-and-cli-lifecycle.md)、[05](05-execution-model.md)、[06](06-agent-run-and-engines.md)、[07](07-workspace-and-isolation.md)。
> 范围：客户端与 server 之间的线协议：HTTP 指令与查询、WebSocket 订阅、错误与幂等、过时视图保护、`packages/client`、server 边界校验、Agent 使用的临时凭证。
> 进程、发现、鉴权、握手、版本不一致见 04，本文不重复。
> 落地：R1（本地网关）、R5（Hub 联邦转发/代理，见 [22](22-hub-federation-and-remote-workspace.md)）。IM 渠道第一期不做，扩展占位见 [21](21-channels-extensibility.md)。

---

## 1. 来自 nan-dsh-plugin 的已验证事实

参考：`src/host/sse.ts`、`routes.ts`、`routes/*.ts`、`index.ts`、`src/client/sse-client.ts`、`tools/flow-tool.ts`。

| 事实 | 对设计的影响 |
|---|---|
| 一条全局 SSE 通道，只推「某类对象的某个 id 变了」（`scope + id + kind`），客户端收到后用 HTTP 重拉全量 | 改为「状态 + 增量事件」（D4） |
| 没有序号，也不补发；断线期间的通知会丢 | 按 `seq` / `offset` 补发 |
| Agent 吐字也是逐次发通知，客户端整体重拉 Run | 吐字走流式帧（D13） |
| SSE 心跳 20 秒 | 沿用 |
| 配置写入与业务操作混在同一批 REST 路由里 | 分成业务指令与配置写入两类（§3） |
| `flow-tool.mjs` 让 Agent 直接读写存储 | 改为 `nan` CLI → server + 临时凭证（§8） |

---

## 2. 总体

| 通道 | 用途 |
|---|---|
| **HTTP** | 全部写入（业务指令、配置写入、上传）和查询；可以直接用 curl 调试 |
| **WebSocket**（`GET /api/ws`） | 每个客户端一条，多路复用全部订阅 |

所有请求的鉴权、`Host` / `Origin` 校验按 04 §4。协议版本按 04 §6.2：WS 子协议为 `nan.v<major>`，`major` 不同时拒绝升级。

---

## 3. HTTP 写入

### 3.1 业务指令：`POST /api/commands`

```http
POST /api/commands
Authorization: Bearer <token>
Idempotency-Key: 6f1c…            （可选；建议所有客户端都带）
Content-Type: application/json

{ "command": { "type": "node.approve", "workId": "w_…", "nodeId": "n_…", "attempt": 2, "comment": "ok" } }
```

```ts
// 成功：200
interface CommandResponse { readonly ack: DispatchAck }        // 01 §9：streamId、fromSeq、toSeq
// 失败：见 §5
```

- `command` 是 protocol 中所有公开指令的判别联合（`type` 区分）。目标聚合由 protocol 里的纯函数 `routeCommand(command) → StreamId` 决定；`work.create` 这类创建型指令由 server 分配 id，并在 `ack.streamId` 中返回。
- server 在边界用 zod 校验（§7），再交给 engine 的邮箱。

**幂等**：

| 规则 | 说明 |
|---|---|
| 作用范围 | `(凭证主体, Idempotency-Key)`；主 token、浏览器会话、每个临时凭证各自独立 |
| 保存 | server 内存中保留 10 分钟（key → 请求体哈希 + 结果）；server 重启后清空 |
| 相同 key、相同请求体 | 直接返回第一次的结果；第一次还在执行时等待它完成 |
| 相同 key、不同请求体 | `422 IDEMPOTENCY_MISMATCH` |

### 3.2 配置写入：`/api/config/*`

配置不做事件溯源（D19），由 server 直接写 `config/` 下的文件（03 §2），写完后在 `config` 主题广播变化。

| 路由 | 说明 |
|---|---|
| `GET /api/config/:kind` / `GET /api/config/:kind/:id` | `kind`：`settings`、`workspaces`、`agents`、`flows`、`assets`… |
| `PUT /api/config/:kind/:id` | 带 `If-Match: <etag>`（文件内容哈希），不一致返回 `412 CONFIG_CONFLICT`，防止覆盖别人（或手工编辑）的改动 |
| `DELETE /api/config/:kind/:id` | 同上 |
| `POST /api/config/:kind/validate` | 只校验不写入，返回诊断 |

- 写入前做与加载时相同的校验（例如 06 §6.2 的权限能力检查、07 §2.2 的工作区不变量），不通过返回 `400` 和诊断列表。
- 写入采用临时文件 + rename；每次写入在 `runtime/logs/config-audit.jsonl` 记一行（谁、何时、哪个文件、前后哈希）。
- 文件种类、扩展名与字段见配置专题 [10 §2、§3](10-configuration-and-agents.md)：`agents` 是 `.md`（Markdown + YAML 头），`settings` / `workspaces` / `flows` 是 `.json`；写入一律写当前最新的 `schemaVersion`。

### 3.3 上传：`POST /api/blobs`

原始请求体 + `Content-Type`，返回 `BlobRef { sha256, size, mime }`（03 §2）。单个上限 20 MB（可配置）。图片附件、导入文件都先上传成 blob，再在指令里引用。

`nan work new --attach` 就是「先调这里，再把返回的 `BlobRef` 放进 `work.create.input.attachments`」（[11 §6](11-cli-surface.md)）；图片的限制与三路落地方式见 [06 §5.3](06-agent-run-and-engines.md)。

---

## 4. HTTP 查询

| 路由 | 返回 |
|---|---|
| `GET /api/health` / `GET /api/hello` | 04 §4、§5 |
| `GET /api/works` · `GET /api/works/:id` | 摘要列表（支持 `status`、`limit`、`cursor`）· `{ state, lastSeq }` |
| `GET /api/runs` · `GET /api/runs/:id` | 同上 |
| `GET /api/leases` · `GET /api/leases/:id` | 同上 |
| `GET /api/streams/:streamId/events?afterSeq=` | 原始事件（调试、导出用） |
| `GET /api/turns/:turnId/frames?from=&limit=` | 流式帧 |
| `GET /api/turns/:turnId/transcript` | 完整记录（06 §5.1） |
| `GET /api/blobs/:sha256` | blob 内容 |
| `GET /api/inbox` | 待处理收件箱（06 §6.4） |
| `GET /api/workspaces/:id/topology` · `/orphans` | 07 §2.2、§9.2 |
| `GET /api/locks` | 全部锁桶快照（07 §4.1） |
| `GET /api/engines` | 各引擎的探测结果（06 §5） |
| `GET /api/works/:workId/diff/summary` · `/diff/file` | 两段式 Diff（[16 §3](16-review-and-web.md)）；`file` 必填 `path` |
| `GET /api/leases/:leaseId/diff/summary` · `/diff/file` | 合回场景 Diff（16 §3） |
| `GET /api/works/:workId/decision-chain` | gate 决策时间线（16 §4） |
| `POST /api/admin/restart` · `/backup` · `/rebuild-projections` · `/config-reload` | 04 §6.4、03 §8.4、[10 §5.2](10-configuration-and-agents.md)（`nan config reload`） |

列表一律用游标分页：`cursor` 不透明，`limit` 默认 50、最大 200。Diff / decision-chain 为只读查询，不走 `Idempotency-Key`。

---

## 5. 错误

```ts
interface ErrorResponse {
  readonly error: { readonly code: string; readonly message: string; readonly details?: JsonValue };
}
```

| HTTP 状态 | 错误码（举例） |
|---|---|
| 400 | `INVALID_COMMAND_PAYLOAD`、配置校验失败 |
| 401 | `UNAUTHENTICATED` |
| 403 | `FORBIDDEN`（凭证权限不足，§8）、`ORIGIN_REJECTED` |
| 404 | `WORK_NOT_FOUND`、`NODE_NOT_FOUND`、`RUN_NOT_FOUND`… |
| 409 | `INVALID_STATE_TRANSITION`、`STALE_VIEW`、`WORK_ALREADY_TERMINAL`、`RUN_BUSY` |
| 412 | `CONFIG_CONFLICT` |
| 422 | `IDEMPOTENCY_MISMATCH` |
| 503 | `STORE_UNAVAILABLE`、`SERVER_RESTARTING` |
| 500 | `INTERNAL_ERROR` |

---

## 6. 过时视图保护（对 05 的修订）

人可能看着旧的界面点按钮。会改变执行走向的人工指令都要带上**自己看到的版本**，与当前状态不一致时返回 `409 STALE_VIEW`，`details` 带上当前版本，客户端刷新后让人重新确认。

| 指令 | 版本字段 | 不一致的含义 |
|---|---|---|
| `node.approve` / `node.reject` | `attempt` | gate 已经被打回、重跑过，看到的不是当前这次的产出 |
| `node.retry` / `node.rerun` | `attempt` | 节点已被别人重试过 |
| `blackboard.patch` | `seenSeq`（Work 的 `lastSeq`） | 黑板在此之后被改过 |
| `lease.land` / `lease.release` / `lease.sync` | `seenSeq`（Lease 的 `lastSeq`） | 租约状态已变化 |
| `permission.decide` | `requestId` | 请求已被裁决或已作废 |

`work.cancel` 不需要版本：取消在任何时候的语义都一样。

---

## 7. WebSocket

### 7.1 帧

所有帧都是 JSON 文本帧。

```ts
// 客户端 → server
type ClientFrame =
  | { readonly t: 'sub'; readonly id: string; readonly topic: Topic; readonly from?: number }
  | { readonly t: 'unsub'; readonly id: string }
  | { readonly t: 'ping' };

// server → 客户端
type ServerFrame =
  | { readonly t: 'events'; readonly sub: string; readonly envelopes: readonly AnyEnvelope[] }
  | { readonly t: 'frames'; readonly sub: string; readonly frames: readonly StreamFrame[] }
  | { readonly t: 'summary'; readonly sub: string; readonly change: SummaryChange }
  | { readonly t: 'snapshot'; readonly sub: string; readonly data: JsonValue }
  | { readonly t: 'resync'; readonly sub: string; readonly reason: 'slow' | 'gap' | 'invalid_from' }
  | { readonly t: 'system'; readonly kind: SystemEventKind; readonly data?: JsonValue }
  | { readonly t: 'error'; readonly sub?: string; readonly error: ErrorResponse['error'] }
  | { readonly t: 'pong' };
```

### 7.2 主题

| 主题 | 内容 | `from` | 帧类型 |
|---|---|---|---|
| `stream:<streamId>` | 一个 Work / Run / Lease 的领域事件 | `afterSeq` | `events` |
| `turn:<turnId>` | 一轮的流式帧 | `fromOffset` | `frames` |
| `list:works` / `list:runs` / `list:leases` | 列表摘要变化 | — | 先推全量 `summary`，再推增量 |
| `inbox` | 待处理收件箱 | — | `snapshot`（每次变化推全量；条目少） |
| `locks` | 锁桶快照 | — | `snapshot` |
| `config` | 配置变化：`{ kind, id, etag, change: 'put' \| 'delete' }` | — | `snapshot` |
| `system` | server 状态 | — | `system` |

`system` 的种类：`server.restarting`、`server.pending_restart{ remaining }`、`server.restart_cancelled`。所有连接默认都会收到 `system`，不需要订阅。

### 7.3 订阅流程

```text
收到 sub{ topic: 'stream:work:w1', from: 120 }
1. 注册实时监听，后续事件先进缓冲区
2. 从 EventStore 读 seq > 120 的事件，发出 events
3. 发出缓冲区中 seq 大于已发最大值的事件（按 seq 去重），之后直接实时转发
```

`turn:` 主题同理，按 `offset` 去重。`from` 超出范围（比当前最大值还大）时发 `resync{ reason: 'invalid_from' }`。

### 7.4 积压与慢消费者（对 01 §7.1 的修订）

| 对象 | 规则 |
|---|---|
| 事件订阅 | 某个订阅待发送的事件超过 2000 条或 4 MB → 丢弃该订阅的缓冲，发 `resync{ reason: 'slow' }`，**只重置这一个订阅**；客户端用最后收到的 `seq` 重新 `sub` |
| 流式帧订阅 | 来不及发送的帧直接丢弃，发 `resync{ reason: 'gap' }`；客户端按最后的 `offset` 重新订阅，或用 HTTP 补拉 |
| 整条连接 | socket 的待发送字节超过 16 MB → 以 `1013` 关闭；客户端重连后对所有订阅从断点恢复 |
| 单连接订阅数 | 上限 256 |

### 7.5 心跳与重连

- server 每 20 秒发一次 WS ping；40 秒内没有任何来自客户端的帧或 pong，就关闭连接。
- 客户端重连：退避 0.5 秒起、倍增、上限 10 秒；重连后先 `GET /api/hello`（04 §5），`buildId` 变化时通知界面；然后对每个订阅用最后的 `seq` / `offset` 重新订阅。

---

## 8. Agent 使用的临时凭证

外部 CLI 的 Agent 需要读写 Studio 的业务对象时（例如插件中 Lightflow Architect 生成并保存流程），通过 `nan` CLI 调用 server，遵守单写者原则（D25、D52）。

### 8.1 签发与注入

- `TurnCredentialIssuer` 端口定义在 `packages/engine/src/ports/`（含 `issue` 与 `revoke(turnId)`，接口见 01 §8；memory 模式下默认使用 `NoopTurnCredentialIssuer`，常驻模式下由 `packages/server` 提供内存凭证表实现并在启动时注入 `engine`）。
- 每轮开始执行 `drive_turn` 前（06 §4.4），`engine` 调用 `TurnCredentialIssuer.issue` 签发临时凭证写入 `TurnRequest.injectedEnv` 供 runtime 注入子进程环境变量，并在 `drive_turn` 的 `finally` 块中统一调用 `revoke(turnId)` 强制销卡：

| 变量 | 值 |
|---|---|
| `NAN_STUDIO_URL` | `http://127.0.0.1:<port>` |
| `NAN_STUDIO_TOKEN` | 临时凭证（32 字节随机数） |
| `NAN_TURN_ID` | 本轮 turnId |
| `NAN_STUDIO_CRED_CHANNEL` | 签发凭证的 server 所在的通道（12 §4） |

- 凭证只保存在 server 内存中：`{ turnId, runId, origin, scopes, expiresAt }`。本轮结束（完成、失败、中止、中断）时立即作废；server 重启后全部作废。
- `nan` CLI 检测到 `NAN_STUDIO_TOKEN`，**并且** `NAN_STUDIO_CRED_CHANNEL` 与自己的通道一致时，才使用它而不是读取 `server.json`；通道不一致或缺少这个变量时，忽略全部继承来的凭证变量，按自己的 home 走正常发现流程（12 §4）。这样，正式版 Agent 在 nan-studio 仓库里运行开发版 CLI 时，不会连到正式版 server。

### 8.2 权限范围

| 范围 | 允许 | 默认授予 |
|---|---|---|
| `read` | 本轮所属 Work（或 Run）及其上游节点产出的查询；配置的只读查询 | 所有 Agent |
| `config.validate` | `POST /api/config/:kind/validate` | 所有 Agent |
| `config.write:<kind>` | 对应类型配置的写入（如 `flows`、`agents`、`prompts`） | 只授予在 Agent 文件的 `studioAccess` 中声明了该能力的 Agent（如流程架构师），字段见 [10 §3.1](10-configuration-and-agents.md) |

**永远不授予的指令**（只有人能做）：`node.approve`、`node.reject`、`node.retry`、`node.rerun`、`work.cancel`、`lease.land`、`lease.release`、`lease.sync`、`permission.decide`、`blackboard.patch`、`/api/admin/*`。CLI 侧同样拒绝在使用临时凭证时执行 `nan update` 与 `nan server stop|restart`。Agent 无论如何都不能批准或推进自己所在的流程。

- 不允许订阅 WebSocket；只能用 HTTP。
- Agent 发起的配置写入在审计日志中记为 `by: { turnId, runId, agentId }`。

### 8.3 边界说明

Agent 与用户以同一个系统账号运行，`auto` 档位下技术上可以读取 `runtime/server.json` 中的主 token。临时凭证是**防误操作的护栏，不是安全边界**：它保证按正常途径工作的 Agent 只能做被允许的事，并让 Agent 的写入可追溯；不能防御刻意越权的 Agent。

---

## 9. `packages/client`（对 01 / README 分层的修订）

- 新增 `packages/client`：`RemoteStudioClient`，实现 `StudioClient`，只依赖 `protocol`；使用全局 `fetch` 和 `WebSocket`（浏览器和 Node ≥ 24 都有）。
- `apps/web` 与 `apps/cli`（attach 模式）共用它；`InProcessStudioClient` 仍由 engine 提供（memory 模式）。
- 包边界：可依赖 `protocol`；`lib: ES2022 + DOM`；lint 禁止 `node:*` 导入和其他内部包。
- 分层从 6+3 变为 **7+3**。

### 9.1 `StudioClient`（合并 01、06、07 的新增）

```ts
export interface StudioClient {
  dispatch(command: AnyCommand, opts?: { idempotencyKey?: string }): Promise<CommandResult<DispatchAck>>;

  // 查询
  getWork(id: WorkId): Promise<CommandResult<WorkState>>;
  listWorks(q?: ListQuery): Promise<CommandResult<Page<WorkSummary>>>;
  getRun(id: RunId): Promise<CommandResult<RunState>>;
  listRuns(q?: ListQuery): Promise<CommandResult<Page<RunSummary>>>;
  getLease(id: LeaseId): Promise<CommandResult<LeaseState>>;
  getTranscript(turnId: TurnId): Promise<CommandResult<Transcript>>;
  getInbox(): Promise<CommandResult<readonly InboxItem[]>>;

  // 订阅（都返回 Unsubscribe；断线重连与断点续订由实现负责，对调用方透明）
  subscribe(streamId: StreamId, opts: { afterSeq: number }, listener: (e: AnyEnvelope) => void): Unsubscribe;
  subscribeStream(turnId: TurnId, opts: { fromOffset: number }, listener: (f: readonly StreamFrame[]) => void): Unsubscribe;
  subscribeList(kind: 'works' | 'runs' | 'leases', listener: (c: SummaryChange) => void): Unsubscribe;
  subscribeInbox(listener: (items: readonly InboxItem[]) => void): Unsubscribe;
  subscribeLocks(listener: (buckets: readonly LockBucketState[]) => void): Unsubscribe;
  subscribeConfig(listener: (c: ConfigChange) => void): Unsubscribe;
  onSystem(listener: (e: SystemEvent) => void): Unsubscribe;
}
```

- `RemoteStudioClient` 对同一主题的多个监听者只发一次 `sub`。
- 收到 `resync` 时自动用最后的 `seq` / `offset` 重新订阅，调用方无感知。
- `dispatch` 默认自动生成 `Idempotency-Key`，网络错误时用同一个 key 重试最多 2 次。

---

## 10. server 边界校验

- zod schema 放在 `packages/server/src/schema/`，覆盖所有指令、配置写入和 WS 客户端帧。
- protocol 保持零依赖；每个 schema 配一条编译期断言：`Assert<Equal<z.infer<typeof X>, protocol.X>>`，两边不一致时编译失败。
- 校验失败返回 `400 INVALID_COMMAND_PAYLOAD`，`details` 为 zod 的字段路径和原因。

---

## 11. 验收标准（R1）

- **AC-G1 补发无缝**：订阅时 `from = 当前 lastSeq − 50`，期间持续有新事件写入；客户端收到的 `seq` 连续、无重复、无缺失。
- **AC-G2 慢订阅**：一个订阅积压超过阈值后收到 `resync{ slow }`，同一连接上的其他订阅照常收到事件；重新订阅后状态与 server 一致。
- **AC-G3 幂等**：同一 `Idempotency-Key` 的 `work.create` 连发两次，只创建一个 Work，两次返回相同的 `ack`；换请求体返回 `IDEMPOTENCY_MISMATCH`。
- **AC-G4 过时视图**：gate 被打回并重跑后，带旧 `attempt` 的 `node.approve` 返回 `STALE_VIEW`，状态不变。
- **AC-G5 配置冲突**：手工修改配置文件后，带旧 `If-Match` 的 `PUT` 返回 `CONFIG_CONFLICT`；`config` 主题推送了手工修改。
- **AC-G6 临时凭证**：Agent 用 `NAN_STUDIO_TOKEN` 调 `node.approve` 返回 `FORBIDDEN`；本轮结束后凭证调用任何接口都返回 `UNAUTHENTICATED`。
- **AC-G7 重连**：server 重启后，Web 与 CLI 自动重连并从断点恢复全部订阅；`buildId` 变化时界面收到提示。
- **AC-G8 校验一致**：任一 zod schema 与 protocol 类型不一致时，`tsc -b` 失败。
- **AC-G9 凭证通道绑定**：带着 prod 签发的临时凭证运行 dev 通道的 CLI，请求落在 dev server 上；伪造 `NAN_STUDIO_CRED_CHANNEL=dev` 后连到 prod server，握手时返回 `CHANNEL_MISMATCH`。

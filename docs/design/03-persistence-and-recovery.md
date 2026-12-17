# 03 · 持久化与重启恢复

> 依赖：[01 · 内核分层与事件模型](01-kernel-and-events.md)。本文从 R1 起生效；R0 只使用内存端口。
> 本文定义的所有实现都在 `packages/runtime`，`core` / `engine` 只通过端口感知。

---

## 1. 目标

1. 已广播的事件不会丢；进程崩溃或断电后，数据库不会损坏。
2. 重启后能恢复到崩溃前的权威状态，**不会把「进程已经不在」的执行误认为还在跑**。
3. 历史事件永远可以被读出和回放，不受代码升级影响。
4. 配置留给人去读写，运行态留给机器读写，两者不混在一起。

---

## 2. 存储布局

```text
<home>/                          prod 默认 ~/.ns，dev 默认 ~/.ns-dev，test 必须显式指定（12 §2.2）
├── config/                      人类可读的配置，不做事件溯源（格式与解析见 10）
│   ├── settings.json
│   ├── workspaces.json
│   ├── agents/<id>.md           Markdown + YAML 头，正文即人设
│   ├── flows/<id>.json          R3
│   └── assets/                  R3
└── runtime/                     机器写入的运行态
    ├── studio.db                SQLite（WAL 模式下还有 -wal / -shm 两个文件）
    ├── studio.lock              单写者锁文件（见专题 3）
    ├── logs/<yyyy-mm>/<runId>/<turnId>.jsonl   流式帧（每轮一个文件）
    ├── attachments/<turnId>/<sha8>.<ext>       本轮图片的临时落盘（06 §5.3），随本轮日志清理
    ├── blobs/<sha256 前 2 位>/<sha256>  附件、超大产物，按内容寻址
    ├── backups/studio-<时间戳>.db       迁移前的自动备份
    ├── update.lock              nan update 期间的独占锁（13 §4.3）
    ├── update-check.json        后台版本检查的缓存（13 §6，CLI 写入）
    └── update-result.json       Windows 分离式更新的结果，下次 CLI 显示后删除（13 §5.2）
```

工作区专属配置放在 `<工作区根>/.ns/`（`repo` 模式）或 `config/workspaces/<名称>_<hash8>/`（`external` 模式），由 runtime 的 `resolveWorkspaceConfigDir` 统一解析。若检测到旧版 `.nan-studio/` 目录但无 `.ns/`，会发出中文迁移提示而不静默删除或覆盖数据。

### 2.1 数据分类

| 数据 | 存储位置 | 是否事件溯源 | 说明 |
|---|---|---|---|
| 配置（Agent / Workspace / Flow / 资产 / settings） | `config/` 下的文件 | 否 | 人可以直接手改、纳入版本管理；runtime 监听文件变化并按快照热更新（[10](10-configuration-and-agents.md)） |
| 领域事件 | `events` 表 | 是 | 唯一权威来源 |
| 读模型（列表、筛选、检索） | 投影表 | — | 与事件在**同一事务**内写入，强一致；可以随时重建 |
| 快照 | `snapshots` 表 | — | 纯缓存，删掉不影响正确性 |
| 流式帧 | `logs/*.jsonl` + `turn_log_index` | 否 | 可以丢，有保留期 |
| 轮次完整记录（Transcript） | `blobs/` | 否 | 被 `turn.completed` 引用，永久保留（06 §5.1） |
| 大对象 | `blobs/` | 否 | 由 `FsBlobStore`（实现 01 §8 的 `BlobStore` 端口）按内容寻址存储；事件里只存 `BlobRef { sha256, size, mime }`；被任何事件引用的（含 `turn.started.images`、`run.opened.systemPrompt`）都算可达，GC 只清理无人引用的 |
| 进程登记 | `processes` 表 | 否 | 只用于清理孤儿进程，不属于领域数据 |

### 2.2 配置与回放的关系

Work 启动时，会把用到的定义（Flow 模板、步骤配置、Agent 的配装结果）**冻结写入 `work.created` 事件**（结构与 `configGeneration` 见 [10 §9](10-configuration-and-agents.md)）。之后修改或删除配置文件，都不影响正在运行或历史上的 Work，回放也不依赖当时的配置文件。

---

## 3. SQLite

### 3.1 驱动

- **运行环境基线**：Node ≥ 24.15。从这个版本起，`node:sqlite` 处于 Release Candidate，不需要实验 flag。
- runtime 内部包一层驱动接口，业务代码不直接引用 `node:sqlite`：

```ts
// packages/runtime/src/sqlite/driver.ts
export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  transaction<T>(fn: () => T): T;          // BEGIN IMMEDIATE … COMMIT / ROLLBACK
  close(): void;
}
export interface SqliteStatement {
  run(...params: SqlValue[]): { changes: number; lastInsertRowid: number };
  get<T>(...params: SqlValue[]): T | undefined;
  all<T>(...params: SqlValue[]): T[];
}
export interface SqliteDriver { open(path: string): SqliteDb }
```

- 默认实现 `NodeSqliteDriver`：优先使用 `Database`，不存在时回退到 `DatabaseSync`，以兼容 Node 26.11 的改名。
- 备用实现 `BetterSqliteDriver`：只有在 `node:sqlite` 出问题时才启用。
- 驱动 API 是同步的。我们的写入都很小（毫秒级），直接在主线程执行；如果以后出现瓶颈，再把整个 store 移到 worker 线程，端口接口不变。

### 3.2 连接参数

```sql
PRAGMA journal_mode = WAL;        -- 写不阻塞读
PRAGMA synchronous  = NORMAL;     -- 断电最多丢最后一个事务，不会损坏
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

**单写者**：只有持有 `studio.lock` 的进程（常驻 server，或直连模式下的 CLI）才以写模式打开数据库。

### 3.3 表结构

```sql
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL                       -- 例如 schema_version
);

CREATE TABLE events (
  global_pos  INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_id   TEXT    NOT NULL,
  seq         INTEGER NOT NULL,
  event_id    TEXT    NOT NULL UNIQUE,
  type        TEXT    NOT NULL,
  schema_v    INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL,
  payload     TEXT    NOT NULL,             -- JSON
  UNIQUE (stream_id, seq)
);

CREATE TABLE streams (
  stream_id  TEXT PRIMARY KEY,
  kind       TEXT    NOT NULL,              -- 'work' | 'run' | 'lease' | 'case'
  last_seq   INTEGER NOT NULL,
  terminal   INTEGER NOT NULL DEFAULT 0,    -- 由 Decider 的终态判定决定，启动时据此筛选要加载的聚合
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX streams_live ON streams (kind) WHERE terminal = 0;

CREATE TABLE snapshots (
  stream_id TEXT    NOT NULL,
  seq       INTEGER NOT NULL,
  state_v   INTEGER NOT NULL,               -- 状态结构版本；与当前代码不一致时整体作废
  state     TEXT    NOT NULL,
  PRIMARY KEY (stream_id, seq)
);

CREATE TABLE work_index (                   -- 投影：Work 列表
  work_id          TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  status           TEXT NOT NULL,
  active_node_names TEXT,                   -- JSON 数组
  last_seq         INTEGER NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX work_index_status ON work_index (status, updated_at DESC);

CREATE TABLE turn_logs (
  turn_id     TEXT PRIMARY KEY,
  run_id      TEXT,                         -- 非 agent 执行器为 NULL
  path        TEXT    NOT NULL,             -- 相对 runtime/ 的路径
  frame_count INTEGER NOT NULL,
  byte_size   INTEGER NOT NULL,
  closed_at   INTEGER                       -- NULL 表示还在写
);

CREATE TABLE turn_log_index (               -- 每 256 帧记一个点
  turn_id  TEXT    NOT NULL,
  offset   INTEGER NOT NULL,
  byte_pos INTEGER NOT NULL,
  PRIMARY KEY (turn_id, offset)
);

CREATE TABLE processes (
  turn_id       TEXT PRIMARY KEY,
  run_id        TEXT,
  pid           INTEGER NOT NULL,
  proc_start_at INTEGER NOT NULL,           -- 操作系统报告的进程创建时间，用来防止 pid 被复用后误杀
  command       TEXT    NOT NULL,
  registered_at INTEGER NOT NULL
);
```

### 3.4 写入：`SqliteEventStore.append`（实现 `EventStore` 端口）

```text
transaction(() => {
  1. SELECT last_seq FROM streams WHERE stream_id = ?
     - 流不存在且 expectedSeq = 0 → INSERT streams
     - last_seq ≠ expectedSeq       → 抛出 Conflict
  2. 逐条 INSERT events
  3. UPDATE streams SET last_seq, updated_at, terminal
  4. 对每条事件依次调用已注册的内联投影 projection.apply(tx, envelope)
})
```

任何一步抛错都会整体回滚，engine 收到后向调用方返回 `STORE_UNAVAILABLE`（Conflict 时为 `INTERNAL_ERROR`，因为在单写者模型下出现冲突说明有 bug）。

```ts
// packages/runtime/src/store/projection.ts
export interface InlineProjection {
  readonly name: string;
  readonly version: number;                         // 投影逻辑变化时 +1，启动时会触发重建
  apply(db: SqliteDb, event: AnyEnvelope): void;    // 同步执行，在 append 的事务内
  reset(db: SqliteDb): void;                        // 重建前清空
}
```

**投影重建**：投影的 `version` 和 `meta` 中记录的版本不一致时，启动阶段执行 `reset`，然后按 `global_pos` 顺序重放全部事件。也可以手动执行 `nan admin rebuild-projections`。

### 3.5 读取

| 操作 | SQL 要点 |
|---|---|
| `read(streamId, afterSeq)` | `WHERE stream_id = ? AND seq > ? ORDER BY seq` |
| 加载聚合 | 先取最新且 `state_v` 匹配的快照，再折叠快照之后的事件 |
| 全局增量读取（投影重建、远端 Hub 同步） | `WHERE global_pos > ? ORDER BY global_pos LIMIT ?` |

读取时，每条事件先经过 upcaster 升级到当前的 `schema_v`（见 §8）。

---

## 4. 快照与内存

| 规则 | 值 |
|---|---|
| 写快照的时机 | 每 200 个事件写一次；进入终态时写一次 |
| 快照写入方式 | 在 append 事务**提交之后**异步写入；写失败只记一条诊断日志 |
| 常驻内存 | 所有未到终态的聚合 |
| 释放 | 终态聚合空闲 10 分钟后从内存移除，下次访问时再加载 |

Work 和 Run 的事件量都很小，快照主要是为长线 Case 和以后的大型蓝图 Work 准备的。

---

## 5. 流式日志（`JsonlStreamStore`，实现 `StreamStore` 端口）

**文件格式**：每行一帧，字段名用短名以减小体积。

```json
{"o":1024,"t":1797300001200,"k":"text","d":"正在生成变更..."}
```

| 规则 | 说明 |
|---|---|
| 写入 | engine 每 16–50ms 合并一批，交给 `StreamStore.append`；runtime 追加写文件，不逐批 fsync |
| 索引 | 每写满 256 帧，往 `turn_log_index` 记一行 `(offset, byte_pos)` |
| `read(turnId, fromOffset)` | 找到不超过 `fromOffset` 的最近索引点，seek 到对应位置后顺序扫描 |
| 关闭 | **每轮结束时** flush 并 fsync，写入 `turn_logs.closed_at`，生成 `LogRef`。Run 可以长期不关闭，所以不以 Run 为单位 |
| 崩溃 | 最多丢最后几十毫秒的帧；重启时以文件实际行数修正 `frame_count` |
| 保留 | 已结束轮次的日志默认保留 90 天（可配置），超过 7 天的压缩为 `.jsonl.gz` |

```ts
// packages/protocol/src/kernel/stream.ts
export interface LogRef {
  readonly turnId: TurnId;
  readonly runId: RunId | null;
  readonly frameCount: number;
  readonly byteSize: number;
}
```

---

## 6. 重启恢复

### 6.1 启动顺序

```text
1. 获取 studio.lock（失败说明已有实例在跑 → 按专题 3 的规则附着或退出）
2. 打开数据库 → 检查 schema 版本 → 如需迁移：先 VACUUM INTO 备份，再执行迁移
3. 检查投影版本 → 如需重建则重建
4. 载入配置快照（[10 §5](10-configuration-and-agents.md)），坏项标为不可用，不让任何一个配置文件阻止启动
5. 清理孤儿进程（§6.4）
6. 修正未关闭的流式日志（§5）
7. 加载所有 terminal = 0 的聚合（快照 + 折叠）
8. 向每个聚合的邮箱投递 Signal { type: 'host.recovered' }，走正常的 decide 流程
9. 对每个聚合执行 rehydrate(state)，把返回的 Effect 交给 engine 执行
10. 开放客户端连接
```

第 10 步放在最后，保证客户端连进来时看到的已经是恢复处理之后的状态。

### 6.2 `host.recovered`：需要改变状态的恢复

聚合自己决定重启后状态要怎么变。Work 的规则如下：

| 节点状态 | 处理 |
|---|---|
| `running` 的 task | 逐个按该节点的 `onInterrupt` 策略处理，见 §6.3（并行时可能有多个） |
| 其他状态 | 不需要处理 |

### 6.3 中断策略 `onInterrupt`

task 节点有一个字段（R1 起生效）：

```ts
export interface FlowNode {   // task 节点；完整定义见 05 §2
  // ...
  readonly onInterrupt?: 'fail' | 'resume' | 'rerun';   // 默认 'fail'
}
```

| 策略 | 产生的事件 | Effect | 适用场景 |
|---|---|---|---|
| `fail`（默认） | `node.failed{ error: NODE_INTERRUPTED }` | 无 | 绝大多数场景；由人判断是否重试 |
| `rerun` | `node.started{ attempt+1, cause: 'recovered' }` | `run_node` | 幂等节点（只读分析、生成报告） |
| `resume` | `node.resumed{ nodeId, turnId, runId }`（turnId 不变） | `resume_run` | 支持续跑的引擎（外部 CLI 的 `--resume`、原生 Loop） |

`resume` 的兜底：Work 不知道底层引擎有什么能力。Run 聚合处理 `resume_run` 时，如果引擎不支持续跑，或者没有绑定会话，就回送 Signal `outcome: failed{ NODE_INTERRUPTED }`。效果等同于 `fail`，不需要在 Work 的 core 里判断引擎能力。

Run 聚合自己的 `host.recovered` 只把进行中的轮次标为 `interrupted`，不判失败，由 Work 的 `onInterrupt` 决定后续。engine 必须先把 `host.recovered` 投进所有邮箱再开始处理，保证 `resume_run` 排在 Run 的恢复处理之后。详见 [06 §8](06-agent-run-and-engines.md)。

以上内容已纳入 [05 · 统一执行模型](05-execution-model.md)：`StartCause` 中的 `'recovered'`、事件 `node.resumed`、Effect `resume_run`、错误码 `NODE_INTERRUPTED`。

### 6.4 孤儿进程

- runtime 拉起外部进程时，往 `processes` 表登记 `(turnId, runId, pid, proc_start_at, command)`；进程退出时删除这条记录。
- 启动时逐条检查：pid 还存在，且操作系统报告的创建时间与 `proc_start_at` 一致，就杀掉整个进程树（Windows 用 `taskkill /T /F`，POSIX 杀进程组）；然后删除记录。
- 创建时间对不上，说明 pid 已被复用，**只删记录，不杀进程**。
- 进程树的查询和清理由 `sys-ops` 的 `proc.*` 提供。

### 6.5 `rehydrate`：需要重新挂上的副作用

有些副作用需要一直存活，但状态本身不会因为重启而变化，例如 Case 的定时唤醒、等待中的条件检查。这类副作用没有新事件可以触发 `react`，所以由 `rehydrate(state)` 在加载后重新产出：

```ts
// Case 的示例（R5）
rehydrate(state) {
  return state.waits
    .filter(w => w.status === 'armed')
    .map(w => ({ kind: 'schedule_wake', atMs: w.dueAtMs, signal: { type: 'wake.fired', waitId: w.id } }));
}
```

如果定时器在宕机期间已经过期，`Timer` 端口会立即触发；Case 的 `decide` 根据 `dueAtMs < nowMs` 在 Timeline 上标注为「迟到唤醒」。

Work 不需要实现 `rehydrate`。

### 6.6 落盘与执行之间的窗口

| 崩溃发生的时间点 | 重启后的表现 | 由谁兜底 |
|---|---|---|
| append 之前 | 事件不存在，客户端收到的是错误或超时 | 客户端重试 |
| append 之后、Effect 执行之前 | 步骤显示 `running`，但没有进程 | §6.2 / §6.3 |
| 执行器运行中 | 同上，另外可能留下孤儿进程 | §6.4 加 §6.3 |
| 执行器已返回、Signal 落盘之前 | 同上（结果丢失） | §6.3；`resume` 能从外部会话找回结果 |

---

## 7. 运行期写入的一致性

| 场景 | 做法 |
|---|---|
| 事件 + 投影 | 同一个事务 |
| 事件 + 流式日志 | 不保证原子性：先写日志，本轮结束、日志 fsync 且 transcript blob 写好之后，才 append 带 `LogRef` / `transcriptRef` 的完成事件，保证事件引用到的内容一定存在 |
| 事件 + blob | 先写 blob（按内容寻址，天然幂等），再 append 引用它的事件；没有被引用的 blob 由定期 GC 清理 |
| 事件 + 外部副作用（文件修改、Git 操作） | 不追求原子性；由各模块的幂等设计和人工确认兜底（workspace 专题定义） |

---

## 8. 版本演进

### 8.1 事件

- **事件一旦写入就永不修改**，也不做批量迁移。
- 每种事件类型都带 `schema_v`。载荷结构变化时 `schema_v + 1`，同时在 protocol 中注册 upcaster：

```ts
// packages/protocol/src/kernel/upcast.ts
export interface Upcaster {
  readonly type: string;
  readonly fromV: number;                    // 把 fromV 升级到 fromV + 1
  up(payload: unknown): unknown;
}
// 读取时：从事件的 schema_v 开始，依次应用 upcaster，直到当前版本
```

- 每个 upcaster 都要有一个测试：用旧版本的样例载荷，断言升级结果。

### 8.2 状态与快照

状态结构变化时 `state_v + 1`。旧快照在读取时被忽略（并异步删除），从事件重新折叠。

### 8.3 数据库结构

- 迁移脚本放在 `packages/runtime/src/store/migrations/NNNN_<名称>.sql`，只能新增，不能修改。
- 启动时比较 `meta.schema_version`：需要迁移时，先 `VACUUM INTO 'backups/studio-<时间戳>.db'`，再在一个事务里依次执行脚本。
- 代码版本低于数据库版本（降级运行）时拒绝启动，并提示从备份恢复。

### 8.4 备份与导出

| 命令 | 实现 |
|---|---|
| `nan admin backup [path]` | `VACUUM INTO`，可以在线执行 |
| `nan admin export <workId>` | 导出该 Work 的全部事件、相关 Run 的事件、日志文件和 blob，打包成单个归档文件 |

---

## 9. 与其他专题的接口

| 专题 | 依赖本文的内容 |
|---|---|
| 专题 3（server / CLI 生命周期） | `studio.lock` 的获取与附着规则、启动顺序第 1 步和第 10 步 |
| `agent-run`（[06](06-agent-run-and-engines.md)） | `processes` 登记、按轮的 `LogRef`、transcript blob、`resume_run` 的实现、Run 的 `host.recovered` |
| `workspace`（[07](07-workspace-and-isolation.md)） | Lease 事件持久化；重启时 Lease 以 `rehydrate` 占回槽位（`reclaim`），中间态由 `host.recovered` 调 sys-ops 核对磁盘后修正；Work 清空已持有的锁并为排队节点重新申请（07 §9） |
| 远端联邦 | **已纳入 R5（[22](22-hub-federation-and-remote-workspace.md)）**。Hub 按 `global_pos` 增量拉 A2 摘要白名单；每机独立 DB、不跨机复制；默认单机不启用 |

---

## 10. 验收标准（R1，持久化部分）

- **AC-P1 原子写入**：在 append 事务中途注入异常后，`events`、`streams`、投影表都没有部分写入；engine 返回 `STORE_UNAVAILABLE`，并且没有广播。
- **AC-P2 恢复一致**：随机执行一串指令，在任意位置杀掉进程，重启后每个聚合的状态都等于「重启前已落盘的事件折叠结果」，再叠加 `host.recovered` 的处理结果。
- **AC-P3 中断处理**：一个 `running` 的步骤在重启后，按 `fail` / `rerun` / `resume` 策略分别产生 §6.3 规定的事件；`resume` 遇到不支持续跑的执行器时，最终结果为 `NODE_INTERRUPTED`。
- **AC-P4 孤儿清理**：登记过的子进程在 server 被强杀后，下次启动时会被清理掉；pid 与创建时间不匹配的记录只删除记录、不杀进程。
- **AC-P5 快照无关性**：删除全部快照后重启，所有聚合的状态与删除前深等价。
- **AC-P6 升级读取**：用 `schema_v = 1` 的样例事件库启动当前版本，全部事件都能读出、回放，并通过 upcaster 测试。
- **AC-P7 投影重建**：执行 `rebuild-projections` 后，`work_index` 与重建前逐行一致。
- **AC-P8 流式补发**：一轮写入 10,000 帧后，`subscribeStream({ fromOffset: 9000 })` 恰好补发 `offset > 9000` 的那些帧；读取时只需要从最近的索引点开始扫描。
- **AC-P9 迁移安全**：执行迁移前一定会生成备份文件；迁移脚本出错时数据库保持在迁移前的版本。

# 06 · AgentRun 与执行引擎

> 依赖：[01](01-kernel-and-events.md)、[03](03-persistence-and-recovery.md)、[05](05-execution-model.md)。
> 范围：所有 AI 执行的统一承载（AgentRun 聚合）、会话续接、事件与流式通道的分工、EngineDriver 契约、权限、外部 CLI 适配层。
> 落地：R1 交付外部 CLI（agy / cursor / codebuddy / codex）与 `read_only` / `auto` 两档权限；R3 交付原生 Loop、`ask` 权限、单拉对话。

---

## 1. 来自 nan-dsh-plugin 的已验证事实

参考：`D:\nan-dsh-plugin\src\host\runtime\{cli-engines,stream-parser,process-watchdog,run-manager}.ts`、`src/host/work/step-executor.ts`。

| 事实 | 对设计的影响 |
|---|---|
| 4 家外部 CLI（agy / cursor / codebuddy / codex）由 `UnifiedStreamParser` 统一成 thinking / text / tool 三类片段，tool 再分为 look / edit / shell / todo / other；非 JSON 行退化为纯文本 | 四家移植成本相近，R1 一起接（D3 修订） |
| 外部 CLI 在无界面模式下只有两档权限：全自动、只读。**不能逐个工具询问** | `ask` 只由原生 Loop 提供；外部 CLI 不做假开关（§6） |
| 续跑：从输出流中解析 sessionId，下次 `--resume <id>`（codex 为 `exec resume <id>`） | 能力声明里有 `resume` |
| 跨步骤续接只在「引擎相同且工作目录相同」时成立，否则新开 | 直接沿用为退回规则（§3.3） |
| 看门狗：空闲超时默认 1800 秒，有输出就重新计时；总时长可选；空闲超时报错带上当前阻塞的工具 | 沿用（§7.4） |
| 中止：Windows `taskkill /t /f`；POSIX 只杀父进程，子进程残留 | POSIX 改为新进程组启动、按组杀（§7.3） |
| Windows 启动解析繁琐（`.cmd` 拆真实 exe、cursor 找最新版本目录、codebuddy/codex 用 node 跑入口文件） | 原样移植（§7.2） |
| 提示词多数走 stdin；agy ≤ 6000 字符用 `-p=`，更长用 NDJSON 从 stdin 传 | 原样移植 |
| 环境变量 `AGY_CLI_DISABLE_AUTO_UPDATE`、CodeBuddy 开关、`NO_COLOR` | 原样移植 |

---

## 2. AgentRun 聚合

### 2.1 定位

```text
Work（task 节点启动）──Effect request_turn──→ run:<id> 邮箱 ──Effect drive_turn──→ EngineDriver
        ↑                                         │
        └──── Signal node.outcome_reported ────────┘   本轮结束时回送（turnId + 实际 runId）
```

- **Run = 一段会话**，结构为 `Run → Turn[] → Part[]`。单拉对话（R3）就是 `origin.kind = 'chat'` 的 Run 上多轮；**执行底座与 Work 同构**（可挂 Lease/锁/Diff），只是没有助理与多节点编排，见 [18](18-agent-center-and-chat.md)。
- **task 节点每执行一次 = 一轮 Turn**：要么新开一个 Run，要么在已有 Run 上追加一轮（§3）。
- **`turnId`**：Work 路径由 **Work** 分配；单拉 `run.send` 由 **Run** 在接受 Command 时分配。均为执行唯一标识，过期结果按 `turnId` 判断。`runId` 是会话 id；Work 场景下实际承载的 Run 可能因退回而不同，实际值随结果 Signal 带回。
- 跨聚合协作完全遵守 01 §5：Effect 发出、Signal 回流，不直接调用。
- 非 agent 执行器（`simulated`、`sys_op`）也分配 `turnId`，作为本次执行的标识和流式帧的寻址键，只是没有 Run。

### 2.2 状态

```ts
// packages/protocol/src/run/state.ts
export interface RunState {
  readonly id: RunId;
  readonly origin: RunOrigin;                     // 谁开的这个 Run
  readonly config: RunConfig;                     // run.opened 时冻结
  readonly sessionId: string | null;              // 外部会话 id；原生 Loop 为自身会话 id
  readonly status: 'idle' | 'running' | 'awaiting_permission' | 'closed';
  readonly turns: readonly TurnRecord[];
  readonly activeTurnId: TurnId | null;           // 同一时间最多一轮
  readonly redirects: Readonly<Record<TurnId, RunId>>;   // 本 Run 拒接、转给新 Run 的轮次
  readonly pendingPermission: PermissionRequest | null;  // R3
  readonly lastSeq: number;
}

export type RunOrigin =
  | { readonly kind: 'work'; readonly workId: WorkId; readonly nodeId: NodeId }
  | { readonly kind: 'lease'; readonly leaseId: LeaseId }  // 合回冲突的 AI 解决，见 07 §7.3
  | { readonly kind: 'chat'; readonly agentId: AgentId };   // R3

export interface RunConfig {
  readonly engine: EngineId;
  readonly cwd: string;
  readonly capabilities: EngineCapabilities;      // 开 Run 时探测结果的快照
  readonly systemPrompt?: BlobRef;                // 冻结的系统提示（人设）
}

export interface TurnRecord {
  readonly turnId: TurnId;
  readonly index: number;                         // 本 Run 内从 1 开始
  readonly origin: TurnOrigin;                    // { work, nodeId, attempt } | { chat }
  readonly status: 'running' | 'completed' | 'failed' | 'aborted' | 'interrupted';
  readonly session: 'new' | 'resumed';            // 本轮是否接续了外部会话
  readonly model: string;
  readonly permission: ResolvedPermission;
  readonly inputRef: BlobRef;                     // 本轮实际发送的完整输入
  readonly startedAtMs: number;
  readonly endedAtMs?: number;
  readonly summary?: string;
  readonly usage?: TokenUsage;
  readonly logRef?: LogRef;
  readonly transcriptRef?: BlobRef;
  readonly error?: StudioError;
}
```

- **模型、权限、超时是按轮的**：外部 CLI 每轮都是一次新的进程调用，可以带不同参数。三者的取值链是节点覆写 > Agent 文件 > `settings` 默认值（[10 §7、§8](10-configuration-and-agents.md)）；事件里的 `model` 一律是解析后的具体模型 id，不再保留假名。
- **工作目录**：task 轮次的 `cwd` 取自 Work 对该节点工作区的绑定（主目录或租约的 `effectiveCwd`，见 07 §4.2）。
- **引擎、工作目录、系统提示是按 Run 冻结的**：它们决定了会话能否续接。
- 终态只有 `closed`。`interrupted` 是轮次状态，不是 Run 状态；Run 在中断后回到 `idle`，会话仍可续接。

### 2.3 生命周期

| 时机 | 行为 |
|---|---|
| 创建 | 由第一轮请求创建：`turn.requested` 携带 `open: RunConfig`，投递到一个尚不存在的 `run:<id>` 流，`decide` 产生 `run.opened` + `turn.started`，原子落盘 |
| 关闭 | 来源 Work 进入终态时，Work 的 `react` 对历史中出现过的每个 runId 产生 `close_run`；单拉对话由用户关闭。关闭后的 Run 拒绝新轮次（新请求会被退回，见 §3.3） |
| 内存 | 未关闭的 Run 常驻内存（03 §4）；状态很小，数量不构成问题 |

---

## 3. 会话续接

### 3.1 task 节点配置

```ts
// 05 §2 FlowNode 的 task 字段新增
readonly session?: {
  readonly firstRun?: 'new' | { readonly continueFrom: NodeId };   // 默认 'new'
  readonly onRestart?: 'continue' | 'new';                         // 默认 'continue'
};
```

- `firstRun`：节点**首次**执行（`cause = 'initial'`）时用哪个会话。`continueFrom` 必须指向支配本节点的前序 task。
- `onRestart`：节点**再次**执行时（`cause` 为 `retry` / `reject` / `loop` / `rerun` / `recovered`），默认在本节点上一次的 Run 上追加一轮。
- 打回到 T 时，被连带重置的下游节点再次启动（`cause = 'rerun'`），同样按 `onRestart` 处理：默认续接自己的旧会话。

### 3.2 目标会话的解析（core 纯函数）

Work 在 `node.started` 时确定目标，写进事件：

```text
cause = initial:
  firstRun = 'new'                → 新 runId
  firstRun = { continueFrom: X }  → X 最近一次有效完成记录的 runId；没有 → 新 runId，reason = 'no_prior_run'
cause ≠ initial:
  onRestart = 'new'               → 新 runId
  onRestart = 'continue'          → 本节点最近一次 attempt 的实际 runId；没有 → 按 firstRun 规则解析
```

`node.started{ nodeId, turnId, runId, session: { mode: 'new' | 'continue', reason? }, attempt, cause }`。

### 3.3 退回新开（Run 侧判定）

Work 不知道引擎能力和工作目录，所以续接请求先投递到目标 Run，由 Run 的 `decide` 判断能否接住：

| 退回原因 `reason` | 条件 |
|---|---|
| `engine_no_resume` | `config.capabilities.resume = false` |
| `engine_mismatch` | 本轮 Agent 的引擎与 `config.engine` 不同（常见于 `continueFrom` 指向另一个 Agent 的节点） |
| `cwd_changed` | 本轮工作目录与 `config.cwd` 不同（例如换了 Worktree） |
| `no_session` | `sessionId` 为空（上一轮在绑定会话前就失败了） |
| `run_busy` | `activeTurnId` 不为空（编译期已禁止，这里是兜底） |
| `run_closed` | Run 已关闭 |

接不住时，目标 Run 产生 `turn.redirected{ turnId, reason, toRunId }`（`toRunId` 由 `ctx.newId` 分配），并在 `redirects` 中记下；`react` 把请求连同 `open` 配置转投给新 Run。之后发给原 Run 的 `abort_turn` / `resume_run`，按 `redirects` 继续转发。Work 始终只需要知道自己的目标 runId。

`continueFrom` 指向另一个 Agent 的节点、但引擎和目录都相同时，可以续接：本轮 Agent 的系统提示按 `fold_into_prompt` 折进本轮输入。

### 3.4 并发约束

**一个 Run 同一时间只能有一轮在跑。** 编译器检查：可能并发执行的两个 task（位于同一个 fork 的不同分支）不能解析到同一个会话，也就是不能 `continueFrom` 同一个节点，也不能一个 `continueFrom` 另一个所在分支上的节点。违反时报 `SESSION_CONCURRENT_CONTINUE`。

---

## 4. 事件、信号与 Effect

### 4.1 两条通道的分工

| 内容 | 通道 |
|---|---|
| Run 开启（冻结配置）、会话绑定、轮次的开始 / 完成 / 失败 / 中止 / 中断 / 续跑 / 退回、权限请求与裁决、Run 关闭 | **领域事件** `run:<id>`，持久化 |
| 吐字、思考、工具调用过程（开始 / 输出 / 结束）、stderr | **流式帧**，按 `turnId + offset` 寻址，`kind` 为 `text` / `reasoning` / `tool` / `log` |
| 本轮完整记录（结构化 Parts） | 本轮结束时存为一个 blob；`turn.completed` 只带 `transcriptRef`、摘要和用量 |

工具调用不进事件：一轮可能有几百次，且不影响状态。实时显示读流式帧，历史回看读完整记录。

### 4.2 事件

| 事件 | 载荷要点 |
|---|---|
| `run.opened` | `origin, config` |
| `run.session_bound` | `turnId, sessionId`（首次拿到，或引擎换发了新 id） |
| `turn.started` | `turnId, index, origin, session: 'new' \| 'resumed', model, permission, inputRef, images?`（`images` 为 `Attachment[]`，§5.3） |
| `turn.redirected` | `turnId, reason, toRunId` |
| `turn.completed` | `turnId, summary, usage?, logRef, transcriptRef` |
| `turn.failed` | `turnId, error, logRef?, transcriptRef?` |
| `turn.aborted` | `turnId, reason` |
| `turn.interrupted` | `turnId`（重启恢复，§8） |
| `turn.resumed` | `turnId` |
| `permission.requested` | `turnId, requestId, tool, category, summary`（R3） |
| `permission.decided` | `requestId, decision: 'allow' \| 'deny', remember?: 'turn' \| 'run', by`（R3） |
| `run.closed` | `reason` |

### 4.3 输入

| 类型 | 输入 | 说明 |
|---|---|---|
| Signal | `turn.requested{ turnId, origin, open?, agent, input: RunNodeInput }` | 来自 Work 的 `request_turn`；带 `open` 时用于创建 Run |
| Signal | `session.observed{ turnId, sessionId }` | driver 在流中解析到会话 id |
| Signal | `turn.outcome{ turnId, outcome: TurnOutcome }` | driver 返回 |
| Signal | `turn.abort{ turnId, reason }` / `turn.resume{ turnId }` | 来自 Work 的 `abort_turn` / `resume_run` |
| Signal | `permission.asked{ turnId, request }` | 原生 Loop 的 `hooks.requestPermission`（R3） |
| Signal | `host.recovered` / `run.close` | 恢复、来源 Work 终态 |
| Command | `run.send{ runId, text, images? }` / `run.abort` / `run.close` / `run.handoff{ runId, note? }` / `permission.decide{ runId, requestId, decision, remember? }` | R3 开放；`handoff` 见 18 §6 |

**命令预处理**（01 §6.1 第 0 步）：`turn.requested` 进入 `decide` 之前，engine 通过 `PromptAssembler` 端口（01 §8）把 `RunNodeInput` 组装成本轮完整输入（§9），经 `BlobStore` 存为 blob，得到 `inputRef`。所以「这一轮到底发了什么」是可以审计的。

### 4.4 Effect

| Effect | 产生时机 | 执行者 |
|---|---|---|
| `drive_turn{ runId, turnId, request: TurnRequest }` | `turn.started` / `turn.resumed` | engine 先调 `TurnCredentialIssuer.issue` 注入 `request.injectedEnv`，再调 `EngineRegistry.get(engine).runTurn`，并在 `finally` 中强制 `revoke(turnId)`（09 §8.1） |
| `abort_drive{ turnId }` | `turn.abort` 被接受 | engine 触发对应的 `AbortController` |
| `forward_turn{ toRunId, signal }` | `turn.redirected`，以及对已退回轮次的 abort / resume | engine 投递到目标邮箱 |
| `report_outcome{ origin, turnId, runId, outcome }` | `turn.completed` / `turn.failed` / `turn.aborted` / `turn.redirected` 后新 Run 的终态 | engine 投递 Signal `node.outcome_reported` 到 `work:<id>` |
| `permission_reply{ turnId, requestId, decision }` | `permission.decided` | engine 兑现 driver 挂起的 Promise（R3） |

### 4.5 与 Work 的对接（对 05 的修订）

| 方向 | 内容 |
|---|---|
| Work → Run | `request_turn{ workId, nodeId, turnId, attempt, target: { runId, mode: 'new' \| 'continue' }, open?, agent, input }`，仅 `executor.kind = 'agent'` 时产生；其他执行器仍用 `run_node` 交给 `NodeRunner` |
| Run → Work | Signal `node.outcome_reported{ nodeId, turnId, runId, outcome }`；`turnId` 与节点当前值不一致时 `ok([])` |
| 中止 | `abort_turn{ turnId, runId \| null, reason }`；`runId` 为空表示非 agent 执行器 |
| 续跑 | `resume_run{ workId, nodeId, runId, turnId }` |

---

## 5. EngineDriver 契约（engine 定义，runtime 实现）

```ts
// packages/engine/src/ports/engine.ts
export type EngineId = 'agy' | 'cursor' | 'codebuddy' | 'codex' | 'native';

export interface EngineRegistry {
  get(id: EngineId): EngineDriver | undefined;
  list(): readonly EngineId[];
}

export interface EngineDriver {
  readonly id: EngineId;
  probe(): Promise<EngineStatus>;                 // 可用性、版本、模型列表、能力；外部 CLI 缓存 10 分钟
  runTurn(req: TurnRequest, signal: AbortSignal, sink: StreamSink, hooks: TurnHooks): Promise<TurnOutcome>;
}

export interface EngineStatus {
  readonly available: boolean;
  readonly version?: string;
  readonly models: readonly string[];
  readonly capabilities: EngineCapabilities;
  readonly error?: EngineError;                   // 不可用时的原因，例如 ENGINE_NOT_FOUND
}

export interface EngineCapabilities {
  readonly resume: boolean;
  readonly permissionModes: readonly PermissionMode[];   // 外部 CLI 只有 read_only / auto
  readonly toolFilter: 'fine' | 'coarse' | 'none';       // 能否按工具开关
  readonly systemPrompt: 'native' | 'fold_into_prompt';  // 外部 CLI 没有独立的系统提示参数
  readonly images: ImageSupport;                         // 图片输入的三种落地方式（§5.3）
  readonly mcp: 'native' | 'via_assets_sync';
}

/** native：引擎有独立图片入参；via_file：写到工作区让 Agent 自己读；none：不支持 */
export type ImageSupport = 'native' | 'via_file' | 'none';

export interface TurnRequest {
  readonly runId: RunId;
  readonly turnId: TurnId;
  readonly cwd: string;
  readonly model: string;
  readonly input: string;                         // 已按 systemPrompt 能力折叠好的完整输入
  readonly systemPrompt?: string;                 // 仅 systemPrompt = 'native' 时使用
  readonly images?: readonly Attachment[];         // 附件；BlobRef 的内容由 driver 落成文件后使用（§5.3）
  readonly session: { readonly mode: 'new' } | { readonly mode: 'resume'; readonly sessionId: string };
  readonly permission: ResolvedPermission;
  readonly timeouts: { readonly idleMs: number; readonly hardMs: number | null };
  readonly injectedEnv?: Readonly<Record<string, string>>;  // 由 engine 经 TurnCredentialIssuer 签发注入（09 §8.1）
}

export interface TurnHooks {
  onSession(sessionId: string): void;             // → Signal session.observed
  requestPermission?(req: PermissionRequest): Promise<PermissionDecision>;   // 只有原生 Loop 调用
}

export type TurnOutcome =
  | { readonly kind: 'completed'; readonly finalText: string; readonly sessionId?: string;
      readonly usage?: TokenUsage; readonly transcript: Transcript }
  | { readonly kind: 'failed'; readonly error: EngineError; readonly transcript?: Transcript }
  | { readonly kind: 'aborted' };
```

- driver 只返回数据，**不碰事件与 blob**。engine 负责通过 `BlobStore` 把 transcript 写成 blob、调用 `StreamStore.close` 关闭本轮日志拿到 `LogRef`，然后才把 `turn.outcome` 投回 Run（满足 03 §7 的先日志、后事件的顺序）。
- `summary` 取 `finalText` 的前 2000 字符；全文在 transcript 中，`nodes.<id>.text` 由 runtime 从 transcript 展开。
- driver 抛异常时，engine 转成 `failed{ RUNNER_CRASHED }`（01 §6.3）。

### 5.1 完整记录（Transcript）

```ts
export interface Transcript {
  readonly turnId: TurnId;
  readonly parts: readonly Part[];
}

export type Part =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reasoning'; readonly text: string }
  | { readonly kind: 'tool'; readonly id: string; readonly name: string; readonly category: ToolCategory;
      readonly input?: JsonValue; readonly output?: string; readonly status: 'ok' | 'error' | 'unknown' }
  | { readonly kind: 'log'; readonly stream: 'stderr'; readonly text: string };

export type ToolCategory = 'look' | 'edit' | 'shell' | 'todo' | 'other';
```

流式帧的 `tool` 类型，`data` 是 JSON 字符串：`{ phase: 'start' | 'output' | 'end', id, name, category, ... }`。

**保留期**：流式日志按 03 §5 过期删除；transcript 被事件引用，永久保留。历史回看不依赖流式日志。

### 5.2 错误码

| 错误码 | 含义 | `details` |
|---|---|---|
| `ENGINE_NOT_FOUND` | 找不到可执行文件或入口 | 尝试过的路径 |
| `ENGINE_SPAWN_FAILED` | 进程启动失败 | 系统错误 |
| `ENGINE_IDLE_TIMEOUT` | 空闲超时 | `idleMs`、当前阻塞的工具名及其已运行时长 |
| `ENGINE_HARD_TIMEOUT` | 总时长超时 | `hardMs` |
| `ENGINE_EXIT_NONZERO` | 退出码非 0 | 退出码、stderr 末尾 4 KB |
| `IMAGES_UNSUPPORTED` | 本轮带了附件，但引擎的 `images = 'none'` | 引擎 id、附件数量 |
| `IMAGE_TOO_LARGE` / `TOO_MANY_IMAGES` / `IMAGE_TYPE_UNSUPPORTED` / `BLOB_NOT_FOUND` | 附件校验（§5.3） | 具体文件与限制 |
| `RUN_BUSY` / `RUN_CLOSED` | 单拉对话的命令被拒（R3） | — |

### 5.3 图片输入（R1）

图片从 `work.create` 的 `input.attachments` 进来（[11 §6](11-cli-surface.md)），经 `ResolvedInput.kind = 'blob'`（05 §10）解析为本轮的 `TurnRequest.images`。按引擎能力分三路：

| `images` | driver 行为 |
|---|---|
| `native` | 把每个 blob 落成 `runtime/attachments/<turnId>/<sha8>.<ext>`，路径填进本家 CLI 的图片参数 |
| `via_file` | 落成同样的文件，并**放在本轮工作目录下** `.ns/attachments/<turnId>/`，同时在输入末尾追加一段「参考图片位于这些路径」；Agent 用文件工具读取 |
| `none` | 不落文件，返回 `IMAGES_UNSUPPORTED` |

- 落盘的文件是本轮的临时产物，随本轮日志一起按 03 §5 的保留期清理；`blob` 本身由 `turn.started` 引用，永久保留。
- `via_file` 需要工作目录可写：`read_only` 权限下 Agent 读得到、写不了，正好；工作区不可写时直接判 `IMAGES_UNSUPPORTED`，不静默降级成「只有文字」。
- 限制：单张 ≤ 20 MB、单轮 ≤ 8 张、合计 ≤ 64 MB；mime 只收 `image/png`、`image/jpeg`、`image/webp`、`image/gif`。超限报错，不截断、不丢弃。
- 审计：`turn.started` 带上 `images`（`Attachment[]`），`inputRef` 仍只存文本。

---

## 6. 权限

### 6.1 策略

```ts
export type PermissionMode = 'read_only' | 'auto' | 'ask';

export interface PermissionPolicy {
  readonly mode: PermissionMode;
  readonly rules?: readonly PermissionRule[];
}

export interface PermissionRule {
  readonly match: { readonly category?: ToolCategory; readonly tool?: string };
  readonly action: 'allow' | 'deny' | 'ask';
}
```

### 6.2 按引擎真实能力生效

**不做假开关**：配置了引擎做不到的权限，直接报错，不静默降级。

| 检查点 | 时机 | 错误 |
|---|---|---|
| Agent 配置加载 | runtime 读取 `config/agents/` 时（[10 §5](10-configuration-and-agents.md)） | 配置诊断 `PERMISSION_UNSUPPORTED`，Agent 标为不可用 |
| 编译 | `compile` 通过 `CompileEnv` 拿到 Agent 的引擎能力 | `PERMISSION_UNSUPPORTED` |

规则：`mode` 必须在 `capabilities.permissionModes` 中；`rules` 中出现 `ask` 时同样要求支持 `ask`；`toolFilter = 'none'` 时不允许任何 `rules`；`coarse` 只允许引擎能映射的那部分（见 §7.2 的引擎表）。

### 6.3 `ask` 的流程（R3，原生 Loop）

```text
driver 调 hooks.requestPermission ──→ Signal permission.asked ──→ Run: permission.requested，status = awaiting_permission
用户在收件箱裁决 ──→ Command permission.decide ──→ Run: permission.decided ──→ Effect permission_reply ──→ driver 继续
```

- 等待期间看门狗的空闲计时暂停。
- 等待期间重启：本轮按 §8 标为 `interrupted`，挂起的请求作废。

### 6.4 待处理收件箱

- Run 等权限时，Work 节点仍是 `running`，Work 状态不变，两个聚合保持独立。
- 读模型 `inbox` 投影合并两类事项：gate 等拍板（来自 `work:*`）、Run 等权限（来自 `run:*`）。Web 和 CLI 都从这里取。
- 客户端接口新增 `subscribeInbox(listener)`：先推全量，再推变化。R1 只有 gate 一类事项，结构从 R1 起就是完整的。

---

## 7. 外部 CLI 适配层（R1）

### 7.1 目录

```text
packages/runtime/src/engines/
├── registry.ts                    EngineRegistry 实现
├── external/
│   ├── common/
│   │   ├── driver.ts              ExternalCliDriver：把适配器、看门狗、进程管理、解析器组装成 EngineDriver
│   │   ├── launch.ts              Windows 启动解析的公共工具
│   │   ├── spawn.ts               进程组启动、进程树中止、processes 表登记
│   │   ├── watchdog.ts            空闲 / 总时长
│   │   ├── stream-parser.ts       UnifiedStreamParser 移植版：输出流式帧，结束时产出 Transcript
│   │   └── probe-cache.ts         10 分钟缓存
│   ├── agy.ts
│   ├── cursor.ts
│   ├── codebuddy.ts
│   └── codex.ts
└── native/                        R3
```

```ts
export interface ExternalCliAdapter {
  readonly id: Exclude<EngineId, 'native'>;
  readonly capabilities: EngineCapabilities;
  resolveLaunch(): Promise<Result<LaunchSpec, EngineError>>;        // 对应插件的 resolveCliLaunch
  buildInvocation(req: TurnRequest): Invocation;                    // 对应插件的 buildExternalCliArgs
  readonly dialect: StreamDialect;                                  // 本家 NDJSON 到统一片段的映射
  probe(launch: LaunchSpec): Promise<EngineStatus>;
}

export interface LaunchSpec { readonly command: string; readonly prefixArgs: readonly string[] }
export interface Invocation {
  readonly args: readonly string[];
  readonly stdin: string | null;
  readonly env: Readonly<Record<string, string>>;
}
```

### 7.2 各引擎

| | agy | cursor | codebuddy | codex |
|---|---|---|---|---|
| 启动解析 | `NAN_AGY_BIN` 可覆盖；`.cmd` / `.bat` 拆出真实 exe | `%LOCALAPPDATA%\cursor-agent\versions\` 下取最新版本，用其中的 `node.exe` 跑 `index.js` | `process.execPath` 跑全局 npm 包入口 | 同 codebuddy |
| 提示词 | ≤ 6000 字符：`-p=<prompt>`；更长：`--input-format stream-json -p=`，stdin 传 NDJSON | stdin | stdin | stdin |
| 续跑 | `--resume <id>` | `--resume <id>` | `--resume <id>` | `exec resume <id>` |
| `auto` | `--dangerously-skip-permissions` | `--force` | `-y` | `--dangerously-bypass-approvals-and-sandbox` |
| `read_only` | `--settings` 注入只读命令放行列表 | `--mode plan` | `--permission-mode plan` + `--disallowedTools` | `-s read-only` |
| `toolFilter` | `coarse`（shell 命令放行列表） | `none` | `fine`（`--disallowedTools` 按工具名） | `none` |
| `images` | 待实测（先按 `via_file` 兜底） | 待实测（先按 `via_file` 兜底） | 待实测（先按 `via_file` 兜底） | 待实测（先按 `via_file` 兜底） |
| 环境变量 | `AGY_CLI_DISABLE_AUTO_UPDATE=true` | — | `CODEBUDDY_DISABLE_AUTO_MEMORY` / `SKIP_BUILTIN_MARKETPLACE` / `SKIP_GIT_BASH_CHECK` = 1 | — |
| 模型列表 | `agy models` | `cursor --list-models` | 解析 `--help` | 插件未实现；R1 用配置中的静态列表 |

所有引擎：`NO_COLOR=1`；合并 `TurnRequest.injectedEnv`（含本轮临时凭证 `NAN_STUDIO_URL` / `NAN_STUDIO_TOKEN` / `NAN_TURN_ID` / `NAN_STUDIO_CRED_CHANNEL`，由 `engine` 经 `TurnCredentialIssuer` 统一签发并在 `finally` 销卡，供 Agent 调用 `nan` CLI，见 [09 §8](09-gateway-protocol.md)）；`resume = true`；`permissionModes = ['read_only', 'auto']`；`systemPrompt = 'fold_into_prompt'`；`mcp = 'via_assets_sync'`。

`images` 一栏在 R1 交付前逐家实测填表：能传图片参数的写 `native`，只能让 Agent 自己读文件的写 `via_file`，两者都不可行的写 `none`。**不写死猜测的 flag 名**，实现时以实测为准；R1 的验收只要求「四家填完表，且三路行为都符合 §5.3」。

### 7.3 进程管理

- 启动：POSIX 用 `detached: true` 让子进程成为新进程组的组长；Windows 用默认方式。
- 登记：启动后往 `processes` 表写入 `(turn_id, run_id, pid, proc_start_at, command)`，退出时删除（03 §3.3）。
- 中止：Windows `taskkill /pid <pid> /t /f`；POSIX 先 `kill(-pgid, SIGTERM)`，5 秒后仍在则 `SIGKILL`。由 `sys-ops` 的 `proc.*` 实现。
- 退出码非 0：`ENGINE_EXIT_NONZERO`，附 stderr 末尾 4 KB；stderr 全程以 `log` 帧写入流式通道。

### 7.4 看门狗

| 项 | 默认 | 覆盖 |
|---|---|---|
| 空闲超时 | 30 分钟；收到任何输出都重新计时 | `settings.timeouts.idleSec` → Agent `timeouts.idleSec` → 节点覆写（10 §7、§8） |
| 总时长超时 | 不限 | `settings.timeouts.hardSec` → Agent `timeouts.hardSec` → 节点覆写 |

超时后按 §7.3 中止进程，返回对应错误码。空闲超时的 `details` 里带上最后一个处于 `start` 而未 `end` 的工具。

---

## 8. 重启恢复

Run 和 Work 都会收到 `host.recovered`。engine 必须**先把 `host.recovered` 投进所有邮箱，再开始处理**（03 §6.1 第 8 步），保证 Work 发出的 `resume_run` 一定排在 Run 的恢复处理之后。

| 聚合 | 处理 |
|---|---|
| Run | `activeTurnId` 不为空 → `turn.interrupted`，`status = idle`。**不判失败**，等 Work 决定 |
| Work | 按节点的 `onInterrupt` 处理（03 §6.3） |

| `onInterrupt` | Work 的动作 | Run 的表现 |
|---|---|---|
| `fail` | `node.failed{ NODE_INTERRUPTED }` | 中断的轮次保持 `interrupted` |
| `rerun` | 新 attempt、新 turnId；默认按 `onRestart = continue` 落到同一个 Run | 追加新一轮，会话接续 |
| `resume` | `node.resumed{ turnId }`（turnId 不变）→ `resume_run` | 条件满足（该轮 `interrupted`、`resume = true`、有 `sessionId`）→ `turn.resumed`，以「继续上次未完成的工作」为输入续跑；否则回报 `failed{ NODE_INTERRUPTED }` |

---

## 9. 提示词组装（R1 最简版）

由 `PromptAssembler` 端口（接口见 01 §8，由 runtime 实现并调用 `BlobStore.put` 落盘 `inputRef`）在命令预处理阶段完成：

| 本轮情况 | 输入内容 |
|---|---|
| 新会话的第一轮 | 系统提示（`fold_into_prompt` 时折进来）+ 节点提示词模板（代入解析后的输入）+ 打回意见 |
| 续接，`cause` 为 `reject` | 打回意见 + 简短指令「根据意见修改」 |
| 续接，`cause` 为 `retry` | 上次的失败原因 + 简短指令「重试」 |
| 续接，其他情况（`rerun` / `loop` / `recovered` / `continueFrom`） | 节点提示词模板（输入可能已变，完整重发）；`continueFrom` 且 Agent 不同时，再加上本 Agent 的系统提示 |

- 模板语法：`{{work.goal}}`、`{{inputs.<k>.summary}}`、`{{inputs.<k>.text}}`、`{{feedback}}`，只做替换，没有逻辑。
- 完整的 PromptTree、assets 三层、外部 `via_assets_sync` 与 **原生 Loop 硬解耦**（独立包、仅 `EngineDriver`）见 [17](17-assets-and-native-loop.md)。R1 本节是 PromptTree 的退化形态。

---

## 10. 存储与客户端接口的变化

| 位置 | 变化 |
|---|---|
| 流式日志 | 按轮存放：`logs/<yyyy-mm>/<runId>/<turnId>.jsonl`；`turn_logs` / `turn_log_index` 表；每轮结束时 fsync 并生成 `LogRef`（03 §5） |
| `processes` | 主键改为 `turn_id`（03 §3.3） |
| 附件临时目录 | `runtime/attachments/<turnId>/`（`native`）与 `<工作目录>/.ns/attachments/<turnId>/`（`via_file`），随本轮日志一起按保留期清理（§5.3） |
| 投影 | `run_index`（Run 列表：来源、引擎、状态、轮数、更新时间）、`inbox`（§6.4） |
| `StudioClient` | `subscribeStream(turnId, { fromOffset })`；新增 `getRun`、`listRuns`、`subscribeInbox`；R3 起 `dispatch` 接受 `run.*` / `permission.*` 指令 |

---

## 11. 阶段开放

| 能力 | R1 | R3 |
|---|---|---|
| 引擎 | agy / cursor / codebuddy / codex | + native |
| 权限 | `read_only` / `auto`，外部 CLI 可映射的规则 | + `ask`、细粒度规则 |
| 会话 | task 节点的 `firstRun` / `onRestart`、退回新开 | + 单拉对话（`run.send`） |
| 收件箱 | gate | + 权限请求 |
| 图片 | `native` / `via_file`，四家填表（§5.3） | 同左，随原生 Loop 走 `native` |
| MCP | — | 外部 CLI：`via_assets_sync`；原生：Turn 数据面，实现在独立 `native-loop` 包（17） |

---

## 12. 验收标准（R1）

- **AC-R1 多轮续接**：task 被打回后，第二次执行落在同一个 Run 的第 2 轮，`turn.started.session = 'resumed'`，外部 CLI 收到 `--resume <sessionId>`。
- **AC-R2 退回新开**：目标 Run 的引擎不支持续跑、引擎不同或工作目录不同时，分别产生 `turn.redirected{ reason }` 和一个新 Run，Work 收到的 `runId` 是新 Run 的 id。
- **AC-R3 过期结果**：节点被取消后再重试，旧 turnId 的结果 Signal 被忽略，状态不变。
- **AC-R4 中止转发**：对一个已被退回的轮次发出 `abort_turn`，新 Run 上的进程被终止。
- **AC-R5 进程树**：在 Windows 与 POSIX 上中止一轮后，CLI 拉起的子进程全部退出。
- **AC-R6 看门狗**：模拟 CLI 停止输出超过空闲阈值，结果为 `ENGINE_IDLE_TIMEOUT`，`details` 中带当前工具名。
- **AC-R7 恢复**：轮次运行中强杀 server，重启后 Run 产生 `turn.interrupted`，并按 `onInterrupt` 的三种策略产生 §8 规定的结果。
- **AC-R8 权限校验**：外部 CLI 的 Agent 配置 `ask`，或在 `toolFilter = 'none'` 的引擎上配置规则，编译返回 `PERMISSION_UNSUPPORTED`。
- **AC-R9 并发续接**：同一 fork 的两个分支 `continueFrom` 同一节点，编译返回 `SESSION_CONCURRENT_CONTINUE`。
- **AC-R10 先日志后事件**：`turn.completed` 引用的 `LogRef` 和 `transcriptRef` 在事件落盘时都已存在。
- **AC-R11 解析一致性**：四家 CLI 各录一组真实输出样本，解析出的 Transcript 与基准快照一致。
- **AC-R12 图片端到端**：`nan work new --attach a.png --attach b.jpg` 后，`images = 'native'` 的引擎收到两个图片参数，`via_file` 的引擎在工作目录看到这两个文件且输入里有路径说明，`none` 的引擎返回 `IMAGES_UNSUPPORTED` 且不产生 `turn.started`；回放同一个 Work 时 `turn.started.images` 与首次一致。

---

## 13. 测试要点

- **core**：§3.2 的目标会话解析、§3.3 的退回判定、§8 的恢复规则，全部表驱动。
- **engine**：用 `FakeEngineDriver`（脚本化的帧序列 + 结果）测 Effect 顺序、转发、中止、先日志后事件。
- **runtime**：每家适配器的参数拼装做快照测试（覆盖权限档位、续跑、长提示词）；解析器用录制样本回放；进程树中止在 CI 的 Windows 与 Linux 上各跑一遍。
- **端到端**：`NAN_E2E_ENGINES=agy,cursor,...` 时用真实 CLI 跑「执行 → 打回 → 续接」场景，默认跳过。

# 01 · 内核分层与事件模型

> 适用范围：所有拥有状态的领域模块（Work、AgentRun、Lease、Case……）都遵循本文定义的模式。
> 依赖：[README](../README.md) 中的术语与分层。

---

## 1. 要解决的问题

1. **规则必须可以确定性地测试**：「能不能批准」「打回后哪些步骤要重置」这类规则，要能脱离进程、时间、网络，用同步纯函数测完。
2. **异步执行不能破坏不变量**：执行器、定时器、用户指令会并发到达，但同一个聚合的状态只能串行演化。
3. **任何客户端都能还原状态**：CLI、Web、远端 Hub 拿到「状态 + 事件」后能精确还原，断线后能补齐。
4. **高频输出不能拖垮状态通道**：Agent 吐字、日志行每秒可能上千条，不能和状态事件挤在同一条有序通道里。

---

## 2. 分层

```text
protocol   类型契约 + evolve            纯函数，客户端共享
core       decide + react               纯函数，规则与因果都在这里
engine     邮箱 + 持久化顺序 + Effect 解释 + 广播 + 流式合并     定义端口
runtime    端口实现（Runner / EventStore / StreamStore / Timer ...）
server/cli 组装
client     RemoteStudioClient（只依赖 protocol，Web 与 CLI 共用，见 09 §9）
```

用游戏来类比：

| 层 | 类比 |
|---|---|
| `core` | 一帧 Simulation：读入当前状态和输入，产出状态变化和「请求」（播音效、生成实体） |
| `engine` | GameLoop：排队输入、按帧调用 Simulation、执行请求、把结果作为下一帧的输入送回 |
| `runtime` | 平台层：音频、文件、网络、子进程 |
| `protocol` | 网络同步协议：快照、事件帧，以及客户端用来回放的 reducer |

---

## 3. 决策者模式（Decider）

每个聚合在 core 里只用三个纯函数描述：

```ts
// packages/core/src/kernel/decider.ts
export interface Decider<S, I, E, F> {
  /** 初始状态（聚合尚未创建时） */
  readonly initial: S;
  /** 规则：给定状态与输入，判断是否接受，以及产生哪些事件。必须同步、无副作用 */
  decide(state: S, input: I, ctx: DecideContext): Result<readonly E[], StudioError>;
  /** 折叠：把一个事件应用到状态上。实现位于 protocol，core 直接引用 */
  evolve(state: S, event: E): S;
  /** 因果：事件落定后需要外界执行什么。只根据事件之后的状态和该事件推导 */
  react(stateAfter: S, event: E): readonly F[];
  /** 可选：冷加载后需要重新挂上的「存活型」Effect（如定时器）。不产生事件，见 03 §6 */
  rehydrate?(state: S): readonly F[];
}

export interface DecideContext {
  readonly nowMs: number;                    // 由 engine 从 Clock 端口取值后传入
  readonly newId: <K extends IdKind>(kind: K) => IdOf<K>;   // 由 engine 注入；测试时用确定性序列
}
```

约束：

- `decide` 可以一次返回多个事件（例如「步骤完成 + 下一步开始」），这些事件**原子落盘**。
- `decide` 返回 `ok([])` 表示接受但无变化，用于过期 Signal 等情况，见 §4.2。
- `evolve` **不做校验**：能被持久化的事件都是 `decide` 校验过的，`evolve` 只负责机械地应用。
- `react` 只产出 `Effect`，**不产出事件**。状态推进全部发生在 `decide` 里。

### 3.1 状态 = 事件折叠

```ts
state = events.reduce(evolve, initial)
```

服务端的权威状态和客户端的视图都按这个式子计算，所以「快照 + 事件流能精确还原」是结构性的保证，不需要额外比对。

---

## 4. 输入：Command 与 Signal

```ts
type AggregateInput<C, G> =
  | { readonly source: 'command'; readonly command: C }   // 来自客户端（protocol 定义）
  | { readonly source: 'signal'; readonly signal: G };    // 来自 engine（core 定义）
```

| | Command | Signal |
|---|---|---|
| 定义位置 | `protocol`（公开契约） | `core`（内部） |
| 发送方 | 客户端经 `StudioClient.dispatch` | engine 在执行 Effect 后回送 |
| 典型例子 | `node.approve`、`work.cancel` | `node.outcome_reported`、`wake.fired`、`host.recovered` |
| 非法时 | 返回 `err(StudioError)` 给调用方 | 静默 `ok([])` 并记诊断日志（见 4.2） |

### 4.1 为什么要区分

客户端不能伪造「执行器说成功了」。Signal 只能由 engine 产生，不出现在任何对外接口里。

### 4.2 过期 Signal

每次启动执行都会分配新的 `turnId`（一个 Run 可以有多轮，`runId` 不足以区分，见 [06](06-agent-run-and-engines.md)）。Signal 必须携带 `turnId`，`decide` 遇到下面两种情况时直接返回 `ok([])`：

- `turnId` 与该节点当前的 `turnId` 不一致（例如已被取消后又重启）；
- 聚合已处于终态。

这样「取消后执行器才返回结果」这类竞态不会污染状态。

---

## 5. Effect

```ts
// 每个聚合定义自己的 Effect 联合；engine 按 kind 分派给对应端口
type WorkEffect =
  | { readonly kind: 'run_node'; readonly workId: WorkId; readonly nodeId: NodeId;
      readonly turnId: TurnId; readonly attempt: number; readonly input: RunNodeInput }
  | { readonly kind: 'request_turn'; /* agent 执行器，投递给 Run 聚合，见 05 §12.3 */ }
  | { readonly kind: 'abort_turn'; readonly turnId: TurnId; readonly runId: RunId | null; readonly reason: 'cancelled' };

// 以后会出现的形态（示例）
//  | { kind: 'schedule_wake'; atMs: number; signal: CaseSignal }   定时也是数据
//  | { kind: 'acquire_lease'; owner: LeaseOwner; workspaceId: WorkspaceId }  跨聚合请求
```

规则：

- Effect 是**请求**而不是命令。执行结果一律以 Signal 的形式回到发起它的聚合。
- **跨聚合协作只能通过 Effect → 目标聚合的邮箱 → Signal 回流**，聚合之间不直接互相调用，也不加锁。
- engine 里不能出现 `if (event.type === 'node.started' && node.kind === 'task')` 这种业务判断，这类判断只能写在 `react` 里。

---

## 6. engine：解释器

`packages/engine` 的核心由三个组件构成：`AggregateHost`（按 `StreamId` 管理所有聚合实例的加载、常驻与路由）、`Mailbox`（每个聚合实例一个串行 FIFO 邮箱）与 `StreamHub`（流式帧编号、窗口合并与分发，见 §7.1）。

### 6.1 邮箱 `Mailbox`（每个聚合实例一个）

```text
输入（Command | Signal）进入邮箱，严格 FIFO，一次只处理一条：

0. （可选）命令预处理：通过端口加载 decide 需要的外部数据，调用 core 的纯函数做补全
   （例如 work.create 的编译，见 05 §11）；失败就直接回复 err
1. state = 内存中的当前状态（冷启动时从 EventStore 折叠得到）
2. result = decide(state, input, ctx)
3. 如果 result 是 err        → 回复调用方 err；结束（无事件、无副作用）
4. 如果 events 为空          → 回复 ok；结束
5. EventStore.append(streamId, expectedSeq, envelopes)      ← 先落盘
     失败 → 回复 err(STORE_UNAVAILABLE)；内存状态不变；结束
6. state = envelopes.reduce(evolve)                         ← 更新内存
7. publish(envelopes)                                       ← 落盘成功后才广播
8. effects = envelopes.flatMap(e => react(stateAt(e), e))
9. 把 effects 交给对应端口异步执行；执行结果作为 Signal 重新入队
10. 回复调用方 ok({ fromSeq, toSeq })
```

保证：

| 保证 | 机制 |
|---|---|
| 同一聚合不存在竞态 | 邮箱串行 |
| 广播出去的事件一定已持久化 | 第 5 步先于第 7 步 |
| 客户端收到的 `seq` 连续 | 每条事件流单独计数，落盘时检查 `expectedSeq` |
| 规则全都可测 | 第 2、8 步都是纯函数 |

### 6.2 事件信封

```ts
// packages/protocol/src/kernel/envelope.ts
export type StreamId = Brand<string, 'StreamId'>;     // 'work:<WorkId>' | 'run:<RunId>' | ...

export interface EventEnvelope<T extends string, P> {
  readonly streamId: StreamId;
  readonly seq: number;           // 该流内从 1 开始，严格 +1
  readonly eventId: EventId;
  readonly occurredAtMs: number;
  readonly type: T;
  readonly payload: P;
}
```

### 6.3 Effect 执行失败

| 情况 | 处理 |
|---|---|
| 端口抛出异常（比如执行器崩溃） | engine 捕获后转成失败结果的 Signal，错误码为 `RUNNER_CRASHED` |
| 执行被 `abort_turn` 中断 | 执行器返回 `aborted`；对应的 Signal 因 `turnId` 过期或聚合已到终态而被忽略 |
| engine 进程崩溃 | 重启后从 EventStore 折叠恢复状态，然后向每个未终态聚合投递 `host.recovered` Signal，并执行 `rehydrate`。详见 [03 §6](03-persistence-and-recovery.md) |

---

## 7. 事件双通道

### 7.1 两条通道的区别

| | 状态通道 `DomainEvent` | 流式通道 `StreamFrame` |
|---|---|---|
| 内容 | 状态变化：步骤开始/完成/失败、等待拍板…… | 吐字、思考过程、日志行、工具调用过程 |
| 产生者 | core 的 `decide` | 执行器通过 `StreamSink` 写入，**不经过 core** |
| 寻址 | `streamId` + `seq` | `turnId` + `offset` |
| 持久化 | 每条都写 EventStore | StreamStore 追加写（runtime 实现为每轮一个 `logs/<yyyy-mm>/<runId>/<turnId>.jsonl`）；每轮结束时另存结构化的完整记录（06 §5.1） |
| 推送 | 逐条、有序、不丢 | engine 的 `StreamHub` 按 16–50ms 窗口合并，批量推送 |
| 慢消费者 | 积压后只重置该订阅（`resync`），客户端按 `afterSeq` 重新订阅补齐（09 §7.4） | 直接丢帧，客户端按 `fromOffset` 重新拉 |
| 状态影响 | 决定状态 | 不影响任何状态 |

两条通道之间的关联只有一处：一轮执行结束后，Outcome 里带上 `summary` 和 `logRef`（指向 StreamStore 中这一轮的日志），由 `turn.completed` / `node.completed` 等事件带出去。正文不进事件。

### 7.2 流式帧

```ts
// packages/protocol/src/kernel/stream.ts
export interface StreamFrame {
  readonly turnId: TurnId;
  readonly offset: number;      // 该轮内从 0 开始单调递增的帧序号
  readonly atMs: number;
  readonly kind: 'text' | 'reasoning' | 'log' | 'tool';
  readonly data: string;        // tool 帧为 JSON 字符串，见 06 §5.1
}
```

非 agent 执行器（模拟执行器、sys-op）同样按 `turnId` 写流式帧。

---

## 8. 端口（engine 定义，runtime 实现）

```ts
// packages/engine/src/ports/index.ts
export interface EventStore {
  /** expectedSeq = 当前流的最后 seq；不匹配时拒绝（并发写保护） */
  append(streamId: StreamId, expectedSeq: number, events: readonly AnyEnvelope[]): Promise<void>;
  read(streamId: StreamId, afterSeq: number): Promise<readonly AnyEnvelope[]>;
  listStreams(prefix: string): Promise<readonly StreamId[]>;
}

export interface StreamStore {
  append(turnId: TurnId, frames: readonly StreamFrame[]): Promise<void>;
  read(turnId: TurnId, fromOffset: number): Promise<readonly StreamFrame[]>;
  close(turnId: TurnId): Promise<LogRef>;                 // 本轮结束：flush + fsync
}

export interface StreamSink {
  write(kind: StreamFrame['kind'], data: string): void;   // 同步、不阻塞执行器；engine 负责编号、合并、落盘
}

/** 非 agent 执行器（simulated / sys_op）；agent 执行器走 EngineRegistry → EngineDriver，见 06 §5 */
export interface NodeRunner {
  execute(input: RunNodeRequest, signal: AbortSignal, sink: StreamSink): Promise<NodeOutcome>;
}

export interface Clock { nowMs(): number }
export interface IdGenerator { next<K extends IdKind>(kind: K): IdOf<K> }
export interface Timer { schedule(delayMs: number, fn: () => void): () => void }   // engine 内部用来合并流式帧

/** 大对象内容寻址存储（图片附件、Agent 人设、轮次完整输入与 Transcript，见 03 §2.1、06 §5） */
export interface BlobStore {
  put(data: Uint8Array, mime: string): Promise<BlobRef>;
  get(sha256: string): Promise<Uint8Array | null>;
}

/** 命令预处理：为 core.compile 提供当前配置快照的只读编译环境（见 05 §11、10 §5.1） */
export interface CompileEnvReader {
  getCompileEnv(workspaceId?: WorkspaceId): CompileEnv;
}

/** 命令预处理：把 RunNodeInput 组装成本轮完整提示词并写入 BlobStore 得到 inputRef（见 06 §4.3、§9） */
export interface PromptAssembleRequest {
  readonly input: RunNodeInput;
  readonly session: 'new' | 'resumed';
  readonly systemPromptMode: 'native' | 'fold_into_prompt';
  readonly systemPromptRef?: BlobRef;
}
export interface PromptAssembler {
  assemble(req: PromptAssembleRequest): Promise<{ readonly prompt: string; readonly inputRef: BlobRef }>;
}

/** 每轮 Agent 临时凭证签发与强制销卡（engine 在 drive_turn 的 try/finally 统一调用；server 实现注入，见 09 §8.1） */
export interface TurnCredentialRequest {
  readonly turnId: TurnId;
  readonly runId: RunId;
  readonly origin: RunOrigin;
  readonly scopes: readonly StudioScope[];
}
export interface TurnCredentialIssuer {
  issue(req: TurnCredentialRequest): Readonly<Record<string, string>>;
  revoke(turnId: TurnId): void;
}
```

R0（及 CLI `memory` 模式）提供的实现全部在内存里：`InMemoryEventStore`、`InMemoryStreamStore`、`InMemoryBlobStore`、`NoopTurnCredentialIssuer`（返回 `{}`，空作废）、`SystemClock`/`FakeClock`、`SequentialIds`、`SimulatedNodeRunner`。AI 执行引擎端口 `EngineDriver` / `EngineRegistry` 另见 [06 §5](06-agent-run-and-engines.md)。

---

## 9. 客户端接口（protocol 定义）

```ts
// packages/protocol/src/client.ts
export interface StudioClient {
  /** 发送指令。成功时返回本次产生的事件序号区间；状态变化通过订阅获取 */
  dispatch(command: WorkCommand): Promise<CommandResult<DispatchAck>>;

  getWork(workId: WorkId): Promise<CommandResult<WorkState>>;
  listWorks(): Promise<CommandResult<readonly WorkSummary[]>>;

  /** 订阅单个聚合：先补发 afterSeq 之后的历史事件，再接实时事件。保证不丢、不乱序 */
  subscribe(streamId: StreamId, opts: { afterSeq: number },
            listener: (event: AnyEnvelope) => void): Unsubscribe;

  /** 订阅 Work 列表：先推送全量摘要，之后推送每次变化后的摘要（用于列表视图） */
  subscribeWorks(listener: (change: WorkSummaryChange) => void): Unsubscribe;

  /** 订阅流式输出：先补发 fromOffset 之后的已落盘帧，再接实时批次 */
  subscribeStream(turnId: TurnId, opts: { fromOffset: number },
                  listener: (frames: readonly StreamFrame[]) => void): Unsubscribe;
}

export interface DispatchAck {
  readonly streamId: StreamId;
  readonly fromSeq: number;   // 本次没有事件时 fromSeq > toSeq
  readonly toSeq: number;
}
```

推荐的客户端用法：先 `getWork` 拿到状态和它的 `lastSeq`，再 `subscribe({ afterSeq: lastSeq })`，之后每收到一个事件就 `state = evolve(state, event)`。因为订阅时会先补发历史，两次调用之间不会漏事件。

两种实现：
- `InProcessStudioClient`（engine 提供）：直接调用邮箱，R0 使用；
- `RemoteStudioClient`（R1，`packages/client`）：同一接口，底层走 HTTP + WS，Web 与 CLI 共用。

上面是 R0 的最小接口；R1 起完整的 `StudioClient`（Run / Lease / 收件箱 / 锁 / 配置订阅等）见 [09 §9.1](09-gateway-protocol.md)。

---

## 10. 包边界与编译期约束

| 包 | 可依赖的内部包 | `tsconfig` 的 `lib` / `types` | lint 禁止 |
|---|---|---|---|
| `protocol` | 无 | `lib: ES2022`，`types: []` | 所有 import（只允许包内相对导入） |
| `core` | `protocol` | `lib: ES2022`，`types: []` | `async`、`await`、`Promise`、`Date`、`Math.random`、`setTimeout` |
| `engine` | `protocol`、`core` | `lib: ES2022`，`types: ["node"]`（只为使用 `AbortController` 全局对象） | `node:*` 导入、`Date.now`、`setTimeout`（时间和定时只能走端口） |
| `runtime` | `protocol`、`core`、`engine`、`sys-ops` | Node ≥ 24.15 | `react` |
| `sys-ops` | 无 | Node ≥ 24.15 | 所有内部包 |
| `server` | `protocol`、`engine`、`runtime` | Node ≥ 24.15 | `react` |
| `client` | `protocol` | `lib: ES2022 + DOM`（只用全局 `fetch` / `WebSocket`） | `node:*` 导入、其他内部包 |
| `apps/web` | `protocol`、`client` | DOM | `core`、`engine`、`runtime`、`server`、`node:*` |
| `apps/cli` | `protocol`、`client`、`engine`、`runtime`、`server` | Node ≥ 24.15 | 在 CLI 里做状态合法性判断 |
| `@nan-studio/test-sandbox`（`tests/sandbox`，私有） | `protocol`、`sys-ops`、`client` | Node ≥ 24.15 | 业务生产包引用（仅测试 `devDependencies` 可引）；全仓唯一豁免 `node:child_process` 与 `fs.mkdtemp`（见 12 §7、15 §4） |
| `tests/e2e`（T3/T4 黑盒测试） | `@nan-studio/test-sandbox`、`protocol`、`client` | Node ≥ 24.15 / DOM | `core`、`engine`、`runtime`、`server`、`node:child_process`、`fs.mkdtemp` |

`core` 的禁用项通过 Biome 的 `noRestrictedGlobals` / `noRestrictedImports` 加上自定义规则落实；另外 `Decider.decide` 的返回类型不是 `Promise`，在类型层面也挡住了异步。

---

## 11. 测试策略

| 层 | 写法 | 例子 |
|---|---|---|
| core | Given 事件序列 → When 输入 → Then 事件 / 错误 / Effect，表驱动，全部同步 | 「已批准的 Work 再批准一次 → `INVALID_STATE_TRANSITION`，没有事件」 |
| protocol | `evolve` 的单元测试 | 每种事件应用后，字段符合预期 |
| engine | 内存端口 + `FakeClock` 测顺序与故障 | 「append 失败 → 不广播、状态不变」「取消后执行器才返回 → 被忽略」 |
| 回放一致性 | 属性测试：随机生成指令序列 → `fold(全部事件)` 深等于 engine 的内存状态 | 对应 AC-8 |
| 端到端 | CLI `--non-interactive` 跑预设场景，检查退出码与输出 | 对应 AC-11 |

全项目的测试分层（T0–T4）、`TestSandbox` 与按模块选测见 [14](14-testing.md)；编码约定与门禁见 [15](15-engineering-standards.md)。

---

## 12. 各聚合的应用方式

| 聚合 | streamId | 事件持久化 | 落地里程碑 |
|---|---|---|---|
| Work | `work:<id>` | 是 | R0 |
| AgentRun | `run:<id>` | 是（只存生命周期与权限事件；吐字和工具调用走流式通道，见 06） | R1 |
| Lease | `lease:<id>` | 是（重启后收回槽位） | R2 |
| LockScheduler | `locks:<workspaceId>` | **否**（只广播；重启即清空） | R1 |
| Case | `case:<id>` | 是 | R5 |

新增聚合时，只需要在 protocol 里定义状态、Command、事件和 `evolve`，在 core 里写 `decide` 和 `react`，在 engine 里注册 Effect 和端口的映射。邮箱、持久化顺序和订阅机制都直接复用。

**宿主装配边界**：由合法依赖 `core` 的 `packages/engine` 导出宿主装配工厂 `createStudioEngine(ports)`，在 `engine` 内部静态绑定全部聚合的 `Decider` 与 `compile`；`packages/server` 与 `apps/cli`（memory 模式）组合根只负责实例化并注入 `runtime` 或 `engine/memory` 的端口实现，不直接 import `packages/core`（严格遵守 §10 分层红线）。

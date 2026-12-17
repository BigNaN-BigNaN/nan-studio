# 02 · R0 规格：线性 Work 与 CLI 最小切片

> 依赖：[01 · 内核](01-kernel-and-events.md)、[05 · 统一执行模型](05-execution-model.md)。
> R0 实现的是 05 的一个子集：`linear` profile。本文只写 R0 特有的取舍、具体场景与验收标准；通用语义以 05 为准。

---

## 1. R0 的目标

用最小成本把内核机制完整跑一遍：
- `decide` / `evolve` / `react` 三个纯函数；
- 每个聚合一个串行邮箱；
- 事件双通道（领域事件 + 流式帧）；
- 订阅时的补齐；
- 线性流程从编译到运行的完整链路。

最后由 CLI 把它们串起来演示。

### 1.1 范围内
- `packages/protocol`：信封、流式帧、客户端接口；FlowIR、Work 状态、指令、事件、`evolve`。
- `packages/core`：Decider 骨架；`compile` 的 linear profile；Work 的 `decide` / `react`；就绪判定与回跳逻辑（R0 只会用到 reject）。
- `packages/engine`：邮箱、聚合宿主、命令预处理、流式合并、`InProcessStudioClient`、全套内存端口、模拟执行器。
- `apps/cli`：只有 memory 模式；预设场景、终端渲染、交互拍板、`--non-interactive`。

### 1.2 范围外
不接真实执行器，不落盘，不起 server，不做 web，不做工作区隔离。只有 linear 一种 profile：没有 fork、join、branch，也没有黑板。

---

## 2. linear 编写格式

```ts
// packages/protocol/src/flow/source.ts
export interface LinearSource {
  readonly kind: 'linear';
  readonly steps: readonly LinearStep[];
}

export type LinearStep =
  | { readonly kind: 'task'; readonly id?: NodeId; readonly name: string;
      readonly executor: ExecutorSpec; readonly onInterrupt?: 'fail' | 'resume' | 'rerun' }
  | { readonly kind: 'gate'; readonly id?: NodeId; readonly name: string;
      readonly form?: 'report' | 'diff' | 'both' | 'plain' };
```

R0 中 `executor` 只能是 `{ kind: 'simulated' }`；R1 起可以是 `{ kind: 'agent', agentRef, prompt }`。

### 2.1 编译结果

```text
steps: [规划(task), 实现(task), 验收(gate), 收尾(task)]

IR:  start ─→ 规划 ─→ 实现 ─→ 验收 ─approve→ 收尾 ─→ end
                ↑        ↑         │
                └────────┴─reject──┘      验收上有两条 reject 边，分别指向「规划」和「实现」
```

- 顺序边依次连接 `start → steps… → end`；gate 指向下一步的那条边，`exit` 为 `'approve'`。
- 每个 gate 都会为它前面的每个 task 生成一条 reject 回跳边，并带上 `resetCandidates`（05 §6.2）。
- 每个 task 都有一个隐式输入 `previous`，指向前一个 task 的产出。第一个 task 没有这个输入。

### 2.2 linear profile 的编译检查

| 检查项 | 不满足时的诊断码 |
|---|---|
| 至少有 1 个步骤，步骤名不为空 | `EMPTY_FLOW` / `EMPTY_NAME` |
| 步骤 id 不重复 | `DUPLICATE_ID` |
| R0：executor 只能是 `simulated` | `EXECUTOR_NOT_SUPPORTED` |

允许出现「gate 前面没有任何 task」的写法，只是这个 gate 没有 reject 边，打回会返回 `INVALID_REJECT_TARGET`。

---

## 3. R0 用到的状态与事件

状态结构完全按 05 §4 定义。R0 实际只会出现下面这些取值：

| 项 | R0 的取值范围 |
|---|---|
| 节点状态 | `pending` / `running` / `awaiting` / `completed` / `failed` / `cancelled`（不会出现 `queued`） |
| `StartCause` | `initial` / `retry` / `reject` / `rerun`（被重置后由就绪判定重新启动的节点） |
| `AttemptRecord.result` | `completed` / `failed` / `rejected` / `reset` / `cancelled` |
| `blackboard.writes` | 永远为空 |
| `haltedForks` | 永远为空 |
| `loopCounters` | 只记录 reject 边的次数（仅用于展示，不设上限） |

R0 只会产生下列事件：`work.created`、`work.started`、`node.started`、`node.awaiting`、`node.completed`、`node.failed`、`flow.rewound`（`kind = 'reject'`）、`work.completed`、`work.cancelled`。

### 3.1 列表摘要

```ts
export interface WorkSummary {
  readonly id: WorkId;
  readonly title: string;
  readonly status: WorkStatus;
  readonly activeNodeNames: readonly string[];   // R0 最多 1 个
  readonly lastSeq: number;
  readonly updatedAtMs: number;
}
```

---

## 4. R0 的转移规则

通用前置检查（与 05 一致）：

| 情况 | Command 的结果 | Signal 的结果 |
|---|---|---|
| Work 不存在 | `WORK_NOT_FOUND` | — |
| 对已存在的 Work 发 `work.create` | `WORK_ALREADY_EXISTS` | — |
| Work 已是终态 | `WORK_ALREADY_TERMINAL` | `ok([])` |
| 节点不存在 | `NODE_NOT_FOUND` | — |
| 人工指令带的 `attempt` 与节点当前 attempt 不一致（先于状态检查） | `STALE_VIEW`，`details` 带当前 attempt 和状态 | — |

| 输入 | 额外前置条件 | 结果 |
|---|---|---|
| `work.create` | 由 engine 预处理时完成编译；失败时返回 `INVALID_COMMAND_PAYLOAD`，诊断信息放在 `details.diagnostics` | `work.created` |
| `work.start` | `status = draft` | `work.started`，然后进入就绪推进（05 §5.2） |
| Signal `completed` | 节点处于 `running`，且 `turnId` 一致；不满足则返回 `ok([])` | `node.completed{ by: 'runner' }`，然后推进 |
| Signal `failed` | 同上 | `node.failed` |
| Signal `aborted` | 同上 | `node.failed{ error: NODE_ABORTED }` |
| `node.approve` | 节点处于 `awaiting` | `node.completed{ by: 'human', exit: 'approve', comment }`，然后推进 |
| `node.reject` | 节点处于 `awaiting`；`reason` 不为空；目标是该 gate 的某条 reject 边的终点（未指定时取最近的 task，05 §6.3） | `flow.rewound` + 目标节点的 `node.started{ cause: 'reject' }` |
| `node.retry` | 节点处于 `failed` | `node.started{ cause: 'retry' }` |
| `work.cancel` | 无 | `work.cancelled` |

不满足前置条件时，统一返回 `INVALID_STATE_TRANSITION`。

### 4.1 打回示例

还是 §2.1 那个流程。在「验收」上打回，不指定目标：

```text
目标：实现（离验收最近的 task）
resetCandidates(验收 → 实现)：{ 验收 }
reset：{ 验收 }（验收当前处于 awaiting，不是 pending）
事件：flow.rewound{ resetNodeIds: [验收], reason }  →  node.started{ 实现, attempt: 2, cause: 'reject' }
实现完成后：验收就绪 → node.started{ 验收, attempt: 2, cause: 'rerun' } + node.awaiting
```

如果指定打回到「规划」：reset 为 `{ 实现, 验收 }`，规划重新执行（attempt 为 2），之后实现和验收依次以 `rerun` 重新执行。

被打回的节点在重新执行时，`run_node.input.feedback` 里会带上这条打回意见。

---

## 5. 错误码

```ts
export type StudioErrorCode =
  | 'WORK_NOT_FOUND' | 'WORK_ALREADY_EXISTS' | 'WORK_ALREADY_TERMINAL'
  | 'NODE_NOT_FOUND' | 'INVALID_STATE_TRANSITION' | 'INVALID_REJECT_TARGET'
  | 'INVALID_COMMAND_PAYLOAD' | 'STALE_VIEW'
  | 'NODE_EXECUTION_FAILED' | 'NODE_ABORTED' | 'NODE_INTERRUPTED' | 'RUNNER_CRASHED'
  | 'LOOP_LIMIT_EXCEEDED'
  | 'STORE_UNAVAILABLE' | 'INTERNAL_ERROR';
```

执行器自带的错误码（例如 `ERR_SIMULATED_CHECK`）放在 `details.runnerCode` 里。`NODE_INTERRUPTED` 从 R1 起使用，`LOOP_LIMIT_EXCEEDED` 从 R4 起使用。在 R0 就把它们放进联合类型，是为了避免后面新增时破坏协议兼容。

---

## 6. 模拟执行器

`SimulatedNodeRunner` 放在 `packages/engine/src/testing/`，通过子路径 `@nan-studio/engine/testing` 导出。它通过 `Timer` 端口推进时间，所以测试里可以用假时钟让它同步跑完。

```ts
export interface SimulatedScript {
  /** 键的写法：`${nodeName}@${attempt}`，或者只写 nodeName（匹配所有轮次）；都匹配不到时用 default */
  readonly [key: string]: SimulatedBehavior;
}
export interface SimulatedBehavior {
  readonly durationMs: number;
  readonly frames?: readonly { readonly atMs: number; readonly kind: StreamFrame['kind']; readonly data: string }[];
  readonly outcome:
    | { readonly kind: 'completed'; readonly summary?: string }
    | { readonly kind: 'failed'; readonly runnerCode: string; readonly message: string };
}
```

收到中止信号时，执行器立即返回 `{ kind: 'aborted' }`，之后不再输出任何帧。

---

## 7. CLI

### 7.1 命令

```text
nan demo <scenario> --memory [options]

scenario:
  happy        规划(task) → 实现(task) → 验收(gate) → 收尾(task)
  fail-retry   同上，「实现@1」失败，「实现@2」成功
  reject       同上，在验收时打回，「实现@2」成功后再次进入验收

options:
  --non-interactive    不读 stdin，拍板动作从 --decide 中依次取用
  --decide <list>      用分号分隔的动作序列：approve[:comment] | reject:<reason>[@nodeName] | retry | cancel
  --no-color           关闭 ANSI 颜色（stdout 不是 TTY 时自动关闭）
  --speed <n>          模拟时间倍率，默认 1
  --json               按 11 §4 输出 NDJSON，最后一行是结果信封
```

R0 里 `--memory` 是唯一可用的模式，不写也按 memory 处理。R1 起不写时默认为 attach。

命令叫 `demo` 而不是 `run`：`run` 这个域名留给 AgentRun 聚合（R3 的单拉对话，`nan run send` / `nan run attach`）。R0 的这条命令永远只是场景回放，不产生真实的 Run。完整命令面见 [11](11-cli-surface.md)。

### 7.2 输出

只追加输出、不清屏，方便日志捕获和 CI：

```text
[work_01] 搭建最小切片 · running
  ✓ 规划   task  completed  #1
  ▶ 实现   task  running    #1
  · 验收   gate  pending
  · 收尾   task  pending
11:30:01.145  #5  node.started     实现 #1 (initial)
11:30:01.200   ┊  [log] 正在生成变更...                     ← 流式帧：暗色，不带 seq
11:30:01.310  #6  node.completed   实现 #1 · 模拟产出 2 个变更文件
```

- 领域事件：每条一行，带 `#seq`。
- 流式帧：每条一行，以 `┊` 标记，不带 seq。
- 在开始、每次停下等待拍板、结束时，重新打印一遍节点面板。

### 7.3 交互

| 停下时的状态 | 可用按键 |
|---|---|
| `awaiting_approval` | `a` 批准（可以附言）· `r` 打回（输入意见，可以选择目标节点）· `c` 取消 |
| `failed` | `t` 重试 · `c` 取消 |

CLI 只负责把按键翻译成指令并展示返回的错误，**从不自己判断某个动作是否合法**。

### 7.4 退出码

统一约定见 [11 §5](11-cli-surface.md)。R0 实际只用到其中三个：

| 退出码 | 含义 |
|---|---|
| 0 | Work 进入 `completed` |
| 2 | Work 进入 `cancelled` |
| 3 | 非交互模式下 `--decide` 已经用完，但流程仍停在等待拍板或失败 |
| 1 | 参数或用法错误、其他错误 |

---

## 8. 目录结构

```text
packages/protocol/src/
  kernel/   ids.ts  result.ts  error.ts  envelope.ts  stream.ts
  flow/     ir.ts  source.ts  expr.ts
  work/     state.ts  command.ts  event.ts  outcome.ts  evolve.ts  summary.ts
  client.ts  index.ts
packages/core/src/
  kernel/   decider.ts  context.ts
  flow/     compile.ts  profiles/linear.ts  graph.ts（支配关系、作用域、重置候选集）
  work/     decide.ts  react.ts  ready.ts  rewind.ts  signal.ts  index.ts
packages/engine/src/
  ports/ (index.ts, engine.ts, ...)  mailbox.ts（Mailbox）  aggregate-host.ts（AggregateHost）  preprocess.ts  stream-hub.ts（StreamHub）  registry.ts
  in-process-client.ts  index.ts（createStudioEngine）
  memory/   event-store.ts  stream-store.ts  blob-store.ts  credentials.ts（NoopTurnCredentialIssuer）  clock.ts  ids.ts  timer.ts
  testing/  simulated-runner.ts  fake-clock.ts  index.ts
apps/cli/src/
  main.ts  args.ts  scenarios.ts  interactive.ts  script.ts
  render/   panel.ts  event-line.ts  frame-line.ts  color.ts
```

---

## 9. 验收标准

- **AC-1 边界**：在 01 §10 规定的 tsconfig 和 lint 规则下，`pnpm typecheck` 和 `pnpm lint` 都能通过；`core` 中没有 async、Promise、Date 和定时器；`engine` 中没有 `node:*` 导入。
- **AC-2 编译**：§2.2 中每条检查都有正例和反例；§2.1 的示例编译出的 IR 中，节点、边、reject 边、`resetCandidates` 都与文档一致。
- **AC-3 主路径**：创建并启动示例流程后，task 按顺序完成；到达 gate 时 Work 状态为 `awaiting_approval`，该 gate 处于 `awaiting`，后续节点仍是 `pending`。
- **AC-4 批准**：批准后 gate 变为 `completed`（`exit: 'approve'`），流程继续推进；`end` 完成后产生 `work.completed`。
- **AC-5 打回**：§4.1 的两种情况（默认目标、指定打回到「规划」）中，`resetNodeIds`、各节点的 `attempt` 与 `cause`、gate 历史中的 `rejected` 记录、`run_node.input.feedback` 都与文档一致。
- **AC-6 失败与重试**：task 失败后，节点和 Work 都变为 `failed`，并保留 `error`（包括 `details.runnerCode`）；重试后 `attempt` 加 1，成功后流程继续推进。
- **AC-7 取消与终态**：
  - 在 `draft`、`running`、`awaiting_approval`、`failed` 任一状态下都可以取消；
  - 取消后所有未完成节点变为 `cancelled`，正在运行的执行器收到中止信号，它之后回送的结果不会产生事件；
  - 对终态 Work 发送任何指令，都返回 `WORK_ALREADY_TERMINAL`，不产生事件，状态不变。
- **AC-8 事件流**：
  - 每个 Work 的 `seq` 从 1 开始连续递增；
  - 属性测试：随机指令序列下，`fold(事件)` 与 engine 中的状态深等价；
  - 在任意时刻按 `getWork → subscribe({ afterSeq })` 接入的客户端，最终状态都与 engine 一致。
- **AC-9 流式通道**：模拟执行器输出的帧会在 CLI 中实时显示，并且不会出现在任何 Work 事件里；`subscribeStream({ fromOffset: k })` 能补发 `offset > k` 的所有帧，并无缝接上实时帧。
- **AC-10 engine 顺序保证**：注入一个会失败的 EventStore 后，`dispatch` 返回 `STORE_UNAVAILABLE`，并且没有广播、没有执行任何 Effect、状态不变。
- **AC-11 CLI 端到端**：`happy`、`fail-retry`、`reject` 三个场景都能通过交互走完；下面两条命令在 CI 中退出码为 0，并且输出中包含预期的事件行：
  - `nan demo happy --non-interactive --decide approve`
  - `nan demo reject --non-interactive --decide "reject:请补充边界用例;approve"`

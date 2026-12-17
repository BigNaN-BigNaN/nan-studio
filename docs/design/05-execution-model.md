# 05 · 统一执行模型（FlowIR 与 Work 解释器）

> 依赖：[01](01-kernel-and-events.md)、[03](03-persistence-and-recovery.md)。agent 执行器的会话与引擎见 [06](06-agent-run-and-engines.md)。
> 范围：工作流在所有阶段（R0 线性、R3 Lite Flow、R4 Blueprint）的统一表示和运行语义。各阶段只是逐步开放能力，状态与事件结构不会出现破坏性变更。
> **编写面**（Lite/Blueprint 源格式、画布侧车、与 IR 切分）见 [20](20-blueprint-and-flow-authoring.md)；编辑器坐标 / Stage 几何 **不进** FlowIR。

---

## 1. 总体结构

```text
编写格式（三种）                       编译                         运行
───────────────                    ──────────                 ─────────────────
linear     几步串行 + 人工验收    ─┐
lite       节点 + 并行 + contextFrom ─┼─→  compile(source, profile, env)  ─→  FlowIR  ─→  Work 聚合
blueprint  执行线 + 数据线 + 变量  ─┘     core 纯函数，返回 IR 或诊断             冻结进 work.created
```

- **FlowIR** 是唯一的运行时表示。三种编写格式只是写法不同，以及编译检查的严格程度（profile）不同。
- **Work 聚合**是唯一的解释器，只认识 FlowIR。
- **编辑器专属信息不进 IR**：画布坐标、连线样式、Stage 几何进 `flows/<id>.canvas.json`（20）；节点上只保留 `stageId` 标签；源里可有无几何的 `stages[]` 名册。

### 1.1 三种编写格式

| 格式 | 是什么 | 能力 | 开放时间 |
|---|---|---|---|
| **linear** | 几步串行，每步是「Agent + 提示词」或「人工验收」 | 顺序执行；人工验收可以打回到前面任意一步 | R0（R0 用模拟执行器代替 Agent） |
| **lite** | 助理可以动态拼装的轻量流程 | 再加上 sys-op 步骤、并行、`contextFrom` 选择上下文、交付节点 | R3 |
| **blueprint** | 对标 UE 蓝图的重度流程 | 再加上条件分支、条件回跳（`maxLoops`）、黑板变量与文件、强类型引脚、Stage | R4 |

---

## 2. FlowIR

```ts
// packages/protocol/src/flow/ir.ts
export type NodeKind = 'start' | 'end' | 'task' | 'gate' | 'branch' | 'fork' | 'join';

export interface FlowIR {
  readonly irVersion: number;
  readonly profile: 'linear' | 'lite' | 'blueprint';
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
  readonly blackboard: BlackboardSchema;        // linear 为空
  readonly inputSchema?: InputSchema;           // blueprint 必填
}

export interface FlowNode {
  readonly id: NodeId;
  readonly kind: NodeKind;
  readonly name: string;
  readonly stageId?: string;

  // ── task ──
  readonly executor?: ExecutorSpec;
  readonly delivery?: boolean;                  // 交付节点 = 带此标记的 task，仅影响展示
  readonly inputs?: Readonly<Record<string, BindingRef>>;
  readonly writes?: readonly WriteDecl[];
  readonly onInterrupt?: 'fail' | 'resume' | 'rerun';
  readonly session?: SessionSpec;               // 仅 agent 执行器；见 06 §3
  readonly workspace?: WorkspaceId;             // 默认取 Work 的工作区；见 07
  readonly autoMount?: boolean;                 // 工作区未挂载 worktree 时自动挂载；见 07 §5.2
  readonly locks?: readonly string[];           // 资源锁：requiredLocks ∪ 规则匹配结果，编译期算出；见 07 §4.3

  // ── gate ──
  readonly gate?: { readonly form: 'report' | 'diff' | 'both' | 'plain' };

  // ── branch ──
  readonly condition?: ExprAst;                 // 出口由求值结果选择：bool → 'true'/'false'，枚举 → 枚举值

  // ── fork ──
  readonly failFast?: boolean;                  // 默认 false
  readonly branchWorkspaces?: readonly WorkspaceId[];   // 有 ≥ 2 条分支涉及的工作区，编译期算出；见 07 §6
}

export type ExecutorSpec =
  | { readonly kind: 'simulated' }                                         // R0
  | { readonly kind: 'agent'; readonly agentRef: AgentRef; readonly prompt: PromptSpec;
      readonly overrides?: AgentOverrides }                                // R1+；覆写范围见 10 §8
  | { readonly kind: 'sys_op'; readonly op: string; readonly args: Readonly<Record<string, BindingRef | JsonValue>> };  // R3+

/** 只允许覆写按轮生效的三项；engine 与人设不可覆写（10 §8） */
export interface AgentOverrides {
  readonly model?: string;                                                 // 允许 @假名，编译期解析
  readonly permission?: PermissionPolicy;
  readonly timeouts?: { readonly idleSec?: number; readonly hardSec?: number | null };
}

export interface SessionSpec {
  readonly firstRun?: 'new' | { readonly continueFrom: NodeId };   // 默认 'new'
  readonly onRestart?: 'continue' | 'new';                         // 默认 'continue'
}

export interface FlowEdge {
  readonly id: EdgeId;
  readonly from: NodeId;
  readonly to: NodeId;
  readonly exit?: string;                       // branch 的出口名；gate 的前进边为 'approve'
  readonly back?: BackEdge;
}

export interface BackEdge {
  readonly kind: 'reject' | 'loop';             // reject：gate 上由人选择；loop：branch 上由表达式选择
  readonly maxLoops?: number;                   // loop 必填（正整数）；reject 不限次数
  readonly resetCandidates: readonly NodeId[];  // 编译期算出，见 §6.2
}
```

### 2.1 节点类型

| 类型 | 运行行为 | 产生 Effect |
|---|---|---|
| `start` / `end` | 控制节点，瞬间完成 | 无 |
| `task` | 交给执行器运行，等待执行器回送结果 | `run_node` |
| `gate` | 挂起，等人批准或打回 | 无 |
| `branch` | 在 core 内对黑板求值条件表达式，瞬间完成，并记录选中的出口 | 无 |
| `fork` | 瞬间完成，所有出边同时生效 | 无 |
| `join` | 等对应 `fork` 的全部分支都到达后完成：没有并行子租约时瞬间完成；有子租约时异步合回父 worktree，等结果再完成（07 §6） | 有子租约时为 `merge_children` |

---

## 3. 绑定引用与表达式

### 3.1 引用命名空间

```ts
export type BindingRef = string;   // 编译期解析并校验，运行时由 core 求值
```

| 引用 | 含义 | linear | lite | blueprint |
|---|---|---|---|---|
| `input.<k>` | 启动参数，冻结后不可修改 | ✓ | ✓ | ✓ |
| `nodes.<id>.output` / `.summary` / `.text` / `.artifacts` | 前序节点最近一次有效产出 | 隐式 | ✓（`contextFrom` 编译成它） | ✓ |
| `vars.<name>` | 黑板变量 | | | ✓ |
| `files.<name>` / `files.<name>.head.<field>` | 黑板文件 / 文件 YAML 头中的字段 | | | ✓ |
| `gates.lastFeedback` / `gates.lastApproval` | 最近一次打回意见 / 批准附言 | ✓ | ✓ | ✓ |

引用名后面加 `?`（例如 `nodes.x.summary?`）表示可选：值不存在时得到 `null`，而不是报错。当被引用的节点位于一个可能没走到的分支上时，必须加 `?`。

### 3.2 表达式（`branch.condition`）

```ts
export type ExprAst =
  | { readonly lit: string | number | boolean | null }
  | { readonly ref: BindingRef }
  | { readonly op: 'not'; readonly arg: ExprAst }
  | { readonly op: 'and' | 'or'; readonly args: readonly ExprAst[] }
  | { readonly op: 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge'; readonly left: ExprAst; readonly right: ExprAst }
  | { readonly op: 'in'; readonly item: ExprAst; readonly list: readonly ExprAst[] }
  | { readonly op: 'exists'; readonly ref: BindingRef };
```

- 编辑器里可以写成文本，例如 `files.verdict.head.is_bug == false && vars.retries < 3`，由 core 中的纯函数解析成 AST。
- 不使用 `eval`，不支持函数调用，也没有任何副作用。
- 编译期根据黑板 schema 检查类型。

---

## 4. 运行时状态

```ts
// packages/protocol/src/work/state.ts
export interface WorkState {
  readonly id: WorkId;
  readonly title: string;
  readonly goal: string;
  readonly plan: FlowIR;
  readonly planSource: PlanSource;               // 来自哪个模板及其版本，或临时编写
  readonly status: WorkStatus;                   // 推导值，见 §5.3
  readonly nodes: Readonly<Record<NodeId, NodeState>>;
  readonly loopCounters: Readonly<Record<EdgeId, number>>;
  readonly haltedForks: readonly NodeId[];       // 因 failFast 暂停的并行块
  readonly blackboard: BlackboardState;          // 见 §8
  readonly input: Readonly<Record<string, JsonValue>>;
  readonly workspaces: Readonly<Record<WorkspaceId, { readonly leaseId: LeaseId | null; readonly cwd: string }>>;   // 07 §4.2
  readonly heldLocks: readonly LockBucketId[];
  readonly lastSeq: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly endedAtMs?: number;
}

export type WorkStatus = 'draft' | 'running' | 'awaiting_approval' | 'failed' | 'completed' | 'cancelled';
```

### 4.1 节点状态

```ts
interface NodeBase {
  readonly id: NodeId;
  readonly attempt: number;                      // 已启动的次数
  readonly history: readonly AttemptRecord[];    // 只追加
  readonly stale: boolean;                       // 上游被单步重跑过、输入可能已变化（§7.2）
}

export type NodeState =
  | (NodeBase & { readonly status: 'pending' })
  | (NodeBase & { readonly status: 'queued'; readonly since: number; readonly waitingFor: readonly WaitReason[] })   // 等待锁或租约，见 07 §4.2
  | (NodeBase & { readonly status: 'running'; readonly turnId: TurnId; readonly runId: RunId | null; readonly startedAtMs: number })
  | (NodeBase & { readonly status: 'awaiting'; readonly startedAtMs: number; readonly context: GateContext })
  | (NodeBase & { readonly status: 'completed'; readonly exit?: string; readonly output?: NodeOutput })
  | (NodeBase & { readonly status: 'failed'; readonly turnId: TurnId | null; readonly runId: RunId | null; readonly error: StudioError })
  | (NodeBase & { readonly status: 'cancelled' });

export interface NodeOutput {
  readonly summary?: string;
  readonly logRef?: LogRef;
  readonly artifacts?: readonly BlobRef[];
}

export interface AttemptRecord {
  readonly attempt: number;
  readonly turnId: TurnId | null;                // gate 为 null
  readonly runId: RunId | null;                  // 实际承载的 Run；非 agent 执行器为 null
  readonly startedAtMs: number;
  readonly endedAtMs: number;
  readonly result: 'completed' | 'failed' | 'rejected' | 'aborted' | 'reset' | 'cancelled';
  readonly cause: StartCause;
  readonly output?: NodeOutput;
  readonly error?: StudioError;
  readonly comment?: string;
  readonly rejection?: { readonly reason: string; readonly targetNodeId: NodeId };
}

export type StartCause = 'initial' | 'retry' | 'reject' | 'loop' | 'rerun' | 'recovered';
```

`attempt` 表示「这个节点总共被启动过几次」。被重置的节点回到 `pending`，下次启动时 `attempt` 继续加 1，不清零。

**执行标识**：task 每次启动都分配新的 `turnId`，执行器回送的结果必须携带它，与节点当前的 `turnId` 不一致时按过期处理（01 §4.2）。agent 执行器的 `runId` 是「目标会话」，由 06 §3.2 的规则在启动时确定；实际承载的 Run 可能因退回新开而不同，以结果 Signal 带回的 `runId` 为准写入历史。非 agent 执行器的 `runId` 为 `null`。

---

## 5. 推进规则

### 5.1 就绪判定（纯函数）

节点 `n` **就绪**的条件：`n` 处于 `pending`，不在任何被暂停的并行块（`haltedForks`）内，并且满足下面之一：

- `n` 是 `start`，且 Work 刚被启动；
- `n` 不是 `join`：至少有一条**前向**入边 `e`，它的源节点已完成，且源节点选中的出口包含 `e`；
- `n` 是 `join`：它对应的 `fork` 的每条分支都通过各自唯一的入边到达了它。

「选中的出口包含 `e`」的判定规则：

| 源节点类型 | 判定 |
|---|---|
| `branch` | `e.exit` 等于记录下来的出口 |
| `gate` | 只认 `approve` 边 |
| 其他 | 所有前向出边都算 |

### 5.2 每次 `decide` 的收尾

每次 `decide` 处理完输入之后，都会循环执行：

```text
找出所有就绪节点 → 依次启动：
  控制节点（start / branch / fork / join / end）→ 立即完成，然后再找下一批就绪节点
                                               （有并行子租约的 join 例外：node.started → react 产生 merge_children）
  task  → 前置条件（锁、租约）未满足 → node.queued → react 产生 lock_request / mount_lease（07 §4.2）
        → 已满足 → node.started（新 turnId、目标 runId）→ react 产生 request_turn（agent）或 run_node（其他执行器）
  gate  → node.started + node.awaiting
直到没有新的就绪节点；如果 end 已完成且没有活跃节点 → work.completed
```

所有状态推进都发生在 `decide` 内部；`react` 只负责产出 Effect。

### 5.3 Work 状态推导（在 `evolve` 中计算）

```text
draft / completed / cancelled → 由对应的 work.* 事件直接决定
否则按优先级：
  有 failed 节点            → failed
  有 awaiting 节点          → awaiting_approval
  有 running 或 queued 节点  → running
```

一个 Work 里可能同时有多个活跃节点（并行分支）。界面通过 `nodes` 展示全部细节，`status` 只用来做列表分组和提醒。

---

## 6. 回跳：打回与循环

### 6.1 统一语义

人工打回（gate 上的 reject 边）和条件循环（branch 上的 loop 边），都是「**沿回跳边 S → T 走一次**」，处理方式完全相同：

```text
1. loopCounters[edge] + 1
   loop 类型且超过 maxLoops → 不走这条边；S 判为失败（LOOP_LIMIT_EXCEEDED），结束
2. reset = edge.resetCandidates 中当前状态不是 pending 的节点（包括 S，不包括 T）
   这些节点回到 pending，并追加一条历史记录（S 的结果记为 rejected 或 completed，其余记为 reset）
3. 写入作废：T 以及 reset 中所有节点写过的黑板值、产出全部作废（§8.2）
4. 两端都在 reset ∪ {T} 中的回跳边，计数清零（嵌套循环重新计数）
5. 启动 T：attempt + 1，cause = 'reject' | 'loop'
```

产生的事件：`flow.rewound{ edgeId, kind, count, resetNodeIds, reason?, by }`，紧接着是 T 的 `node.started`。

- **打回**：gate 不会产生 `node.completed`，它的历史里记一条 `rejected`（附带意见和目标）。
- **循环**：branch 先正常完成（记录选中的出口），然后产生 `flow.rewound`。

### 6.2 编译期规则与重置候选集

| 规则 | 说明 |
|---|---|
| **支配** | T 必须支配 S，也就是从 `start` 出发、只走前向边时，到 S 的每条路径都经过 T |
| **同作用域** | S 和 T 位于同一个作用域：要么同在某个 fork 的同一条分支里，要么都在所有并行块之外 |
| **reject 边** | 只能从 gate 出发，指向它前面的节点（linear 中只能指向 task） |
| **loop 边** | 只能从 branch 出发，必须声明 `maxLoops ≥ 1` |

**重置候选集** `resetCandidates`：从 T 出发、只走前向边、并且不离开 S 和 T 所在作用域时，能到达的全部节点（不含 T）。

- 作用域的边界：分支内以对应的 `join` 为边界（`join` 不含在内）；顶层以 `end` 为边界。
- 运行时只重置候选集中**当前状态不是 pending** 的节点。因为图是结构化的，这些节点正好就是「从 T 开始到现在实际执行过的节点」。

### 6.3 默认打回目标

`node.reject` 没有指定目标时，选择该 gate 所有 reject 边里**离它最近的那个 task**。linear 格式在编译时，会为每个 gate 生成指向它前面每一个 task 的 reject 边。

---

## 7. 重试与重跑

### 7.1 重试（`node.retry`）

- 只能对处于 `failed` 的节点使用。
- 节点重新启动：attempt + 1，cause = `retry`。
- 如果该节点所在的并行块因为 failFast 被暂停，同时解除暂停，之后由就绪判定自然恢复其他分支（§9）。
- `branch` 节点的重试：重新求值条件表达式。这一步通常配合人工改黑板（§8.4）使用，用来跳出 `LOOP_LIMIT_EXCEEDED`。

### 7.2 重跑（`node.rerun`，R3 起开放）

只能在**没有任何节点处于 running** 时使用，也就是 Work 停在等待拍板或失败的状态下。

| 模式 | 行为 |
|---|---|
| `cascade`（默认） | 等同于一次手动回跳：目标节点 X 下游所有不是 pending 的节点都重置，写入作废，然后启动 X。这里的下游可以跨越作用域 |
| `single_step` | 只重新启动 X（attempt + 1，cause = `rerun`）。下游已完成的节点保持不动，但标记 `stale = true`。X 的新写入会覆盖旧值 |

---

## 8. 黑板

### 8.1 组成

```ts
export interface BlackboardState {
  readonly writes: readonly BlackboardWrite[];   // 写入日志，只追加
}

export interface BlackboardWrite {
  readonly seq: number;                          // 产生这次写入的事件 seq
  readonly name: string;                         // 'vars.x' | 'files.y'
  readonly value: JsonValue | FileVersionRef;
  readonly by: { readonly nodeId: NodeId; readonly attempt: number } | 'human';
  readonly voided: boolean;
}

export interface FileVersionRef {
  readonly path: string;                         // works/<workId>/pool/<name>/<nodeId>@<attempt>.md
  readonly sha256: string;
  readonly head?: Readonly<Record<string, JsonValue>>;   // runtime 解析好的 YAML 头
}
```

**当前值**：某个名字最后一条 `voided = false` 的写入；不存在时取 schema 里声明的默认值。

### 8.2 写入与作废

- **写入时机**：只在 task 完成时发生，写入内容由执行器在结果里交回，写进 `node.completed.writes`。人工写入走 `blackboard.patched`。
- **作废**：`flow.rewound`，以及 `cascade` 重跑时，相关节点的写入在 `evolve` 中被标记为作废。**回滚就是一次纯折叠**，没有任何额外的回滚逻辑。
- 节点产出（`nodes.<id>.output`）用同样的规则：取该节点最近一次未作废的完成记录。

### 8.3 文件版本

- runtime 把每次文件写入保存成**不可变**的版本文件：`<runtime>/works/<workId>/pool/<name>/<nodeId>@<attempt>.md`。
- 重置只会让引用回到旧版本，磁盘上不删除任何文件，历次产出都可以回看。
- YAML 头由 runtime 按 schema 校验。校验不通过时，先把字段错误回发给原会话自修 1–2 次，仍不通过则节点失败。校验通过后，头部内容随 `FileVersionRef.head` 写进事件，因此 core 求值 `files.x.head.y` 时不需要读磁盘。

### 8.4 人工改黑板（GM）

- 指令 `blackboard.patch{ name, value, note? }`，只在 Work 停在等待拍板或失败时允许（R4 开放）。
- 产生的事件：`blackboard.patched`，写入方为 `human`。
- 人工写入**不会**被回跳作废，除非之后被节点的新写入覆盖。

---

## 9. 并行

| 情况 | 行为 |
|---|---|
| 一条分支失败，`failFast = false`（默认） | 其他分支继续执行；`join` 不会就绪；Work 状态为 `failed`，直到失败节点被重试成功 |
| 一条分支失败，`failFast = true` | 该并行块被暂停（`haltedForks += fork`）；块内其他正在执行的节点被中止，回到 `pending`，历史记为 `aborted`，并产生 `abort_turn`。之后对失败节点执行重试会解除暂停，被中止的节点由就绪判定重新启动 |
| 分支内有 gate | 允许。Work 状态按 §5.3 的优先级推导 |
| 取消 Work | 所有活跃节点变为 `cancelled`，对每个正在运行的 turnId 产生 `abort_turn` |

---

## 10. 执行器输入

task 启动时，core 把 `inputs` 里的每个绑定**解析成引用**，放进 `run_node` Effect：

```ts
export type ResolvedInput =
  | { readonly kind: 'value'; readonly value: JsonValue }
  | { readonly kind: 'output'; readonly nodeId: NodeId; readonly summary?: string; readonly logRef?: LogRef;
      readonly artifacts?: readonly BlobRef[] }
  | { readonly kind: 'file'; readonly ref: FileVersionRef }
  | { readonly kind: 'blob'; readonly attachments: readonly Attachment[] }   // 图片等附件，见 06 §5
  | { readonly kind: 'missing' };                // 可选引用没有值

/** 展示用名字不进内容寻址的身份；03 §2.1 的 BlobRef 不变 */
export interface Attachment {
  readonly blob: BlobRef;
  readonly name?: string;
}

export interface RunNodeInput {
  readonly work: { readonly id: WorkId; readonly title: string; readonly goal: string };
  readonly node: { readonly id: NodeId; readonly name: string; readonly attempt: number; readonly cause: StartCause;
                   readonly turnId: TurnId };
  readonly executor: ExecutorSpec;
  readonly inputs: Readonly<Record<string, ResolvedInput>>;
  readonly feedback: readonly { readonly reason: string; readonly atMs: number }[];   // 所有以本节点为目标的打回意见
}
```

展开全文（读取日志、读文件）和拼装提示词都由 runtime 完成。core 不接触大块文本。

linear 格式没有显式的 `inputs`。编译时会给每个 task 生成一个隐式输入 `previous`，指向前一个 task 的产出。

前面的 task 默认再带一个隐式输入 `attachments`，绑定 `input.attachments`（`work.create` 时由 `--attach` 上传得到，见 [11 §6](11-cli-surface.md)）。人工拍板处的图片、或某个节点自己的截图，用显式 `inputs` 绑定同一个引用即可——`input.attachments` 是冻结值，不会随执行变化。

---

## 11. 编译器

```ts
// packages/core/src/flow/compile.ts
export function compile(
  source: FlowSource,
  profile: 'linear' | 'lite' | 'blueprint',
  env: CompileEnv,                               // 数据：已知的 Agent、sys-op 清单、schema 等，由 runtime 准备
): Result<FlowIR, readonly Diagnostic[]>;

export interface Diagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;                         // 如 'BACK_EDGE_SCOPE'、'PIN_TYPE_MISMATCH'
  readonly message: string;
  readonly at?: { readonly nodeId?: NodeId; readonly edgeId?: EdgeId; readonly pin?: string };
}
```

| 检查项 | linear | lite | blueprint |
|---|---|---|---|
| 只有一个 `start`，`end` 可达，没有不可达节点（不可达为 warning） | ✓ | ✓ | ✓ |
| fork / join 成对、正确嵌套；每条分支只有一条边进入 join；分支不能直接连到 `end` | — | ✓ | ✓ |
| 回跳边：支配关系、同作用域、reject 只从 gate 出发、loop 只从 branch 出发且有 `maxLoops` | ✓（只有 reject） | ✓（只有 reject） | ✓ |
| 引用只能指向支配自己的前序节点；可能取不到值的引用必须加 `?` | ✓ | ✓ | ✓ |
| 黑板变量和引脚预先声明、类型兼容 | — | — | ✓ |
| 同一个并行块里，不同分支不能写同一个名字 | — | ✓ | ✓ |
| branch 表达式类型正确、出口覆盖完整 | — | — | ✓ |
| 引用的 Agent、sys-op、schema 都存在 | — | ✓ | ✓ |
| `overrides` 只含 `model` / `permission` / `timeouts`；`engine`、人设等键报 `OVERRIDE_NOT_ALLOWED`（10 §8） | — | ✓ | ✓ |
| `continueFrom` 指向支配本节点的前序 task；可能并发的两个 task 不能解析到同一会话（`SESSION_CONCURRENT_CONTINUE`，06 §3.4） | ✓ | ✓ | ✓ |
| Agent 的权限配置在其引擎能力范围内（`PERMISSION_UNSUPPORTED`，06 §6.2） | ✓ | ✓ | ✓ |
| 绑定了附件、但本节点 Agent 的引擎 `images = 'none'`（`IMAGES_UNSUPPORTED`，06 §5） | — | ✓ | ✓ |

**编译发生在哪里**：`compile` 是 core 中的纯函数，但它需要的 `CompileEnv` 是一份数据快照，由 runtime 实现 `CompileEnvReader` 端口（01 §8）从当前的 `ConfigSnapshot` 填充（[10 §5.1](10-configuration-and-agents.md)）：已解析的 Agent 定义（含 `status: 'invalid'` 的项）、各引擎能力、工作区配置、`configGeneration`；编译期不读文件、不查时钟。所以 engine 在把 `work.create` 交给 `decide` 之前，先做一步**命令预处理**：调 `CompileEnvReader.getCompileEnv` 加载 env → 调用 `compile` → 失败就直接返回诊断信息 → 成功就把 `{ ...command, plan }` 交给 `decide`。`decide` 只对 IR 做轻量的结构自检。

---

## 12. 指令与事件总表

### 12.1 指令

| 指令 | 开放时间 | 说明 |
|---|---|---|
| `work.create{ title, goal, source, input }` | R0 | `source`：`{ kind: 'linear', steps }` / `{ kind: 'lite', ... }` / `{ kind: 'blueprint', ... }` / `{ kind: 'template', ref, version? }`；`input` 里可以有 `attachments`（附件，见 [11 §6](11-cli-surface.md)） |
| `work.start` | R0 | |
| `node.approve{ nodeId, attempt, comment? }` | R0 | |
| `node.reject{ nodeId, attempt, reason, targetNodeId? }` | R0 | |
| `node.retry{ nodeId, attempt }` | R0 | |
| `work.cancel{ reason? }` | R0 | 不带版本 |
| `node.rerun{ nodeId, attempt, mode }` | R3 | |
| `blackboard.patch{ name, value, seenSeq, note? }` | R4 | |

`attempt` / `seenSeq` 是发起人看到的版本：`attempt` 与节点当前 attempt 不一致、或 `seenSeq` 不等于 Work 的 `lastSeq` 时，拒绝并返回 `STALE_VIEW`（详见 [09 §6](09-gateway-protocol.md)）。R0 的 CLI 也遵守这一规则。

### 12.2 事件

| 事件 | 载荷要点 |
|---|---|
| `work.created` | `title, goal, plan, planSource, input, definitions`（`definitions` = 冻结的 Agent 定义与 `configGeneration`，见 [10 §9](10-configuration-and-agents.md)） |
| `work.started` | — |
| `node.started` | `nodeId, attempt, cause`；task 另有 `turnId, runId \| null, session?: { mode: 'new' \| 'continue', reason? }`（06 §3.2） |
| `node.queued` | `nodeId, waitingFor`（07 §4.2） |
| `node.awaiting` | `nodeId, attempt, context` |
| `node.completed` | `nodeId, attempt, by: 'runner' \| 'human' \| 'engine', turnId?, runId?, exit?, output?, writes?, comment?` |
| `node.failed` | `nodeId, turnId \| null, runId \| null, attempt, error, logRef?` |
| `node.aborted` | `nodeId, attempt, reason: 'fail_fast'` |
| `node.resumed` | `nodeId, turnId, runId`（R1，见 03 §6.3；turnId 不变） |
| `flow.rewound` | `edgeId \| null（手动 cascade 时为 null）, kind: 'reject' \| 'loop' \| 'rerun', count, sourceNodeId, targetNodeId, resetNodeIds, reason?, by` |
| `fork.halted` / `fork.resumed` | `forkId` |
| `blackboard.patched` | `name, value, note?` |
| `lock.granted` / `lock.released` | `bucket, reason?`（07 §4.2） |
| `workspace.bound` / `workspace.unbound` | `workspaceId, leaseId?, cwd?`（07 §5.2） |
| `work.completed` | — |
| `work.cancelled` | `reason?, cancelledNodeIds, abortedTurnIds` |

### 12.3 Effect

| Effect | 产生时机 |
|---|---|
| `request_turn{ workId, nodeId, turnId, attempt, target: { runId, mode }, open?, agent, input: RunNodeInput }` | `executor.kind = 'agent'` 的 task 的 `node.started`（任何 cause），投递给 Run 聚合（06 §4.5） |
| `run_node{ workId, nodeId, turnId, attempt, input: RunNodeInput }` | 其他执行器（`simulated` / `sys_op`）的 task 的 `node.started`，交给 `NodeRunner` |
| `abort_turn{ turnId, runId \| null, reason }` | `work.cancelled`、`node.aborted` |
| `resume_run{ workId, nodeId, runId, turnId }` | `node.resumed` |
| `close_run{ runId }` | `work.completed` / `work.cancelled`：对历史中出现过的每个 runId 各一条 |
| `lock_request{ bucket, owner, capacity }` / `lock_release{ bucket, owner }` | `node.queued` / 连续执行段结束、节点离开 running（07 §4.2） |
| `mount_lease{ workspaceId, parent? }` | `autoMount` 节点排队，或并行分支需要子租约（07 §5.2、§6） |
| `merge_children{ forkId, childLeaseIds, turnId }` | 有子租约的 `join` 的 `node.started`（07 §6） |

执行结果统一以 Signal `node.outcome_reported{ nodeId, turnId, runId \| null, outcome }` 回送。

---

## 13. 阶段开放表

| 能力 | R0 | R3 | R4 |
|---|---|---|---|
| 节点类型 | start / end / task / gate | + fork / join，task 支持 sys_op 和交付标记 | + branch |
| 回跳 | reject | reject | + loop |
| 执行器 | simulated | + agent（R1 起）/ sys_op | 同左 |
| 会话续接（`session`） | — | `firstRun` / `onRestart`（R1 起，随 agent 执行器开放） | 同左 |
| 工作区（`workspace` / `locks` / `autoMount`） | — | serial、资源锁（R1 起）；`autoMount` 与异步 `join`（R2 起） | 同左 |
| 输入绑定 | 隐式 `previous` | + `nodes.*`（contextFrom）、`input.*` | + `vars.*` / `files.*` |
| 黑板 | 空 | 空 | vars / files / 人工改写 |
| 重跑 | — | cascade / single_step | 同左 |
| 编译 profile | linear | + lite | + blueprint |

**状态结构和事件结构从 R0 开始就是完整的。** 后续阶段只是放开更多取值和编译规则。

---

## 14. 测试要点

- **编译器**：每条规则都配正反例（例如支配关系、同作用域、fork/join 配对、类型不匹配），断言诊断码和定位。
- **就绪判定**：表驱动测试，覆盖顺序、分支、汇合、暂停的并行块。
- **回跳**：嵌套循环的计数清零；超过 `maxLoops` 判失败；重置集合只包含非 pending 节点；写入作废之后黑板回落到正确的值。
- **并行**：failFast 的暂停与恢复；默认模式下一支失败、另一支继续。
- **回放一致性**：对随机生成的合法 IR 和随机指令序列，`fold(事件)` 都要与 engine 中的状态深等价。

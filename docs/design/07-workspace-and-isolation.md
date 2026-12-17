# 07 · 工作区、隔离与合回

> 依赖：[01](01-kernel-and-events.md)、[03](03-persistence-and-recovery.md)、[05](05-execution-model.md)、[06](06-agent-run-and-engines.md)。
> 范围：工作区建模、四种隔离策略、锁调度、Lease 聚合与 Worktree 生命周期、并行子 worktree、合回、Git 执行、恢复与孤儿清理。
> 落地：R1 交付 `direct` / `serial`、资源锁、锁调度器；R2 交付 `worktree` / `shadow`、dirty-carry、合回、并行子 worktree、孤儿清理。Diff 的两段式查询见 [16](16-review-and-web.md)（`baseCommit` 为默认对比点）。
> 补充（R4/R5）：Case 级隔离开关 `canvas.isolation`（默认 `parallel` + 绿/黄/红锁闩）及远端 `FederatedWorkspace` 见 [research/work-canvas-and-case-tree.md](../research/work-canvas-and-case-tree.md) 与 [22](22-hub-federation-and-remote-workspace.md)。

---

## 1. 来自 nan-dsh-plugin 的已验证事实

参考：`src/host/workspace/{isolation,landing-queue,landing-helpers,resource-lock,shadow-overlay,workspace-store}.ts`、`git.ts`、`git-ops/*`、`cases/case-worktree*.ts`、`cases/worktree-dirty-carry.ts`、`work/step-executor.ts`、`work/work-manager.ts`。

| 事实 | 对设计的影响 |
|---|---|
| 4 种隔离策略：`direct`、`serial`、`worktree`、`multi_repo_hybrid`（选中子仓拉 worktree，其余用 Junction/Symlink 拼成影子根目录） | 沿用；`multi_repo_hybrid` 改名 `shadow` |
| 未登记工作区默认 `serial`；`worktree` 槽位默认不限，`shadow` 默认 2 | 沿用 |
| 父仓为 worktree 时子仓强制 symlink；子仓探测缓存 60 秒，跳过 `.nan-worktrees` | core 不变量 |
| 串行锁只在一个连续执行段内持有，Work 停在 gate、失败或结束即释放 | §4.2 |
| Worktree 从不隐式拉起；挂载后在审查、失败期间保留并占用槽位 | §5 |
| 目录 `<仓库父目录>/.nan-worktrees/<wsSlug>/<ownerId>`，可配 `worktree.baseDir`（§2.1），禁止放在仓库内；分支 `nan/<ownerId>`，多仓为 `nan/<ownerId>/<子仓>` | §5.2 |
| 拉起后复制 `worktreeCopyPaths`、执行 `worktreeInitCommand`，失败回滚 | §5.2 |
| dirty-carry 默认 `move`：`diff --binary HEAD` 应用到 worktree（失败退 `--3way`）+ 复制未跟踪文件；主仓 `stash push -u` 作备份，全部成功后丢弃，失败则 `stash pop` 回滚 | §5.3 |
| 并行子 worktree：父 worktree 先快照提交，再从父 HEAD 拉子 worktree；汇合前依次 `merge --no-edit` 回父 | §6 |
| 合回流水线：快照 → 仓库级合回锁（内存 FIFO + `.git/nan-landing.lock`，等待 15 秒，30 分钟或进程已死视为陈旧）→ worktree 内追平目标 → verify → 落到目标（三条路径）→ `finally` 释放锁 | §7 |
| 合回默认 `merge_local` + `squash`、`autoResolveConflict = true`、`deleteBranchAfterMerge = true`；提交信息 `nan(<ownerId>): <title>`，截断 120 字 | §7 |
| 插件有两套合回语义（流水线 / Case 显式合并），冲突标记检测也不一致 | 只保留流水线一套；冲突标记统一为三者同时出现 |
| 资源锁：内存 FIFO，容量默认 1，按 `patterns` 对步骤文本做小写子串匹配，步骤开始前抢锁，无超时 | §4.3 |
| Git：两套调用栈，没有 `index.lock` 处理、没有按仓库串行，同步路径吞 stderr | §8 统一并补齐 |
| 合回队列不持久化；没有孤儿 worktree 扫描 | §9 |

---

## 2. 建模

### 2.1 Workspace（配置）

存放在 `config/workspaces.json`，不做事件溯源（D19）。文件外壳（`schemaVersion`、校验诊断、迁移）见 [10 §3.3](10-configuration-and-agents.md)。Work 启动时把用到的工作区配置冻结进 `work.created`。

```ts
// packages/protocol/src/workspace/config.ts
export interface WorkspaceConfig {
  readonly id: WorkspaceId;
  readonly rootPath: string;
  readonly title: string;
  readonly configMode: 'repo' | 'external';          // 见 03 §2
  readonly isolation: IsolationStrategy;             // 默认 'serial'
  readonly worktree?: {
    readonly baseDir?: string;                       // 默认 <rootPath 父目录>/.nan-worktrees/<wsSlug>
    readonly branchPrefix?: string;                  // 默认 'nan/'
    readonly defaultBaseBranch?: string;             // 默认取主仓当前分支
    readonly copyPaths?: readonly string[];
    readonly initCommand?: string;
    readonly maxSlots?: number;                      // worktree 默认 0（不限）；shadow 默认 2
    readonly carry?: 'move' | 'copy' | 'none';       // 默认 'move'
  };
  readonly landing?: {
    readonly mode?: 'merge_local' | 'push_branch' | 'keep_branch';   // 默认 'merge_local'
    readonly style?: 'squash' | 'no_ff' | 'ff_only';                  // 默认 'squash'
    readonly verifyCommand?: string;
    readonly autoResolveConflict?: boolean;                           // 默认 true
    readonly deleteBranchAfterMerge?: boolean;                        // 默认 true
  };
  readonly resourceLocks?: readonly ResourceLockRule[];
  readonly multiRepo?: {
    readonly autoDiscover?: boolean;                 // 默认 true
    readonly subRepos?: readonly string[];           // 手动补充的子仓相对路径
    readonly worktreeSubRepos?: readonly string[];   // shadow 策略下拉 worktree 的子仓；其余 symlink
  };
}

export type IsolationStrategy = 'direct' | 'serial' | 'worktree' | 'shadow';

export interface ResourceLockRule {
  readonly id: string;                               // 例如 'unity'
  readonly capacity?: number;                        // 默认 1
  readonly patterns?: readonly string[];             // 默认 [id]；小写子串匹配
}
```

### 2.2 Topology（运行期探测）

```ts
export interface WorkspaceTopology {
  readonly kind: 'single_git' | 'root_with_subrepos' | 'multi_repo' | 'non_git';
  readonly repos: readonly { readonly relPath: string; readonly kind: 'git' | 'submodule'; readonly branch?: string }[];
}
```

- 单仓统一为 `repos = [{ relPath: '.' }]`，下游不做单仓 / 多仓特判。
- runtime 探测，缓存 60 秒，可手动刷新；不写回配置文件。
- **core 不变量**：父仓为 worktree 时子仓不能再是 worktree；`worktree` 策略要求 `single_git`；`shadow` 要求存在子仓。违反时配置诊断报错。
- **shadow 能力探测**：配置为 `shadow` 时，runtime 调 `env.probeSymlink` 检查 worktree 根目录能否创建文件软链；不能则配置报错，提示开启开发者模式（shadow 不允许把文件退化为复制，见 08 §8.1）。

### 2.3 三类运行期实体

| 实体 | 存储 | 职责 |
|---|---|---|
| **LockScheduler**（`locks:<workspaceId>`） | 只广播，不持久化（D12） | 所有 FIFO 信号量：`serial` / `slot` / `landing` / `resource` |
| **Lease 聚合**（`lease:<id>`） | 事件溯源 | 一个隔离目录（worktree 或 shadow）的完整生命周期：挂载、同步、合回、释放 |
| **Work / Run 上的工作区绑定** | 随所属聚合 | 某个工作区当前用哪个目录、持有哪些锁 |

`direct` 和 `serial` 不建 Lease：前者没有状态，后者只是一把锁。

---

## 3. 四种隔离策略

| 策略 | 锁 | 目录（`effectiveCwd`） | 适用场景 |
|---|---|---|---|
| `direct` | 无 | 主目录 | 调研、读代码、无写冲突 |
| `serial`（默认） | `serial:<ws>`，容量 1，持有到连续执行段结束 | 主目录 | 不适合建 worktree 的仓 |
| `worktree` | 挂载时占 `slot:<ws>`，释放时归还 | 独立 worktree | 单仓并发改代码 |
| `shadow` | 同上 | 影子根目录：选中子仓指向各自 worktree，其余 Junction/Symlink 回主仓 | 大型多子仓工程 |

`worktree` / `shadow` 在**没有挂载**时按 `direct` 运行（主目录、无锁）。

---

## 4. 锁调度

### 4.1 LockScheduler

```ts
// packages/core/src/locks/scheduler.ts —— 纯函数 Decider，状态不持久化
export interface LockBucketState {
  readonly bucket: LockBucketId;                     // 'serial:<ws>' | 'slot:<ws>' | 'landing:<ws>:<repo>' | 'res:<ws>:<id>'
  readonly capacity: number;                         // 0 = 不限
  readonly holders: readonly LockHolder[];
  readonly waiters: readonly LockHolder[];           // FIFO
}

export interface LockHolder {
  readonly owner: LockOwnerRef;                      // { kind: 'work', workId, nodeId? } | { kind: 'lease', leaseId } | { kind: 'run', runId }
  readonly sinceMs: number;
}
```

| 输入（Signal） | 结果 |
|---|---|
| `lock.request{ bucket, owner, capacity, reclaim? }` | 有空位 → 发 `lock.granted` 给 owner；否则入队并发 `lock.queued{ position, holders }` |
| `lock.release{ bucket, owner }` | 移除持有者，唤醒队首 |
| `lock.cancel{ bucket, owner }` | 从等待队列移除 |

- `reclaim = true`：重启后恢复已挂载租约占用的槽位，**无视容量直接授予**，避免重启后超额新建目录。
- 锁桶快照随事件广播，界面显示排队横幅，持有者和等待者都可以点击跳转到对应的 Work / Run。

### 4.2 Work 的锁与目录

05 预留的 `queued` 状态在这里启用：

```text
task 就绪 → core 检查前置条件（纯函数）：
  需要的串行锁已持有？  需要的租约已挂载（autoMount）？  节点的资源锁已持有？
  全部满足 → node.started（cwd 取自工作区绑定）
  否则     → node.queued{ nodeId, waitingFor } → react 发出 lock.request / mount 请求
收到 lock.granted / workspace.bound → 再次检查排队节点 → 满足即 node.started
```

**Work 状态新增**：

```ts
readonly workspaces: Readonly<Record<WorkspaceId, {
  readonly leaseId: LeaseId | null;                  // 挂载的租约；null 表示主目录
  readonly cwd: string;
}>>;
readonly heldLocks: readonly LockBucketId[];
```

| 锁 | 获取时机 | 释放时机 |
|---|---|---|
| `serial` | 某工作区的第一个 task 进入执行时 | **连续执行段结束**：Work 中没有任何 `running` / `queued` 节点（停在 gate、失败或终态） |
| `resource` | 节点启动前 | 节点离开 `running`（完成、失败、中止、取消、被重置） |

**Work 新增事件**：`node.queued{ nodeId, waitingFor }`、`lock.granted{ bucket }`、`lock.released{ bucket, reason }`、`workspace.bound{ workspaceId, leaseId, cwd }`、`workspace.unbound{ workspaceId }`。

### 4.3 资源锁

- **显式声明优先**：Agent 或 task 节点上的 `requiredLocks: ['unity']`。
- **规则兜底**：编译时用工作区的 `resourceLocks[].patterns` 匹配节点的提示词模板（小写子串），命中的规则 id 并入。
- 编译结果冻结在 IR 节点的 `locks` 字段里，运行时不再匹配文本。
- 外部 CLI 无法拦截它内部执行的命令，只能做到节点级。R3 原生 Loop 在 shell 工具执行前按命令匹配，做到工具级。

---

## 5. Lease 聚合与 Worktree 生命周期

### 5.1 状态

```ts
// packages/protocol/src/lease/state.ts
export interface LeaseState {
  readonly id: LeaseId;
  readonly owner: LeaseOwner;
  readonly workspaceId: WorkspaceId;
  readonly strategy: 'worktree' | 'shadow';
  readonly parent?: { readonly leaseId: LeaseId; readonly forkId: NodeId; readonly branch: number };   // 并行子租约（§6）
  readonly status: LeaseStatus;
  readonly mount?: LeaseMount;
  readonly landing?: LandingState;
  readonly lastSeq: number;
}

export type LeaseOwner =
  | { readonly kind: 'work'; readonly workId: WorkId }
  | { readonly kind: 'run'; readonly runId: RunId };          // R3 单拉（与 Work 同构挂 worktree，见 18）

export type LeaseStatus =
  | 'waiting_slot' | 'mounting' | 'mounted'
  | 'syncing' | 'landing' | 'conflict' | 'blocked'
  | 'releasing' | 'released';

export interface LeaseMount {
  readonly effectiveCwd: string;
  readonly repos: readonly RepoMount[];
  readonly carried?: { readonly mode: 'move' | 'copy'; readonly files: number };
}

export interface RepoMount {
  readonly relPath: string;                          // 单仓为 '.'
  readonly mode: 'worktree' | 'symlink';
  readonly repoPath: string;
  readonly cwd: string;
  readonly branch?: string;                          // worktree 才有
  readonly baseBranch?: string;
  readonly baseCommit: string;                       // 挂载时的基线，Diff 默认对比点（16 §3.2）
}
```

```mermaid
stateDiagram-v2
  [*] --> waiting_slot: lease.mount（槽位满）
  [*] --> mounting: lease.mount（拿到槽位）
  waiting_slot --> mounting: lock.granted
  waiting_slot --> released: 取消
  mounting --> mounted: 挂载成功
  mounting --> released: 挂载失败（回滚，归还槽位）
  mounted --> syncing: lease.sync
  syncing --> mounted: 成功
  syncing --> conflict: 冲突
  mounted --> landing: lease.land
  landing --> mounted: 合回成功
  landing --> conflict: 冲突（AI 未解决）
  landing --> blocked: 主仓 dirty / 目标移动 / verify 失败
  conflict --> landing: lease.continue_landing
  conflict --> mounted: lease.abort_landing
  blocked --> landing: lease.land（重试）
  mounted --> releasing: lease.release
  conflict --> releasing: lease.release
  blocked --> releasing: lease.release
  releasing --> released: 目录销毁，槽位归还
```

### 5.2 指令与执行

| 指令（Command） | 前置 | 说明 |
|---|---|---|
| `lease.mount{ owner, workspaceId }` | 该 `(owner, workspace)` 没有活跃租约 | 先请求 `slot` 锁，拿到后执行挂载 |
| `lease.sync{ seenSeq }` | `mounted` | 把目标分支合进工作分支（worktree 内 `merge`，自动 stash） |
| `lease.land{ seenSeq, style?, repos? }` | `mounted` / `blocked` | §7 |
| `lease.continue_landing` / `lease.abort_landing` | `conflict` | 人工解决后继续 / 放弃本次合回 |
| `lease.release{ seenSeq, dirty: 'snapshot' \| 'discard' }` | 非 `landing` / `syncing` | 有未提交改动时 `dirty` 必填：快照提交到工作分支，或丢弃 |

`seenSeq` 是发起人看到的 Lease `lastSeq`，不一致返回 `STALE_VIEW`（09 §6）。这三条指令只有人能发，Agent 的临时凭证永远不授予（09 §8.2）。

- 所有磁盘和 Git 操作都是 Effect `ws_op{ leaseId, op, args }`，由 runtime 的 `WorkspaceOps` 端口调用 sys-ops 执行，结果以 Signal `ws_op.result` 回到 Lease。
- 挂载步骤：创建目录和分支（`worktree add -b`，分支已存在则复用）→ 复制 `copyPaths` → 执行 `initCommand` → dirty-carry（§5.3）→ `shadow` 策略再建影子根目录（08 §8.1：文件软链失败即挂载失败，`SHADOW_SYMLINK_UNSUPPORTED`）。任何一步失败，都按已完成的步骤逆序回滚；拆除影子目录走 08 §8.2 的安全拆除。
- 挂载成功后，Lease 的 `react` 通知 owner：Signal `workspace.bound{ workspaceId, leaseId, cwd }`；释放后通知 `workspace.unbound`。
- **拉起时机**：默认显式（界面或 CLI 发 `lease.mount`）。Flow 或 task 节点声明 `autoMount: true` 时，节点就绪而工作区未挂载，就由 Work 发起挂载，节点进入 `queued` 等待。
- **释放与 Work 解耦**：Work 进入终态时不释放租约，等显式合回或释放；释放租约也不会结束 Work。
- 运行中的节点不受挂载或释放影响，之后启动的节点才使用新目录。目录变化会触发 06 §3.3 的 `cwd_changed`，后续轮次退回新开会话。

### 5.3 dirty-carry

挂载时主仓有未提交改动，按 `worktree.carry` 处理（默认 `move`）：

```text
主仓有未完成的 merge → 失败（CARRY_CONFLICT）
阶段 1（只读主仓）：git diff --binary HEAD → 在 worktree 里 apply（失败退 --3way）；未跟踪文件复制过去
阶段 2（仅 move）：每个仓 stash push -u -m "nan:carry-backup:<leaseId>"
                  任一失败 → 对已 stash 的仓 stash pop 回滚
                  全部成功 → 按 marker 丢弃这些 stash
```

`move` 让主仓回到干净状态，后续合回才不会因为「主仓在目标分支上且 dirty」而 `blocked`。

---

## 6. 并行子 worktree（对 05 的修订）

**触发条件**：fork 开始时，某工作区绑定的是 worktree 租约，并且这个 fork 有 ≥ 2 条分支包含指向该工作区的 task（编译期为每个 fork 算出 `branchWorkspaces`）。

| 阶段 | 行为 |
|---|---|
| fork | 仍然瞬间完成 |
| 分支内第一个 task 就绪 | 进入 `queued`，Work 请求子租约：`lease.mount{ owner: work, parent: { leaseId, forkId, branch } }`。runtime 先给父 worktree 做快照提交（幂等，dirty 时才提交），再从父 HEAD 拉子 worktree，分支名 `<父分支>__<forkId>-<branch>`。子租约不占 `slot` |
| 同一分支内的后续 task | 共用这条分支的子租约 |
| join | **改为异步**：`node.started`（分配 turnId）→ Effect `merge_children{ forkId, childLeaseIds }` → runtime 依次把子分支 `merge --no-edit` 进父 worktree → Signal `node.outcome_reported` |
| 合回冲突 | 按 `autoResolveConflict` 先开 Run 解决（§7.3）；仍有冲突 → join 失败（`MERGE_CHILDREN_CONFLICT`），父 worktree 停在冲突状态，人工解决后 `node.retry` 重新检查 |
| 成功 | 子租约释放（删除子 worktree 和子分支） |
| fork 被回跳重置 | 未合回的子租约以 `discard` 释放，再次执行时重新拉 |

05 中 `join` 的行为改为：「没有子租约时瞬间完成；有子租约时异步合回」。

---

## 7. 合回

### 7.1 流水线（每个仓库）

```text
1. 快照：worktree 有改动 → 提交 "nan(<ownerId>): <title>"（无进行中的 merge 时）
2. keep_branch 模式到此结束
3. 请求锁 landing:<ws>:<repo>（LockScheduler），runtime 再取 .git/nan-landing.lock（跨进程保护）
4. 解析目标分支：lease.baseBranch → landing 配置的 defaultBaseBranch → 主仓当前分支；都没有 → blocked
5. 在 worktree 内 merge 目标分支追平；没有新提交 → 直接成功；冲突 → §7.3
6. verifyCommand（如有）在 worktree 执行；失败 → blocked（LANDING_VERIFY_FAILED，附输出末尾 2000 字）
7. 落到目标：
   push_branch                       → push -u origin <branch>
   主仓正检出目标分支且干净           → 本地 squash / ff-only / no-ff
   主仓正检出目标分支但 dirty         → blocked（LANDING_BLOCKED_DIRTY）
   主仓在其他分支                     → commit-tree + update-ref（以第 4 步读到的目标 HEAD 做 CAS；不一致 → blocked，LANDING_TARGET_MOVED）
8. 无论成败：释放文件锁和 landing 锁
```

- **多仓**：按子仓顺序执行，失败即停；已合回的子仓不回滚，`landing.repos[]` 记录每个仓的结果。
- **只能显式触发**：人工，或 R5 的助理。gate 批准不会自动合回。
- 合回成功后默认保留 worktree；`lease.land` 可以带 `releaseAfter: true`。`deleteBranchAfterMerge` 只在释放时生效（squash 用 `-D`）。

### 7.2 Lease 事件

| 事件 | 载荷要点 |
|---|---|
| `lease.requested` | `owner, workspaceId, strategy, parent?` |
| `lease.slot_granted` | — |
| `lease.mounted` | `mount: LeaseMount` |
| `lease.mount_failed` | `error` |
| `lease.synced` / `lease.sync_conflict` | `repo, conflictFiles?` |
| `landing.started` | `style, mode, repos` |
| `landing.repo_done` | `repo, targetBranch, commit` |
| `landing.conflict` | `repo, conflictFiles, resolverRunId?` |
| `landing.blocked` | `repo, code, detail` |
| `landing.completed` / `landing.aborted` | — |
| `lease.releasing` | `dirty` |
| `lease.released` | `branchDeleted` |

### 7.3 冲突的 AI 解决

- `autoResolveConflict = true`（默认）时，Lease 发 `request_turn`，开一个 Run：06 的 `RunOrigin` 新增 `{ kind: 'lease'; leaseId }`，`cwd` 为冲突所在目录，输入为冲突文件清单和两侧分支信息，权限为 `auto`，使用工作区配置的「冲突解决 Agent」（未配置时用默认 Agent）。
- Run 结束后，runtime 重新检查冲突标记：**同一文件里 `<<<<<<<`、`=======`、`>>>>>>>` 三者同时出现才算未解决**。已解决的文件 `git add`，全部解决就继续流水线；否则停在 `conflict`，等人处理。

---

## 8. Git 执行

sys-ops 侧的指令清单、默认参数、超时和结果信封见 [08 §5](08-sys-ops.md)。本节只列 runtime 侧的策略。

| 规则 | 说明 |
|---|---|
| 单一实现 | 全部在 `sys-ops` 的 `git.*`：异步 `spawn`，不用 simple-git |
| 可执行文件 | `NAN_GIT` → PATH → Windows 常见安装位置 |
| 固定参数 | `-c core.quotepath=false`、`windowsHide: true`、`LC_ALL=C` 解析输出，文件名按 UTF-8 |
| 结果 | `{ ok, code, stdout, stderr }` 结构化返回，**不吞 stderr**；失败映射为 `GIT_FAILED` 并附命令和 stderr 末尾 |
| 按仓库串行 | runtime 的 `RepoMutex` 以规范化路径（Windows 下 realpath + 小写）为键，**写操作**串行，读操作不限 |
| `index.lock` | 写操作遇到时退避重试（最多 10 秒）；仍存在、文件超过 10 分钟、且本进程没有正在这个仓库运行的 git → 删除后重试一次；否则 `GIT_INDEX_LOCKED`。插件没有这一层，属于新增设计 |
| 大输出 | 默认 maxBuffer 8 MB，diff 32 MB |

---

## 9. 恢复与清理

### 9.1 重启

| 对象 | 处理 |
|---|---|
| LockScheduler | 清空（不持久化） |
| Work | `host.recovered`：`heldLocks` 全部记一条 `lock.released{ reason: 'recovered' }`；`rehydrate` 为每个 `queued` 节点重新发出锁和挂载请求 |
| Lease：`mounted` / `conflict` / `blocked` | `rehydrate` 发出 `lock.request{ slot, reclaim: true }` 占回槽位；同时发 `ws_op verify` 核对目录是否还在，不在 → `lease.released{ reason: 'missing' }`，并通知 owner |
| Lease：`mounting` / `syncing` / `landing` / `releasing` | `host.recovered` 发 `ws_op verify` 核对磁盘：worktree 已完整建好 → `mounted`；残缺 → 回滚后 `released`；合回中断 → 检查 worktree 和主仓的 merge 状态，有冲突转 `conflict`，否则回到 `mounted`（合回需要重新触发）；释放中断 → 继续释放 |
| `.git/nan-landing.lock` | 持有进程已不在、或超过 30 分钟 → 删除 |

### 9.2 孤儿扫描

- 启动时和手动刷新时，runtime 比对 `.nan-worktrees` 下的目录、各仓库的 `git worktree list`，以及活跃租约。
- 结果写进读模型 `workspace_orphans`（路径、分支、是否 dirty、占用空间），界面标黄。
- 由人选择：`workspace.gc{ path, mode: 'snapshot' | 'force' }`。`snapshot` 先把改动提交到对应分支再删除目录；`force` 直接删除。CLI：`nan workspace gc`。
- **绝不静默删除。**

---

## 10. 对其他专题的修订

| 文档 | 修订 |
|---|---|
| 05 | 启用 `queued`；task 节点新增 `workspace?`、`autoMount?`、`requiredLocks?`，编译后得到 `locks`；`join` 可以异步；新增事件、Effect 与错误码（见下） |
| 06 | `RunOrigin` 新增 `{ kind: 'lease' }`；task 轮次的 `cwd` 取自 Work 的工作区绑定 |
| 03 | Lease 的恢复规则以本文 §9 为准 |

**Work 新增 Effect**：`lock_request{ bucket, owner, capacity }`、`lock_release{ bucket, owner }`、`mount_lease{ workspaceId, parent? }`、`merge_children{ forkId, childLeaseIds, turnId }`。

---

## 11. 错误码

| 错误码 | 场景 |
|---|---|
| `WORKSPACE_NOT_FOUND` / `WORKSPACE_INVALID` | 工作区不存在、配置违反不变量 |
| `WORKTREE_CREATE_FAILED` / `WORKTREE_INIT_FAILED` | 挂载失败（附 git 或初始化命令输出） |
| `SHADOW_SYMLINK_UNSUPPORTED` | 无权创建文件软链（Windows 未开开发者模式） |
| `CARRY_CONFLICT` | 主仓有未完成的 merge，无法带入改动 |
| `LANDING_CONFLICT` / `LANDING_BLOCKED_DIRTY` / `LANDING_TARGET_MOVED` / `LANDING_VERIFY_FAILED` / `LANDING_LOCK_TIMEOUT` | 合回 |
| `MERGE_CHILDREN_CONFLICT` | 并行子 worktree 合回父 worktree 冲突 |
| `GIT_FAILED` / `GIT_INDEX_LOCKED` | Git 执行 |

---

## 12. 阶段开放

| 能力 | R1 | R2 | R3 |
|---|---|---|---|
| 策略 | `direct` / `serial` | + `worktree` / `shadow` | 同左 |
| 锁 | serial、resource（节点级） | + slot、landing | + 工具级资源锁（原生 Loop） |
| Lease | — | 挂载、同步、合回、释放、dirty-carry、并行子 worktree | + Run 作为 owner |
| 清理 | — | 孤儿扫描与 gc | 同左 |

---

## 13. 验收标准

- **AC-W1 串行段**：两个 Work 用同一个 `serial` 工作区，A 停在 gate 时 B 立即获得锁；A 被批准后重新排队。
- **AC-W2 资源锁**：两个节点都声明 `unity`（容量 1），第二个保持 `queued`，直到第一个结束。
- **AC-W3 显式挂载**：`worktree` 工作区未挂载时节点在主目录运行；挂载后新启动的节点 `cwd` 为 worktree，且其 Run 以 `cwd_changed` 退回新开。
- **AC-W4 dirty-carry**：主仓有已跟踪修改和未跟踪文件时挂载，worktree 中内容一致，主仓变干净；在阶段 2 注入失败，主仓恢复原状。
- **AC-W5 并行子 worktree**：fork 两条分支各改不同文件，join 后父 worktree 同时包含两处修改；改同一行时 join 失败，返回 `MERGE_CHILDREN_CONFLICT`。
- **AC-W6 合回三条路径**：主仓在目标分支且干净、在目标分支且 dirty、在其他分支，分别得到本地 squash 成功、`LANDING_BLOCKED_DIRTY`、`update-ref` 成功；目标分支中途被移动时得到 `LANDING_TARGET_MOVED`。
- **AC-W7 锁必释放**：合回在任意一步失败后，`landing` 锁和 `.git/nan-landing.lock` 都已释放，排队的下一个合回能继续。
- **AC-W8 重启**：有 2 个已挂载租约（槽位上限 2）时重启，第 3 个挂载请求仍然排队；中断在 `mounting` 的租约被正确修正。
- **AC-W9 孤儿**：手动删除一条租约记录后扫描，能列出对应目录；`snapshot` 清理后改动出现在分支上。
- **AC-W10 index.lock**：残留的陈旧 `index.lock` 被清理后写操作成功；有活跃 git 进程时返回 `GIT_INDEX_LOCKED`。

---

## 14. 测试要点

- **core**：LockScheduler 的 FIFO、容量、`reclaim`、取消，全部表驱动；Work 的排队前置检查和连续执行段判定；Lease 状态机的每条转移。
- **sys-ops / runtime**：用临时仓库跑真实 git，覆盖挂载回滚、dirty-carry 两个阶段、合回的三条落地路径、冲突标记检测；Windows 上覆盖 Junction 和长路径。
- **恢复**：在挂载、合回、释放的各个步骤之间注入进程退出，重启后状态与磁盘一致。

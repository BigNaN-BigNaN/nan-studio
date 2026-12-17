# 08 · sys-ops：无状态系统指令

> 依赖：无（sys-ops 不依赖任何内部包）。上层消费者：[06](06-agent-run-and-engines.md)（进程）、[07](07-workspace-and-isolation.md)（Git、文件系统）、[03](03-persistence-and-recovery.md)（孤儿进程）。
> 范围：`packages/sys-ops` 的定位与边界、四个指令域、统一结果信封、`nan-sys` CLI、Git / shell / shadow / 进程的平台规则。
> 落地：R1 交付 `proc.*`、`env.*`、`git.*` 的只读与基础写操作、`fs.scanRepos` / `resolveSafePath`；R2 补齐 worktree、合回、shadow 相关指令。

---

## 1. 来自 nan-dsh-plugin 的已验证事实

参考：`src/host/git-ops/{cli,kernel,ops,client,types}.ts`（打包为 `lib/git-ops.mjs`）、`git.ts`、`workspace/shadow-overlay.ts`、`runtime/{shell-exec,process-watchdog}.ts`、`tools/flow-tool.ts`。

| 事实 | 对设计的影响 |
|---|---|
| `git-ops` 是零业务依赖的独立库，打包为 `lib/git-ops.mjs`：`<命令> --json \| --file \| --stdin`，输出 JSON，退出码 0/1，命令名同时接受 camelCase 和 kebab-case | 「同一份实现、两种调用形态」已验证（§4） |
| 结果信封 `{ ok, status, data?, conflictFiles?, headCommit?, message? }`，`status` 为 `ok / conflict / dirty / not_found / error` | 扩充为 §3 |
| simple-git 与 `execFileSync` 两套 Git 调用栈 | 只保留异步 spawn（D46） |
| 提交时未配置 git 身份会用兜底身份重试 | 沿用（§5.3） |
| shell：POSIX `sh -lc`；Windows 优先 `pwsh.exe`，否则 `powershell.exe` 5.1 并改写顶层 `&&` / `\|\|`；`-EncodedCommand` + UTF-8 前导；出现替换符时改用 GB18030 解码；空闲 / 总时长超时；输出回调节流 250 ms | 原样移植（§6） |
| 进程树中止：Windows `taskkill /pid /t /f`；POSIX 只杀父进程 | POSIX 改为进程组（§7） |
| shadow：目录用 junction / symlink；**文件软链失败时退化为复制**，修改不会回到主仓 | 改为不允许退化（§8.1） |
| shadow 拆除直接递归删除，没有按 `lstat` 逐项只删链接 | 加护栏（§8.2） |
| `flow-tool.mjs` 让外部 CLI Agent 直接读写插件存储 | 违反单写者原则，不进 sys-ops（§9） |

---

## 2. 定位与边界

| 规则 | 说明 |
|---|---|
| 零内部依赖 | 不依赖 `protocol`、`core`、`engine`、`runtime` 等任何内部包；拷到别的项目里也能独立编译、测试、运行 |
| 零领域概念 | 只认识路径、分支、commit、进程；不知道 WorkId、LeaseId、Run |
| 无状态 | 不持有锁、不缓存、不读全局配置；目录、`gitBinary`、`timeoutMs`、`signal` 全部显式传入 |
| 不做策略 | 按仓库串行写操作、`index.lock` 重试、合回锁这些有状态的策略都在 runtime（07 §8）；sys-ops 只如实报告 `locked` / `blocked` |
| 平台差异下沉 | junction 与 symlink、Windows 路径与长路径、进程树与进程组、shell 方言与编码，全部封装在这里 |

```text
core（规则） ──端口──▶ runtime（把领域参数翻译成路径和分支，映射结果为错误码） ──TS 函数──▶ sys-ops ──▶ OS / git
                                                                     人、CI、钩子脚本 ──nan-sys CLI──▶ sys-ops
```

---

## 3. 统一结果信封

```ts
// packages/sys-ops/src/result.ts
export type SysOpStatus =
  | 'ok'
  | 'conflict'            // 合并 / apply 产生冲突
  | 'dirty'               // 工作区有未提交改动，且该操作要求干净
  | 'not_found'           // 路径、仓库、分支、进程不存在
  | 'locked'              // 遇到 index.lock 等锁文件
  | 'blocked'             // 其他前置条件不满足（如主仓在目标分支且 dirty、CAS 时目标 HEAD 已移动）
  | 'timeout'
  | 'aborted'
  | 'permission_denied'   // 包括 Windows 下无权创建文件软链
  | 'error';

export interface SysOpResult<T> {
  readonly ok: boolean;                 // status === 'ok'
  readonly status: SysOpStatus;
  readonly data?: T;
  readonly message?: string;
  readonly diagnostics?: {
    readonly command?: string;          // 实际执行的命令行（脱敏）
    readonly exitCode?: number;
    readonly stderrTail?: string;       // stderr 末尾 4 KB
  };
  readonly durationMs: number;
}
```

- **除参数错误外从不抛异常**。参数错误（缺少必填项、类型不对）抛 `SysOpUsageError`，CLI 映射为退出码 2。
- runtime 负责把 `status` 映射为上层错误码，例如 `conflict` → `LANDING_CONFLICT`，`locked` → 重试后仍失败则 `GIT_INDEX_LOCKED`。

---

## 4. `nan-sys` CLI

```text
nan-sys <域> <指令> [--json '<payload>' | --file <path> | --stdin] [--stream]
例：nan-sys git status --json '{"repo":"D:/proj"}'
    nan-sys proc shell-exec --stream --json '{"cwd":"D:/proj","command":"pnpm test"}'
```

| 规则 | 说明 |
|---|---|
| 入口 | 单一可执行文件 `nan-sys`，由 `packages/sys-ops` 的 `bin` 导出 |
| 指令名 | camelCase 和 kebab-case 都接受 |
| 输入 | `--json` / `--file` / `--stdin` 三选一；自动去除 BOM；根节点必须是对象 |
| 输出 | 标准输出的**最后一行**是结果信封（单行 JSON） |
| `--stream` | 之前每行是一个进度事件（NDJSON），例如 `{"type":"output","stream":"stdout","data":"..."}` |
| 退出码 | `0` 成功；`1` 业务失败（看 `status`）；`2` 用法错误；`3` 内部错误（未预期的异常） |
| 同源 | CLI 只做参数解析和输出格式化，逻辑全部在 TS 函数中，两种形态行为一致 |

---

## 5. `git.*`

### 5.1 指令

| 类别 | 指令 | 关键返回 |
|---|---|---|
| 查询 | `status`（porcelain v2 `-z`）、`branches`、`headCommit`、`currentBranch`、`isRepo`、`gitDir`、`untrackedFiles`、`conflicts` | `status` 返回 branch、detached、head、dirty、mergeInProgress、staged / modified / untracked / unmerged |
| worktree | `worktreeAdd`（`-b`，分支已存在则复用）、`worktreeRemove`（可 `force`）、`worktreeList`、`worktreePrune` | `reused`、`headCommit` |
| 提交 | `snapshotCommit`（`add -A` + commit，无改动时返回 `ok` 且 `committed: false`） | `committed`、`commit` |
| 合并 | `merge`（`--no-edit`）、`mergeContinue`、`mergeAbort` | 冲突时 `status: 'conflict'`，`data.conflictFiles` |
| 落地 | `squashInto`、`ffInto`、`noFfInto`（主仓检出目标分支时）、`commitTreeUpdateRef`（CAS：`update-ref <ref> <new> <expectedOld>`）、`push` | 目标 HEAD 不符时 `blocked` |
| stash | `stashPush`（带 marker，含 `-u`）、`stashPop`、`stashDropByMarker` | |
| 补丁 | `diffBinary`（`diff --binary HEAD`）、`applyPatch`（失败可选 `--3way`） | |
| Diff | `diffSummary`（`name-status` + `numstat`，不含 patch）、`diffFile`（单文件 patch，上限 1 MB） | 查询语义与 HTTP 见 [16 §3](16-review-and-web.md) |

**冲突标记判定**：`conflicts` 返回 unmerged 列表，并对每个文件扫描冲突标记；同一文件里 `<<<<<<<`、`=======`、`>>>>>>>` 三者同时出现才算未解决（D43）。

### 5.2 执行规则

| 规则 | 值 |
|---|---|
| 实现 | 异步 `spawn`，不用 simple-git |
| 可执行文件 | 显式传入的 `gitBinary` → `NAN_GIT` → PATH → Windows 常见安装位置 |
| 固定参数 | `-c core.quotepath=false`；Windows 另加 `-c core.longpaths=true` |
| 进程选项 | `windowsHide: true`；`LC_ALL=C`（只影响 git 自身的提示语，便于解析）；文件名按 UTF-8 |
| 默认超时 | 读 10 秒、diff 15 秒、写 60 秒、`push` 120 秒；每次调用可覆盖 |
| 输出上限 | 默认 8 MB，diff 32 MB；超出时 `error` 并说明被截断 |
| 锁文件 | stderr 中识别出 `index.lock` 等锁文件 → `locked`，`data.lockPath` 带上路径；**不自行删除** |

### 5.3 提交身份兜底

仓库没有配置 `user.name` / `user.email` 导致提交失败时，用 `-c user.name="NaN Studio" -c user.email=nan-studio@localhost` 重试一次，并在结果中标记 `data.fallbackIdentity = true`。

---

## 6. `proc.*`

| 指令 | 说明 |
|---|---|
| `spawnManaged` | 启动长时间运行的子进程（外部 CLI、钩子命令）。POSIX 用 `detached: true` 成为新进程组组长；返回 `pid` 和操作系统报告的进程创建时间，供 runtime 写入 `processes` 表 |
| `killTree` | Windows `taskkill /pid <pid> /t /f`；POSIX 先 `kill(-pgid, SIGTERM)`，5 秒后仍在则 `SIGKILL` |
| `processStartTime` | Linux 读 `/proc/<pid>/stat`；macOS `ps -o lstart= -p <pid>`；Windows PowerShell `(Get-Process -Id <pid>).StartTime`（较慢，只在启动时的孤儿检查中使用） |
| `isAlive(pid, startedAt)` | 进程存在且创建时间一致才返回 true，防止 pid 复用后误判（03 §6.4） |
| `shellExec` | 执行用户配置的命令（`initCommand`、`verifyCommand`，R3 起还有原生 Loop 的 shell 工具） |

**`shellExec` 规则**（移植自插件）：

| 平台 | 规则 |
|---|---|
| POSIX | `sh -lc <command>` |
| Windows | 有 `pwsh.exe` 就用它；否则用 `powershell.exe` 5.1，并把顶层 `&&` / `\|\|` 改写为带短路语义和退出码传递的 PS 5.1 语句（跳过引号与括号内的内容） |
| Windows 编码 | `-NoProfile -NonInteractive -EncodedCommand <UTF-16LE base64>`，脚本前加 UTF-8 控制台编码前导；输出出现 `U+FFFD` 时改用 GB18030 解码 |
| 超时 | 空闲超时（有输出就重新计时）和总时长超时；触发时 `killTree`，`status: 'timeout'`，`data.timeoutKind` |
| 实时输出 | `onOutput` 回调，节流 250 ms；CLI 的 `--stream` 把它输出为 NDJSON |

---

## 7. `env.*`

| 指令 | 说明 |
|---|---|
| `probeBinary(name)` | git、外部 AI CLI、编辑器：解析路径并取版本 |
| `probeSymlink(dir)` | 在给定目录下试建一个文件软链和一个目录链接，报告是否支持（§8.1） |
| `openInEditor(path, line?, col?)` | 按配置的编辑器命令模板拉起 |
| `revealInExplorer(path)` | Windows `explorer /select,`；macOS `open -R`；Linux `xdg-open` 父目录 |

---

## 8. `fs.*`

| 指令 | 说明 |
|---|---|
| `scanRepos(root)` | 递归找 `.git`（命中后继续向下），默认深度上限 8；解析 `.gitmodules` 补全 submodule；返回 `relPath`、`kind: 'git' \| 'submodule'`、`branch`、`parent`。跳过 `node_modules`、`Library`、`Temp`、`Obj`、`Logs`、`Build(s)`、`dist`、`out`、`target`、`__pycache__`、`venv`、`.git`、`.vscode`、`.idea`、`.nan-worktrees`；直接含 `.git` 的一级隐藏目录（如 `.ai`）照常探测 |
| `shadowCreate` / `shadowRemove` | §8.1、§8.2 |
| `copyPaths(src, dst, relPaths)` | 复制 `worktreeCopyPaths`；拒绝绝对路径与越界路径；目标已存在则跳过 |
| `listWorktreeDirs(baseDir)` | 孤儿扫描用：列出目录及其是否为 git worktree、所属仓库 |
| `resolveSafePath(root, rel)` | 规范化后必须落在 `root` 内，否则 `permission_denied` |
| `samePath(a, b)` | Windows 下 `realpath.native` + 小写比较；POSIX 下 `realpath` 比较 |
| `dirSize(path)` | 不跟随链接 |

### 8.1 shadowCreate：不允许退化

- 目录：Windows 用 junction，POSIX 用 symlink。
- 文件：只用 symlink。**创建失败（Windows 未开开发者模式且非管理员）时整个挂载失败**：已建的部分按 §8.2 拆除，返回 `permission_denied`，`message` 提示开启开发者模式。runtime 映射为 `SHADOW_SYMLINK_UNSUPPORTED`。
- 祖先目录（某个挂载点的上级目录）建成真实目录，其余条目全部链接回主仓；`worktree` 子仓链接到各自的 worktree；`explicitMounts` 最后应用。所有目标路径都经过 `resolveSafePath`。
- **提前探测**：用户把工作区配置为 `shadow` 时，runtime 调 `env.probeSymlink(worktree 根目录)`；不支持就在配置阶段报错，不必等到挂载时才失败。

### 8.2 shadowRemove：安全拆除

```text
1. 路径必须位于配置的 worktree 根目录之下，否则 permission_denied
2. 自底向上遍历，对每一项先 lstat：
   链接（symlink / junction）→ 只删除链接本身（unlink / rmdir），绝不进入链接目标
   真实目录                   → 子项清空后 rmdir
   真实文件                   → 不是 shadow 预期产生的 → 停止，返回 blocked 和文件清单，不强删
3. 全部完成后删除 shadow 根目录
```

---

## 9. 调用方与授权

| 调用方 | 可用范围 |
|---|---|
| runtime（同进程 TS 函数） | 全部 |
| 人（终端排错）、CI、用户钩子脚本 | 全部 `nan-sys` 命令 |
| Agent | **不注入**到 Agent 的提示词、规则或工具里 |

- Agent 需要操作 Studio 的业务对象时（例如插件里 Lightflow Architect 用 flow-tool 读写 Agent 和 Flow），走 `nan` CLI → server，遵守单写者原则（D25）。具体命令和鉴权放到网关专题。
- 外部 CLI 在 `auto` 档位下技术上能执行任何命令，这条只能靠「不告诉它、不注入」来约束，不是硬隔离；会改变 Studio 状态的操作都要经过 server，所以即使 Agent 私自调用 `nan-sys`，最多影响磁盘，Studio 的权威状态不会被绕过，下次核对（07 §9）时会暴露差异。

---

## 10. 包结构

```text
packages/sys-ops/
├── src/
│   ├── result.ts             SysOpResult、SysOpUsageError
│   ├── git/                  §5
│   ├── proc/                 §6（spawn、killTree、shellExec、ps51-rewrite、decode）
│   ├── env/                  §7
│   ├── fs/                   §8（scan、shadow、safe-path）
│   └── cli/                  nan-sys 入口：参数解析、--stream、退出码
└── package.json              bin: { "nan-sys": "./dist/cli.js" }
```

`tsconfig` 与 lint 按 01 §10：Node ≥ 24.15，禁止导入任何内部包。

---

## 11. 验收标准

- **AC-S1 同源一致**：对每个指令，TS 函数与 `nan-sys` CLI 在相同输入下返回深等价的结果信封。
- **AC-S2 不抛异常**：在不存在的目录、非 git 目录、被锁的仓库上调用全部 `git.*`，都返回对应 `status`，没有未捕获异常。
- **AC-S3 退出码**：业务失败、用法错误、内部错误分别得到 1、2、3；`--stream` 时最后一行仍是结果信封。
- **AC-S4 进程树**：`spawnManaged` 拉起的进程再派生孙进程，`killTree` 后全部退出（Windows 与 Linux）。
- **AC-S5 pid 复用**：伪造创建时间不一致的记录，`isAlive` 返回 false。
- **AC-S6 shell**：PS 5.1 下 `a && b \|\| c` 的短路与退出码和 POSIX 一致；中文输出不乱码；空闲超时触发 `timeout`。
- **AC-S7 shadow 不退化**：模拟文件软链无权限，`shadowCreate` 返回 `permission_denied`，且没有留下半成品目录。
- **AC-S8 安全拆除**：shadow 中的链接指向真实仓库，`shadowRemove` 后源仓库文件完好；混入一个真实文件时返回 `blocked`，不删除它。
- **AC-S9 身份兜底**：未配置 git 身份的临时仓库中 `snapshotCommit` 成功，`fallbackIdentity = true`。
- **AC-S10 锁文件**：仓库存在 `index.lock` 时写操作返回 `locked` 和锁文件路径，且锁文件未被删除。

# 13 · 发布与自我更新（`nan update`）

> 依赖：[03](03-persistence-and-recovery.md)、[04](04-server-and-cli-lifecycle.md)、[12](12-channels-and-isolation.md)。从 R1 起生效（R1 是第一个对外发版）。
> 来源：[research/npm-self-update.md](../research/npm-self-update.md)。本文是收敛后的权威规格。与调研的主要差异：自更新与 04 的「待重启」机制合并成一套（§5），并修正了 Windows 文件锁的根因分析（§5.3）。
> 通道隔离见 [12](12-channels-and-isolation.md)；离线测法见 [14](14-testing.md) 的 `release` 模块。

---

## 1. 日常画面与目标

人脑只记一句：**只有正式版全局 `nan` 能 `nan update`；开发版 / 测试别碰。**

| 角色 | 能否 update | 说明 |
|---|---|---|
| 正式版 `nan`（prod） | 能 | 唯一允许路径 |
| 开发版 `pnpm nan`（dev） | 不能 | 硬拒绝，提示 `git pull && pnpm build`，**零网络请求** |
| 自动化测试（test） | 仅沙箱内假 registry | 测更新逻辑；不动本机全局安装（12 §7、14） |

### 1.1 五幕日常路径

| 幕 | 你在做什么 | 系统怎么走 | 你看到什么 |
|---|---|---|---|
| 1 · 有空升级 | 正式版空闲，`nan update` | 查 registry → 安装 → 重启 server | 升到最新；`instanceId` 变 |
| 2 · 忙着升级 | 有任务在跑，`nan update`（不加 `--force`） | **先热装磁盘** → `POST …/restart { when: 'idle' }` → 任务结束后换新 | 任务不中断；待重启期间仍是旧进程 |
| 3 · 强制升级 | `nan update --force` | 停 server → 节点按 `onInterrupt` → 安装 | 任务中断；立刻新版 |
| 4 · 降级/回滚 | `nan update --version <旧版>` | 预检 db / 配置版本；可加 `--restore-backup` | 拒：码 1 + 备份列表；过：装旧版 |
| 5 · 误触 | `pnpm nan update` 或非 prod | 码 1，不发网络请求 | 「源码 / 测试环境请用 git pull && pnpm build」 |

另有弱提示：prod + 交互 TTY，缓存 24h 查新版，命令末尾一行；`--json` / CI / `NAN_STUDIO_NO_UPDATE_CHECK=1` 不提示（§6）。

Windows 多一步：主 CLI 很快退出，分离更新进程持锁安装，结果写入 `runtime/update-result.json`，下次任意 `nan` 告知一次（§5.2）。

### 1.2 目标

1. 正式版用户可以用 `nan update` 安全升级、降级或切换发布轨道，Windows 也支持；
2. 遵循用户自己的 npm registry（镜像、私服、内网）；
3. **不打断正在运行的任务**，除非用户显式加 `--force`；
4. 端到端测试可以完全离线完成，不碰公网，也不碰本机的全局安装。

---

## 2. 发布形态：内部 7+3，对外一个包

- **开发期**：保持 7+3 的 pnpm workspace 与 TS Project References（D6）。
- **对外**：只发布**一个** npm 包（包名暂定为 `nan-studio`，正式发布前确认）。用户全局只装这一个，杜绝内部包之间版本漂移和 peer 依赖问题。

| 包内路径 | 内容 |
|---|---|
| `dist/cli.js` | `bin.nan` 入口 |
| `dist/sys.js` | `bin.nan-sys` 入口（D49） |
| `dist/server.js` | server 入口（由 CLI 以分离进程拉起，04 §1.1） |
| `dist/web/` | `apps/web` 的静态产物 |
| `package.json#nanStudio` | 元数据，供降级预检（§4.4）；形状见下 |

```ts
// package.json#nanStudio —— 发版脚本必须写全，CI 校验五类键齐全
export interface NanStudioPackageMeta {
  readonly dbSchema: number;
  readonly configSchema: {
    readonly settings: number;
    readonly workspaces: number;
    readonly agents: number;
    readonly flows: number;
    readonly assets: number;
  };
  readonly protocol: { readonly major: number; readonly minor: number };
}
```

`configSchema` **按配置种类拆分**（与 [10](10-configuration-and-agents.md) 五类文件各自独立的 `schemaVersion` 对齐），不能收成单一整数——否则降级时无法精确列出将变成不可用的文件。

### 2.1 构建流水线

1. 构建 `apps/web`，输出到 `dist/web/`；
2. 用 tsdown 打包，`noExternal: [/^@nan-studio\//]` 把内部包全部内联：
   - 每个入口打成**单文件**，并关闭代码分割（`inlineDynamicImports`），满足 04 §3.4 的「服务端产物不懒加载」不变量；
   - 编译期注入三个常量：`BUILD_CHANNEL = 'prod'`、`BUILD_VERSION = <semver>`、`BUILD_ID = <发布提交 sha>`（04 §6.1）；
3. 不依赖任何原生模块：SQLite 用 `node:sqlite`（D15），`npm install -g` 时不需要编译环境。CI 加一道检查：产物里出现 `.node` 文件就构建失败；
4. 在 CI 里发布：使用 `npm publish --provenance`（GitHub Actions 需要开启 `id-token: write`；内网流水线没有 provenance 时用等价的签名校验代替）。dist-tag 只有 `latest`（稳定）和 `beta`（预览）两个。

### 2.2 发布前检查（CI 门禁）

- `pnpm test:all`（14 §5）全绿，并且包含 Windows、macOS、Linux 三平台矩阵；
- 用 `npm pack` 打出 tgz 后，在干净的临时 prefix 里安装，执行 `nan --version` 与 `nan server status` 冒烟测试；
- 执行 §7 的自更新用例（AC-U1..U8）。

---

## 3. 命令面

```text
nan update                     # 升级到当前轨道的最新版（默认 latest）
nan update --check [--json]    # 只检查，不修改
nan update --version <semver>  # 安装指定版本（兼作降级与回滚）
nan update --tag <latest|beta> # 切换发布轨道
nan update --force             # server 忙时也立即停止它（被打断的节点按 onInterrupt 处理）再升级
```

退出码沿用 [11 §5](11-cli-surface.md) 的五码语义：

| 码 | `nan update` 中的情况 |
|---|---|
| 0 | 升级成功、已是最新版，或已热安装并进入「待重启」 |
| 1 | 本地拦下，什么都没改：通道不是 prod、安装来源不支持（npx / 无写权限）、降级预检失败、已有更新在进行、参数错误 |
| 2 | 已经执行，但结果不是期望的：安装命令失败、安装后校验 `version` / `buildId` 不符 |
| 3 | 需要人工介入：server 忙，热安装又不可用（§4.5 第 3 步），要么等任务结束，要么加 `--force` |
| 4 | registry 不可达，或者本机 server 存在但握手失败（包括 `CHANNEL_MISMATCH`） |

`--json` 时结果信封的 `data` 为 `{ from, to, path: 'cold' | 'hot' | 'hot_pending_restart' | 'forced', registry }`。`update` 域登记在 11 §2 的命令树中，只支持 attach 模式（不连 server 也能执行，memory 模式下不可用）。使用 Agent 临时凭证时一律拒绝（09 §8.2）。

---

## 4. 执行协议

### 4.1 前置判断

| 检查 | 处理 |
|---|---|
| 通道不是 `prod`（12 §2.1） | 硬拒绝，退出码 `1`，提示「源码 / 测试环境请用 `git pull && pnpm build`」；**不发出任何网络请求** |
| 安装来源：用 `fs.realpathSync(process.argv[1])` 定位全局包目录，结合 `npm_config_user_agent` 判断是 npm / pnpm / yarn / bun 哪一种 | 选择对应的全局安装命令（`npm install -g` / `pnpm add -g` / `yarn global add` / `bun add -g`） |
| `npx` / `pnpm dlx` 临时执行，或全局目录没有写权限 | 不做原地更新，打印可以直接复制执行的命令，退出码 `1` |

### 4.2 版本查询

- registry 按 `NPM_CONFIG_REGISTRY` → `npm config get registry`（交给对应的包管理器解析）的顺序取得，**不写死 `registry.npmjs.org`**；
- 只读取 `dist-tags` 与目标版本的 `nanStudio` 字段，超时 5 秒；
- 已经是目标版本时直接退出（`0`）。
- **`nan update --check`**：只做本节查询与本地版本比较，**不申请、不等待** `update.lock`，也不改任何文件。

### 4.3 更新锁

- 获取 `runtime/update.lock`：与 `studio.lock` 机制相同（04 §2），是一个以独占模式打开的 SQLite 文件，持有者崩溃时由操作系统自动释放；
- 拿不到锁 → 说明已有更新在进行，退出码 `1`；
- CLI 在 04 §3.2 的第 2 步「拉起 server」之前会检查这把锁：锁被占用时**不拉起 server**，等待锁释放（最多 120 秒，期间每 10 秒提示一次），避免在安装窗口内把旧版 server 拉起来。
- `--check` 不适用本锁（§4.2）。

### 4.4 降级预检

用 `--version` 安装比当前更旧的版本时，比较目标版本的 `nanStudio` 与本机数据的版本：

| 情况 | 处理 |
|---|---|
| 目标版本的 `dbSchema` 低于库里的 `schema_version` | 拒绝，退出码 `1`；列出 `runtime/backups/` 下可以恢复的备份（03 §8）。若带 `--restore-backup <file>`：主 CLI **只校验**该备份存在且可读；真正的停 server、覆盖 `studio.db`（并清理旧 `-wal`/`-shm`）、再安装，全部放在**已持有 `update.lock` 之后、执行安装之前**（POSIX 由主 CLI 持锁执行；Windows 由分离更新器持锁执行，IPC/参数传入 `restoreBackupPath`） |
| 目标版本某类 `configSchema.<kind>` 低于本机对应配置文件的 `schemaVersion` | **按种类**列出将变成不可用的文件（D68）；询问一次；非交互环境下拒绝，除非带 `--yes` |

### 4.5 安装（与 04 的待重启合并）

```text
1. 握手（GET /api/hello，先过 12 §3 的通道校验），读取 busy
2. 根据情况选择路径：
   a. server 没在运行        → 直接安装
   b. server 空闲            → 直接安装（热安装）→ 安装成功后调用 nan server restart
   c. server 忙，未带 --force → 热安装 → 成功后 POST /api/admin/restart { when: 'idle' }，
                               server 进入「待重启」（04 §6.4），任务结束后自动换成新版
   d. server 忙，带 --force   → nan server stop --force → 等待 studio.lock 释放 → 安装
3. 热安装失败（Windows 上的 EBUSY / EPERM，见 §5.3）时：
   空闲 → 停止 server 后重试一次；忙且未带 --force → 退出码 3，提示等待任务结束或加 --force
4. 校验：执行新版的 nan --version，确认 version 与 buildId 符合预期
5. 释放 update.lock
```

热安装之所以安全，前提是 04 §3.4 的三条不变量（Web 资源启动时载入内存、服务端产物不懒加载、server 的 cwd 不在包目录内）：旧 server 运行期间不会再从包目录读取任何文件，替换磁盘文件对它没有影响。

### 4.6 数据库迁移

新版 server 首次启动时按 03 §8 自动迁移：先 `VACUUM INTO` 备份，再迁移。迁移失败时 server 拒绝启动，并打印备份路径与 `nan update --version <旧版本>` 回滚命令。

---

## 5. 平台细节

### 5.1 POSIX

在前台流式执行安装命令；输出原样转发给用户。

### 5.2 Windows：分离式更新进程

当前 CLI 进程本身是通过包目录里的入口与 npm 生成的 `nan.cmd` / `nan.ps1` 垫片运行起来的，不能让它自己覆盖自己：

1. 主 CLI 只做 §4.1、§4.2、§4.4 的检查，**不持有** `update.lock`；
2. 探测**直接父进程**：若是 `cmd.exe`（典型路径：用户经 `nan.cmd` 启动），记下 `parentPid` 交给更新器；若是交互式 `powershell.exe` / `pwsh.exe`、Git Bash、或直接 `node …/cli.js`，**不传** `parentPid`（这些父进程常驻，死等只会白耗 10 秒）；
3. 在 `os.tmpdir()` 写入很短的 `nan-updater-<rand>.mjs`，以 `detached: true`、`windowsHide: true`、带 IPC 的方式拉起，传入：当前 CLI 的 PID、可选的 `parentPid`、安装命令、预期 version、可选的 `restoreBackupPath`；
4. 更新进程先获取 `update.lock`，再经 IPC 回报：成功则主 CLI 断开 IPC，打印「正在后台更新」，`exit(0)`；锁冲突则主 CLI 以码 `1` 退出；
5. 更新进程临界区内顺序：若有 `restoreBackupPath` → 停 server、恢复备份并清 wal/shm → 等待 CLI 退出（最多 10 秒）→ **仅当传入了 `parentPid` 时**再等该 `cmd.exe` 退出（最多 10 秒）→ 安装 → `nan --version` 校验 → §4.5 的 b/c → 写 `runtime/update-result.json` → 释锁、自删；
6. **`update-result.json` 最小结构**（写完即供下次命令消费）：

```ts
{
  readonly ok: boolean;
  readonly from: string;
  readonly to: string;
  readonly path: 'cold' | 'hot' | 'hot_pending_restart' | 'forced';
  readonly status: 'ok' | 'failed' | 'busy_need_force';
  readonly message?: string;
  readonly finishedAt: string; // ISO-8601
}
```

7. 下一次执行任意 `nan` 命令（含非 `update`）时读取该文件并展示一次后删除：人类模式打到 stdout 顶部；**`--json` 模式打到 stderr**（不破坏 11 §4.2 的 NDJSON / 结果信封），然后删除。纯脚本环境也能从 stderr 看见后台更新失败。

### 5.3 Windows 文件锁的真实来源

调研里把 EBUSY 归因于「运行中的进程占用了包目录里的 JS 文件」，这个说法不准确：Node 加载模块后会关闭文件句柄，而且发布包里没有 `.node` 原生模块。真正的风险有三个：

| 风险 | 对策 |
|---|---|
| `cmd.exe` 是**逐行**读取正在执行的 `.cmd` 文件的；`nan.cmd` 垫片在执行过程中被改写，会导致报错甚至执行错乱 | 更新进程等待父 `cmd.exe` 退出（§5.2） |
| 某个进程的 cwd 落在包目录内，目录就无法被重命名或删除 | server 以 `cwd = <home>/runtime` 拉起（04 §1.1）；外部 CLI 子进程的 cwd 是工作区目录 |
| 杀毒软件或索引服务短暂打开新写入的文件 | 依赖包管理器自身的重试；仍失败时走 §4.5 第 3 步的回退 |

这三点由 AC-U6 在 Windows CI 上实测。**如果实测证明热安装仍然不可靠**，Windows 回退到调研原方案：忙时一律拒绝（除非带 `--force`），空闲时先停 server 再安装。命令面和退出码保持不变。

---

## 6. 后台版本检查

| 项 | 规则 |
|---|---|
| 启用条件 | 通道是 `prod`、交互式 TTY、不在 CI 中（`CI` 环境变量）、没有设置 `NAN_STUDIO_NO_UPDATE_CHECK=1` |
| 缓存 | `runtime/update-check.json`，TTL 24 小时；由 CLI 写入（不是数据库，不违反单写者原则） |
| 请求 | 缓存过期时**在后台**请求，超时 1.5 秒，失败时静默；registry 规则同 §4.2 |
| 展示 | 只在命令输出的末尾追加一行弱提示；`--json` 和 `--non-interactive` 下不输出 |

---

## 7. 离线测试方案

属于 T3（[14](14-testing.md)），模块名 `release`。

1. **本地假 registry**（约 50 行 `node:http`，监听 `127.0.0.1:0`）：
   - 把同一份源码分别以 `0.1.0` 和 `0.2.0` 构建并 `npm pack`（`buildId` 不同）；`0.0.9` 只伪造元数据，把 `nanStudio.dbSchema` 设得更低，用于降级用例；
   - 按 npm registry 协议返回包元数据（`dist-tags`、`versions`、`dist.tarball`、`dist.integrity` SHA-512），并提供 tgz 下载；记录收到的请求数。
2. **沙箱**：使用 `TestSandbox`（12 §7），额外设置 `NPM_CONFIG_REGISTRY=http://127.0.0.1:<port>`、`NPM_CONFIG_PREFIX=<root>/npm-global`、`NAN_STUDIO_CHANNEL=prod`，并把 prefix 的 bin 目录前置到 `PATH`（Windows 下就是 prefix 本身）。

### 7.1 验收标准（R1）

- **AC-U1 空闲升级**：`0.1.0` 的 server 空闲运行 → `nan update` → 新 server 的 `buildId` 变为 `0.2.0` 的值，`instanceId` 发生变化。
- **AC-U2 忙时热安装**：`0.1.0` 有节点在跑 → `nan update` → 安装成功，server 进入「待重启」，节点正常完成后 server 自动换成 `0.2.0`；全过程节点不中断。
- **AC-U3 强制升级**：同 U2 但带 `--force` → 节点变为 `NODE_INTERRUPTED`，新 server 是 `0.2.0`。
- **AC-U4 降级预检**：库的 schema 高于 `0.0.9` 的 `dbSchema` 时，`nan update --version 0.0.9` 以退出码 `1` 拒绝，并列出备份文件；配置文件版本高于目标版本时给出不可用清单。
- **AC-U5 通道防误触**：`dev` / `test` 通道下执行 `nan update`，以退出码 `1` 拒绝，假 registry 收到的请求数为 0。
- **AC-U6 Windows 安装**：在 Windows CI 上，通过 `nan.cmd` 垫片执行 `nan update`，分离式更新进程完成安装，`update-result.json` 显示成功；server 忙时也能热安装（结果决定 §5.3 是否回退）。
- **AC-U7 不拉起旧版**：安装窗口期间，另一个 CLI 执行 `nan server status`，等待 `update.lock` 释放后连上的是新版 server，全程没有出现过旧版 server。
- **AC-U8 离线不阻塞**：假 registry 不可达或超时时，后台检查静默失败，普通命令的耗时与关闭检查时的差值小于 50 毫秒。

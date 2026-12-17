# GitHub 对标调研：测试 / 开发版与正式版本机彻底隔离

> [!NOTE]
> **状态：已收敛进 [design/12-channels-and-isolation.md](../design/12-channels-and-isolation.md)，纳入第一版（R1）。** 本文保留为调研记录，不再维护；口径（分层 7+3、模块数、行号锚点、命令名等）以 design 文档为准。

> 本文为 NaN-Studio R0/R1 开工前的专项调研结论，配套文档：
> - [TS 工程规范与 GoF 设计模式实践](ts-standards-and-gof-practices.md)
> - [自动化测试体系与按模块最小测试范围](automated-testing-and-impact-selection.md)
> - [npm 单包发布与自我更新](npm-self-update.md)
>
> 背景：开发者本身就是 NaN-Studio 的核心用户（Dogfooding）。本机可能同时运行着**正式版 NaN-Studio（处理日常真实工程任务）**、**本地源码开发版（调试新功能）**以及**并发运行的自动化测试套件**。三者必须做到物理与协议级彻底隔离，零串台、零误杀、零污染。

---

## 1. 现有设计中必须封堵的 3 个本机串台雷区

对照 [04-server-and-cli-lifecycle.md](../design/04-server-and-cli-lifecycle.md) 与 [07-workspace-and-isolation.md](../design/07-workspace-and-isolation.md)，若不做专门防护，本机多版本共存会直接触发以下事故：

1. **雷区一：开发/测试版 CLI 静默杀掉并替换正式版 Server**
   - `04 §6.3` 规定：CLI 握手发现 `buildId` 不一致且 server 空闲时，**自动静默重启 server 并替换为当前磁盘代码**。
   - 一旦开发脚本或某个测试漏传 `NAN_STUDIO_HOME`，它会读取正式版 `~/.nan-studio/runtime/server.json`，发现 `buildId` 不同，直接把正式版常驻 server 干掉并连入正式版 `studio.db` 甚至触发不可逆的 schema 迁移。
2. **雷区二：浏览器 Cookie 按 Host 不按 Port 隔离（RFC 6265 §8.5）**
   - `04 §4` 规定浏览器会话 Cookie 落在 `127.0.0.1:<port>`（`HttpOnly; SameSite=Strict; Path=/`）。
   - 根据 **RFC 6265 §8.5**，浏览器 Cookie **不按端口隔离**——`127.0.0.1:47120`（正式版）与 `127.0.0.1:47220`（开发版）或测试随机端口**共享同一个 Cookie Jar**。若 Cookie 名称相同（如 `nan_session`），打开开发版 Web UI 会瞬间覆盖并踢掉正式版 Web UI 的登录态。
3. **雷区三：Git / Worktree / 宿主配置与 Windows 进程句柄污染**
   - `07 §5.2` 默认在 `<仓库父目录>/.nan-worktrees/` 创建 worktree，并在 `dirty-carry` 中执行 `git stash push -u`；
   - 若测试跑在真实仓库上或未屏蔽宿主 `~/.gitconfig`，会污染真实分支、stash 与 worktree 元数据；
   - Windows 上测试进程异常退出会留下孤儿 `node.exe` / 子进程树，锁死 SQLite WAL 与临时目录，导致后续 `fs.rm` 报 `EBUSY` / `EPERM`。

---

## 2. GitHub 标杆项目对标

| GitHub 标杆项目 | 核心隔离做法 | 映射到 NaN-Studio |
|---|---|---|
| [`microsoft/vscode`](https://github.com/microsoft/vscode) | 按渠道拆分 `stable` (`code`) / `insiders` (`code-insiders`) / `oss`（源码开发）：独立 `--user-data-dir`、独立可执行文件名、独立窗口标识与 IPC 通道 | 建立 `prod` / `dev` / `test` 三通道，各自独立 Home 目录、CLI 入口名与默认端口段 |
| [`anomalyco/opencode`](https://github.com/anomalyco/opencode) | 全路径环境变量覆写（`*_CONFIG_DIR` / `*_DATA_DIR` / `*_STATE_DIR`）支持单机多实例并行不串库 | 保持单根 `NAN_STUDIO_HOME` 统管 `config/` 与 `runtime/`，叠加 `NAN_STUDIO_CHANNEL` 通道锁 |
| [`git/git`](https://github.com/git/git)（`t/test-lib.sh`）& [`desktop/dugite`](https://github.com/desktop/dugite) | 子进程强制注入 `GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=/dev/null`、`GIT_CONFIG_SYSTEM=/dev/null` + `os.tmpdir()` 临时仓 | 所有 `sys-ops` / `workspace` 集成测试在临时目录现建真实 Git 仓并阻断宿主配置 |
| Node/Vitest Daemon 测试通用实践 | `server.listen(0, '127.0.0.1')` 动态分配空闲端口 + 独立 `HOME`/`USERPROFILE` + PID 登记表 + `SIGTERM → SIGKILL` 兜底清理 | 封装统一 `TestSandbox` 工具类，支持 Vitest 多 worker 真并行 |

---

## 3. NaN-Studio 三通道（`prod` / `dev` / `test`）七维隔离矩阵

| 隔离维度 | 正式版（`prod`） | 本地源码开发调试（`dev`） | 自动化测试（`test`） |
|---|---|---|---|
| **1. Channel 标识** | `prod`（发布构建内嵌默认值） | `dev`（源码运行 / `pnpm dev` 默认值） | `test`（测试 Harness 强制注入） |
| **2. Home 数据目录** | `~/.nan-studio` | `~/.nan-studio-dev`（或仓库内 `.local/dev-home`，已 `.gitignore`） | 每个 worker/用例独立 `os.tmpdir()/nan-test-<pid>-<rand>` |
| **3. CLI 命令入口** | 全局安装 `nan` | 仓库脚本 `pnpm nan ...` 或本机别名 `nan-dev` | 直接 `node apps/cli/dist/main.js`，不依赖全局 `PATH` |
| **4. 监听端口** | 默认 `47120`（冲突回退随机） | 默认 `47220`（独立默认端口，绝不抢占 `47120`） | **强制 `port: 0`**（OS 原子分配随机空闲端口，并行零冲突） |
| **5. 浏览器 Cookie 与视觉标识** | Cookie 名 `nan_sid_prod_<port>` | Cookie 名 `nan_sid_dev_<port>` + Web 顶栏醒目 `[DEV]` 徽章 + 独立 favicon 配色 | Cookie 名 `nan_sid_test_<port>` + Playwright 独立 `BrowserContext` |
| **6. Git / Worktree / 外部 CLI** | 真实仓库 + 宿主 Git + 真实外部 CLI | 指向专用 sandbox 测试仓，不指向正式业务仓 | 临时目录现建 Git 仓 + 阻断宿主 `GIT_CONFIG_*` + `worktreeBaseDir` 锁在同 tmpdir + Fake CLI 替身 |
| **7. 进程生命周期与清理** | 常驻后台（显式 `nan server stop`） | 默认前台 `nan-dev server start`（随 Ctrl+C 退出） | Harness 登记全部 spawned PID；`afterEach` + `process.once('exit')` 进程树强杀 + 重试清理 tmpdir |

---

## 4. 必须落地的 4 条硬保险丝（代码级防误触）

### 4.1 握手协议 `channel` 强校验（建议回写 `04-server-and-cli-lifecycle.md`）
在 `ServerInfo.build` 与 `GET /api/hello` 响应的 `BuildInfo` 中增加字段：

```ts
export type RuntimeChannel = 'prod' | 'dev' | 'test';

export interface BuildInfo {
  readonly channel: RuntimeChannel;
  readonly version: string;
  readonly buildId: string;
  readonly protocol: { readonly major: number; readonly minor: number };
}
```

规则：
- CLI 握手收到 `HelloResponse` 后，**第一步检查 `client.channel === server.build.channel`**；
- 一旦不相等，**立即报错退出**（明确打印双方 `channel` 与 `NAN_STUDIO_HOME`），**绝不触发 `04 §6.3` 的空闲自动重启**，也不允许降级连接。

### 4.2 `test` 模式启动硬断言（Fail-Fast Guard）
在 `runtime` 解析 Home 目录的统一入口 `resolveStudioHome(env)` 中内置防线：

```ts
if (channel === 'test' || env.VITEST === 'true') {
  if (!env.NAN_STUDIO_HOME) {
    throw new Error('[ISOLATION GUARD] test 模式必须显式设置 NAN_STUDIO_HOME');
  }
  const prodHome = path.resolve(os.homedir(), '.nan-studio');
  const resolved = path.resolve(env.NAN_STUDIO_HOME);
  if (resolved === prodHome || resolved.startsWith(prodHome + path.sep)) {
    throw new Error(`[ISOLATION GUARD] test 模式禁止指向正式目录: ${resolved}`);
  }
}
```

### 4.3 浏览器 Cookie 按渠道 + 端口命名（建议回写 `04 §4`）
- 会话 Cookie 命名改为 `nan_sid_${channel}_${port}`（例如 `nan_sid_prod_47120`、`nan_sid_dev_47220`）；
- 彻底消除 RFC 6265 下 `127.0.0.1` 跨端口共享 Cookie Jar 导致的登录态互相覆盖；
- 同机同时打开正式版和开发版浏览器标签页互不干扰。

### 4.4 统一测试沙箱 `TestSandbox`（进程树 + Windows 句柄安全释放）
所有 T2/T3/T4 测试统一通过 `createTestSandbox()` 申请隔离环境，严禁测试文件手工 `spawn` 或散落临时目录：
1. **目录与环境变量**：自动创建 `os.tmpdir()/nan-test-<pid>-<rand>`，统一构造子进程 `env`（覆写 `NAN_STUDIO_HOME`、`NAN_STUDIO_CHANNEL=test`、`NAN_STUDIO_PORT=0`、`NAN_STUDIO_NO_UPDATE_CHECK=1`、`GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=/dev/null`、`GIT_CONFIG_SYSTEM=/dev/null`、清除宿主可能残留的 `NAN_STUDIO_TOKEN`）。
2. **进程树登记与强杀**：所有通过 sandbox 拉起的 server / CLI / Fake Agent 子进程均登记 PID；`dispose()` 先尝试优雅停止（等待 ≤ 2s），超时后：
   - Windows：执行 `taskkill /pid <pid> /t /f` 清理整棵进程树；
   - POSIX：启动时 `detached: true` 建独立进程组，清理时 `process.kill(-pid, 'SIGKILL')`。
3. **进程异常退出兜底**：注册 `process.once('exit', ...)` 同步清理仍在运行的子进程树。
4. **Windows `EBUSY` 重试删目录**：目录清理统一使用 `fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 })`，消除 SQLite WAL 句柄释放瞬间导致的偶发测试失败。

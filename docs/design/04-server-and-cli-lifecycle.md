# 04 · 常驻 server 与 CLI 生命周期

> 依赖：[01](01-kernel-and-events.md)、[03](03-persistence-and-recovery.md)、[12](12-channels-and-isolation.md)。从 R1 起生效。
> 本机多通道（prod / dev / test）隔离见 [12](12-channels-and-isolation.md)；发布与 `nan update` 见 [13](13-release-and-self-update.md)。
> 范围：server 进程如何启动、被发现、鉴权、升级和停止；CLI 如何连接。Desktop 暂缓，本文不涉及。
> 连上之后的线协议（HTTP 指令与查询、WebSocket 订阅、错误、幂等、Agent 临时凭证）见 [09](09-gateway-protocol.md)；命令树、公共参数、输出契约与退出码见 [11](11-cli-surface.md)。

---

## 1. 进程模型

- **一个 home 对应一个 server 和一个数据库。** home 由 runtime 的 `resolveStudioHome` 统一解析（12 §5）：默认值按运行通道区分（`prod` 是 `~/.ns`，`dev` 是 `~/.ns-dev`，`test` 必须显式指定），可以用 `--home`（[11 §4.1](11-cli-surface.md)）或环境变量 `NAN_STUDIO_HOME` 覆盖，但非 `prod` 通道不能指向正式版 home（含旧版 `~/.nan-studio`）。
- **只有 server 进程会写数据库。**
- **server 永远不会自动退出**，只有显式执行 `nan server stop` 或者操作系统关机时才会停止。

### 1.1 server 的两种启动方式

| 方式 | 用途 |
|---|---|
| `nan server start` | 前台运行，日志直接输出到终端，用于调试 |
| CLI 自动拉起 | 日常使用。以分离进程方式启动（`detached: true`、`windowsHide: true`、`unref()`，`cwd = <home>/runtime`，不落在程序包目录内，见 13 §5.3），日志写到 `runtime/logs/server/` |

### 1.2 CLI 的两种模式

| 模式 | 参数 | 说明 |
|---|---|---|
| **attach**（默认） | 无 | CLI 只是一个遥控器：发指令、看结果，引擎在 server 里运行。没有 server 时自动拉起 |
| **memory** | `--memory` | CLI 进程内自带引擎，数据只放在内存里，不加锁、不落盘、不连 server。用于演示和自动化测试，R0 就是这种模式 |

不提供「CLI 自带引擎并写同一个数据库」的模式。需要调试时用 `nan server start` 在前台运行；CI 里用一个临时 home 启动 server。

---

## 2. 单写者锁

`runtime/studio.lock` 是一个只用来加锁的 SQLite 文件：

```text
server 启动 → 打开 studio.lock
           → PRAGMA locking_mode = EXCLUSIVE
           → BEGIN EXCLUSIVE        （整个进程生命周期内都不提交）
           → 成功：继续启动；失败（SQLITE_BUSY）：以退出码 LOCKED 退出
```

- 锁由操作系统持有。进程正常退出、崩溃或被强杀时都会自动释放，**不存在需要判断「锁是否过期」的情况**。
- 主库 `studio.db` 不受影响，照常使用 WAL，外部只读工具也能打开。

---

## 3. 发现与拉起

### 3.1 `server.json`

server 完成启动（[03 §6.1](03-persistence-and-recovery.md) 的第 10 步）之后，原子写入 `runtime/server.json`：先写临时文件，再 rename 覆盖。

```ts
interface ServerInfo {
  readonly instanceId: string;          // 每次启动随机生成
  readonly pid: number;
  readonly host: '127.0.0.1';
  readonly port: number;                // 实际监听的端口
  readonly token: string;               // 32 字节随机数，base64url，每次启动重新生成
  readonly build: BuildInfo;
  readonly startedAt: number;
}

interface BuildInfo {
  readonly channel: RuntimeChannel;     // 'prod' | 'dev' | 'test'，见 12 §2
  readonly version: string;             // package.json 里的 semver，如 '0.3.1'
  readonly buildId: string;             // 构建标识，见 §6.1
  readonly protocol: { readonly major: number; readonly minor: number };
}
```

`server.json` 只是一个提示，判断是否可信的标准是：**能连上，并且握手返回的 `instanceId` 与文件里的一致**。

### 3.2 CLI 连接流程

```text
1. 读取 server.json → 连接 → 握手（GET /api/hello，带 token）
   → 成功且 instanceId 一致：进入版本检查（§6）
2. 否则 → runtime/update.lock 被占用时（13 §4.3）先等它释放，再以分离进程拉起 server
3. 轮询 server.json，按 100ms、200ms、400ms… 退避，最多等 10 秒
   → 握手成功：进入版本检查
   → 超时：打印 server 日志的最后 30 行，以退出码 1 退出
```

**并发拉起**：多个 CLI 同时走到第 2 步时，会启动多个 server 进程。只有一个能抢到锁，其余的以 `LOCKED` 退出。所有 CLI 都会在第 3 步连上赢的那个，不需要额外协调。

### 3.3 端口与传输

- CLI 和 Web 统一使用 `127.0.0.1` 上的 TCP（HTTP + WebSocket）。
- 端口优先级：环境变量 `NAN_STUDIO_PORT` > 配置项 `settings.server.port` > 按通道的默认值（`prod` 是 `47120`，`dev` 是 `47220`，`test` 是 `0`，见 12 §2.2）；端口被占用时监听随机端口。实际端口以 `server.json` 为准。
- Web 前端的静态资源由 server 在同一个端口上提供。

### 3.4 运行期不读程序包目录（不变量）

磁盘上的程序随时可能被替换：开发时重新构建，或者 `nan update` 热安装（13 §4.5）。为保证正在运行的 server 不受影响：

1. **Web 静态资源在启动时整体载入内存**，之后只从内存提供，以 `buildId` 作为 ETag；
2. **服务端产物不懒加载**：禁止动态 `import()`，发布构建时每个入口都打成单文件（13 §2.1）；
3. server 的 `cwd` 不落在程序包目录内（§1.1）。

只有满足这三条，§6.6 中「页面与 server 永远是同一份代码」才成立。

---

## 4. 鉴权

| 客户端 | 方式 |
|---|---|
| CLI（以及以后的远端 Hub） | 从 `server.json` 读取 token；HTTP 请求带 `Authorization: Bearer <token>`，WS 升级请求带同样的请求头 |
| Agent 子进程 | 每轮签发的临时凭证（`NAN_STUDIO_TOKEN`），只在本轮内有效、只有白名单权限，见 09 §8 |
| 浏览器 | 执行 `nan web`：CLI 先调用 `POST /api/auth/ticket` 换取一次性 ticket（60 秒有效、只能用一次），然后打开 `http://127.0.0.1:<port>/auth?ticket=…`。server 校验通过后下发会话 cookie，名为 `nan_sid_<channel>_<port>`（`HttpOnly; SameSite=Strict; Path=/`；按通道和端口命名，是因为 cookie 不按端口隔离，见 12 §6），再跳转到首页 |

所有请求的统一校验规则：

1. **`Host` 白名单**：只接受 `127.0.0.1:<port>` 和 `localhost:<port>`，用来防御 DNS 重绑定。
2. **`Origin` 校验**：只要请求带了 `Origin`（说明来自浏览器），它就必须等于 server 自己的源；否则拒绝写请求和 WS 升级。
3. **不开启 CORS。**
4. **未鉴权的接口只有两个**：`GET /api/health`（只返回 `{ ok: true }`）和 `GET /auth`（用 ticket 换 cookie）。

**token 的存放**：token 写在 `server.json` 里。POSIX 下文件权限设为 `0600`；Windows 下去掉继承的 ACL，只保留当前用户。server 重启后旧 token 立即失效，浏览器需要重新执行 `nan web`。

---

## 5. 握手

```ts
// GET /api/hello（需要鉴权）
interface HelloResponse {
  readonly instanceId: string;
  readonly build: BuildInfo;
  readonly busy: BusyReport;
}

interface BusyReport {
  readonly runningNodes: readonly { workId: WorkId; title: string; nodeName: string }[];
  readonly runningRuns: readonly { runId: RunId; title: string }[];   // R1 之后的单拉对话等
}
```

**「忙」的定义**：存在处于 `running` 的节点或 Run，也就是重启会打断它们。

定时唤醒、IM 渠道不算忙：唤醒在重启后会由 `rehydrate` 重新挂上；日后渠道重连也不计入忙（IM 第一期不做，见 [21](21-channels-extensibility.md)；Hub 联邦见 [22](22-hub-federation-and-remote-workspace.md)）。

---

## 6. 版本不一致

### 6.1 什么时候会出现

server 永不退出，它运行的是**启动那一刻**磁盘上的代码。之后只要磁盘上的代码变了，再执行 `nan` 时，新的 CLI 就会连到一个还在跑旧代码的 server：

| 场景 | 频率 |
|---|---|
| 升级 NaN-Studio（拉取新版本并重新构建，或包管理器升级） | 偶尔 |
| **开发 NaN-Studio 本身：每次改代码、重新构建之后** | 很频繁 |

所以版本比较用的不是 semver，而是**构建标识 `buildId`**：
- 从源码运行时：`git` 提交哈希，工作区有改动时再加上 dist 目录内容的哈希；
- 发布包：构建时写入的固定值。

只要代码有变化，`buildId` 就会变。

### 6.2 两层判断

| 层 | 比较内容 | 含义 |
|---|---|---|
| 通道（第 0 层，最先比较） | `channel` | 不同就报 `CHANNEL_MISMATCH` 并退出，**不进入下面任何一层、不自动重启**（12 §3） |
| 协议 | `protocol.major` | 两边能不能通信。`major` 相同就能通信；客户端遇到不认识的事件类型或字段时忽略，并显示为「未知事件」 |
| 代码 | `buildId` | 两边是不是同一份代码。不同就说明 server 该重启了 |

### 6.3 处理规则（CLI 一侧）

| 情况 | 行为 |
|---|---|
| `buildId` 相同 | 直接使用 |
| `buildId` 不同，**server 空闲** | 自动重启 server，不提示；然后重新连接 |
| `buildId` 不同，**server 忙**，`major` 相同 | 列出会被打断的工作，询问一次 `重启 server？[y/N]`：<br/>· `y`：立即重启。被打断的步骤按 `onInterrupt` 处理（默认判为中断，等人重试；设了 `resume` 的步骤会接着跑）<br/>· `N`：先连旧 server 继续用；同时让 server 进入「待重启」状态（§6.4） |
| `buildId` 不同，**server 忙**，`major` 不同 | 同上询问；选 `N` 时因为无法通信，CLI 直接退出，提示稍后再试，server 同样进入「待重启」 |
| 非交互环境（没有 TTY 或带 `--non-interactive`） | 不询问，按 `N` 处理；`--restart-server` 可以强制重启 |
| CLI 的 `buildId` 比 server 旧 | 无法判断新旧时一律按「不同」处理。`major` 相同时允许连接，并提示「CLI 与 server 不是同一份代码」 |

### 6.4 待重启（由 server 自己完成）

CLI 调用 `POST /api/admin/restart { when: 'idle' }` 后，server 记下「待重启」标记，然后：

- 继续正常工作；
- 每次有节点或 Run 结束时检查一次是否已经空闲；**一旦空闲，就自动重启成磁盘上的新代码**；
- 状态栏和 `nan server status` 显示「待重启（等待 N 个任务结束）」。

这样即使用户已经关掉了终端，重启也会在任务结束后自动完成。

### 6.5 server 自重启流程

```text
1. 停止接受新指令（已连接的客户端会收到 server.restarting 通知）
2. 执行停止流程（§7.3）的第 2–5 步
3. 以分离进程拉起后继 server，使用磁盘上的入口文件，并带上 --successor-of <instanceId>
4. 当前进程退出，锁随之释放
5. 后继进程获取锁时，对 LOCKED 重试最多 10 秒（等待前任退出）
```

### 6.6 浏览器

- Web 前端由 server 从内存提供（§3.4），所以页面代码永远和**当时**的 server 是同一份。
- server 重启后，页面会自动重连 WS 并重新握手。如果 `buildId` 变了，顶部显示「NaN-Studio 已更新，点击刷新」。会话 cookie 已经失效时，提示在终端执行 `nan web`。

---

## 7. 停止与重启命令

`nan server *` 与 `nan admin *` 的完整命令面见 [11 §3.5](11-cli-surface.md)；本节只定义每条命令的行为。

### 7.1 命令

| 命令 | 行为 |
|---|---|
| `nan server status` | 显示通道、home、pid、端口、运行时长、`version` 与 `buildId`、是否待重启、正在跑的节点/Run、已连接客户端数 |
| `nan server stop` | 忙时拒绝执行并列出正在跑的工作；空闲时执行停止流程 |
| `nan server stop --force` | 不管忙不忙，立即停止。被打断的步骤在下次启动时按 `onInterrupt` 处理 |
| `nan server restart` | 规则同 §6.3：空闲时直接重启，忙时询问 |
| `nan server start` | 前台启动；已有 server 在跑时报错，并打印它的 pid 和端口 |
| `nan server logs [-f]` | 查看或跟踪 server 日志 |

### 7.2 server 收到退出信号

SIGINT、SIGTERM，以及 Windows 上的 CTRL_BREAK，都按 `--force` 的方式执行停止流程。

### 7.3 停止流程

```text
1. 关闭监听端口，停止接受新连接和新指令
2. 中止所有正在执行的 Effect，并杀掉子进程树（防止留下孤儿进程）
3. flush 并关闭所有流式日志
4. 等待正在进行的 append 事务完成，然后关闭数据库
5. 删除 server.json
6. 进程退出（锁自动释放）
```

第 2 步中断的步骤不会在这次退出前写入任何事件，由下次启动时的 `host.recovered` 统一处理（[03 §6](03-persistence-and-recovery.md)）。

---

## 8. 日志

- 位置：`runtime/logs/server/<yyyy-mm-dd>.log`，JSON Lines 格式，每行一条（`ts`、`level`、`msg`、`ctx`）。
- 保留 14 天，可配置。
- 前台模式下同时输出到终端，以人类可读的格式显示。

---

## 9. 验收标准（R1，server / CLI 部分）

- **AC-S1 自动拉起**：没有 server 时执行任意 `nan` 命令，会自动拉起 server 并完成指令；之后 `server.json` 存在，`nan server status` 可以正常显示。
- **AC-S2 并发拉起**：同时启动 5 个 CLI，最终只存在 1 个 server 进程，5 个 CLI 都执行成功。
- **AC-S3 崩溃后的锁**：强杀 server 后，下一次执行 CLI 能立即拉起新的 server，不会因为锁残留而失败。
- **AC-S4 鉴权**：不带 token、token 错误、`Host` 不在白名单、`Origin` 与 server 不同源，这四种请求都会被拒绝；ticket 第二次使用或超过 60 秒后失效。
- **AC-S5 空闲时自动重启**：重新构建后（`buildId` 已变）执行 CLI，空闲的 server 会被自动替换，且不出现任何提示。
- **AC-S6 忙时询问**：有步骤在跑时 `buildId` 变化：
  - 选 `y`：server 被替换，该节点变为 `NODE_INTERRUPTED`；
  - 选 `N`：CLI 能继续使用，步骤结束后 server 自动完成重启。
- **AC-S7 永不自动退出**：没有任何客户端连接、也没有任务时，server 持续运行 24 小时不退出。
- **AC-S8 停止**：忙时 `nan server stop` 会拒绝执行；`--force` 停止后没有遗留子进程，`server.json` 已被删除。
- **AC-S9 磁盘替换不影响运行**：server 运行期间删除并替换整个程序目录（包括 `dist/web`），已打开的页面和新打开的页面都能正常加载，并且与 server 的 `buildId` 一致；server 的各项功能不受影响。
- **AC-S10 通道**：通道相关的用例见 12 §9（AC-I1..I7）。

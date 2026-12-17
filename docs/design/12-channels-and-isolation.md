# 12 · 运行通道与本机多实例隔离

> 依赖：[04](04-server-and-cli-lifecycle.md)、[09](09-gateway-protocol.md)、[10](10-configuration-and-agents.md)。从 R1 起生效（R0 只有 memory 模式，没有 home、端口和 cookie）。
> 来源：[research/local-multi-channel-isolation.md](../research/local-multi-channel-isolation.md)。本文是收敛后的权威规格，与调研不一致处以本文为准。
> 范围：正式版、源码开发版、自动化测试三者在同一台机器上同时运行时，如何做到不串库、不误杀、不串登录态。与日常测试画面对齐见 [14 §2](14-testing.md)。

---

## 1. 日常三轨与设计入口

开发者本身就是核心用户。同一台机器上允许三件事并行：

| 角色 | 入口 | 默认 home | 默认端口 |
|---|---|---|---|
| 正式版（干活） | 全局 `nan` | `~/.ns` | `47120` |
| 开发版（dogfood / 调试本仓库） | `pnpm nan …`（可自设别名 `nan-dev`） | `~/.ns-dev` | `47220` |
| 自动化测试 | `pnpm test:…` → `TestSandbox` | 临时目录（必须显式） | `0` |

人脑只记：干活用全局 `nan`；调试本仓库用 `pnpm nan`；跑自动化用 `pnpm test:…`；开网页用 `nan web` / `pnpm nan web`（dev 顶栏有 `[DEV]`）。**不要**为图省事把 `NAN_STUDIO_HOME` 指到正式版目录。

### 1.1 五幕「差点翻车」→ 保险丝

| 幕 | 差点发生的事 | 挡住它的机制 |
|---|---|---|
| 1 · 漏设 home | 开发/测试 CLI 读到正式版 `server.json`，空闲时按 `buildId` 静默换掉正式 server，甚至迁正式库 | §5 home 护栏：非 prod 指向正式 home → `HOME_FORBIDDEN`；通道默认 home 拆开 |
| 2 · 通道不同还连 | 开发 CLI 硬指正式端口，或伪造 `server.json` | §3 握手第 0 层：`channel` 不同 → `CHANNEL_MISMATCH`，退出码 4，**绝不**进入 04 §6.3 自动重启 |
| 3 · Agent 带坏凭证 | 正式版 Agent 在仓库里跑 `pnpm nan`，继承了正式版 `NAN_STUDIO_TOKEN` | §4 凭证绑通道：`NAN_STUDIO_CRED_CHANNEL` 对不上 → 整包忽略继承凭证，按自己 home 发现 |
| 4 · 浏览器串登录 | 同开 prod/dev 两个标签，cookie 互踢（RFC 6265 §8.5 不按端口隔离） | §6 cookie 名 `nan_sid_<channel>_<port>`；dev Web 顶栏 `[DEV]` |
| 5 · 测试毁现场 | 测 worktree 写进真仓、读宿主 gitconfig、Windows 孤儿锁目录 | §7 `TestSandbox`：临时 home、屏蔽 Git 配置、假 CLI、结束杀进程树（14） |

### 1.2 事故对照（实现核对用）

| # | 事故 | 触发路径 |
|---|---|---|
| 1 | 开发版或测试 CLI 杀掉并替换正式版 server | 漏设 `NAN_STUDIO_HOME` → 读到正式版 `server.json` → `buildId` 不同且 server 空闲 → 04 §6.3 静默重启，并可能触发正式库的 schema 迁移 |
| 2 | 正式版 Agent 把开发版 CLI 带进正式版 server | 正式版里的 Agent 在开发 nan-studio 本身，继承了 `NAN_STUDIO_URL` / `NAN_STUDIO_TOKEN`（09 §8.1），再执行 `pnpm nan …` 或跑测试：开发版 CLI 用继承来的凭证直接连正式版 |
| 3 | 浏览器登录态互相覆盖 | cookie 不按端口隔离（RFC 6265 §8.5），`127.0.0.1` 上所有端口共用一个 cookie jar |
| 4 | 测试污染真实仓库与宿主 Git | 测试跑在真实仓库上，或读到宿主 `~/.gitconfig`；dirty-carry 的 stash、worktree 元数据写进真实仓库 |
| 5 | Windows 孤儿进程锁住目录 | 测试异常退出后残留 `node.exe` 及其子进程树，占住 SQLite WAL 与临时目录，后续 `fs.rm` 报 `EBUSY` / `EPERM` |

---

## 2. 三个通道

```ts
// packages/protocol/src/system/build.ts
export type RuntimeChannel = 'prod' | 'dev' | 'test';
```

### 2.1 通道怎么定

| 来源 | 通道 |
|---|---|
| 发布包（[13](13-release-and-self-update.md)）构建时注入的常量 `BUILD_CHANNEL` | `prod` |
| 从仓库源码构建运行（`pnpm build` 后的 `dist`） | `dev` |
| 环境变量 `NAN_STUDIO_CHANNEL` | 覆盖上面两项，取值必须是三者之一，否则启动报错 |

- `NAN_STUDIO_CHANNEL=test` 只由测试工具（§6 `TestSandbox`）注入。
- 自更新的端到端测试需要把发布包当作 `prod` 跑在沙箱里（13 §7），所以允许 `prod` 搭配显式的非默认 home。

### 2.2 七个隔离维度

| 维度 | `prod` | `dev` | `test` |
|---|---|---|---|
| 默认 home | `~/.ns` | `~/.ns-dev` | **没有默认值**，必须显式设置 `NAN_STUDIO_HOME` |
| CLI 入口 | 全局 `nan` | `pnpm nan …`；可以自行设置别名 `nan-dev` | `node <产物>/cli.js`，不依赖 `PATH` |
| 默认端口 | `47120` | `47220` | `0`（由操作系统分配） |
| 会话 cookie | `nan_sid_prod_<port>` | `nan_sid_dev_<port>` | `nan_sid_test_<port>` |
| 视觉标识 | 无 | Web 顶栏显示 `[DEV]` 徽章，使用独立的 favicon 配色 | Playwright 每个用例使用独立的 `BrowserContext` |
| Git / 外部 CLI | 真实仓库、宿主 Git、真实外部 CLI | **约定、不强制**：日常调试优先用专用沙箱仓；允许 `pnpm nan` 登记真实业务仓做 dogfood（不因 rootPath 与 prod 相同而拒绝） | 在临时目录里现建 Git 仓，屏蔽宿主配置，外部 CLI 用替身（14 §5） |
| 进程寿命 | 常驻（D24） | 同 prod；需要前台运行时用 `nan server start` | `TestSandbox` 登记全部进程，用例结束时强杀整棵进程树 |

- 端口优先级：`NAN_STUDIO_PORT` 环境变量 > `settings.server.port` > 上表中按通道的默认值。端口被占用时仍按 04 §3.3 回退到随机端口。
- `dev` 绝不默认使用 `47120`，否则正式版没在运行时，开发版会抢走这个端口，正式版只能落到随机端口上。
- **dev 与业务仓**：不做「禁止与 prod 相同 `rootPath`」的硬拦截——开发者本人就是用户，强制会妨碍 dogfood；靠 `AGENTS.md` / 角色提示词提醒即可。测试通道仍由沙箱强制隔离。

---

## 3. 硬保险丝一：握手校验通道

`BuildInfo` 增加 `channel` 字段（04 §3.1）：

```ts
export interface BuildInfo {
  readonly channel: RuntimeChannel;
  readonly version: string;
  readonly buildId: string;
  readonly protocol: { readonly major: number; readonly minor: number };
}
```

规则（作为 04 §6.2 的第 0 层，先于协议版本与 `buildId` 比较）：

1. CLI 握手拿到 `HelloResponse` 后，**第一步**比较自己的 `channel` 与 `server.build.channel`；
2. 两者不同时，以退出码 `4`（「连不上或拉不起 server」，[11 §5](11-cli-surface.md)）、错误码 `CHANNEL_MISMATCH` 退出，打印双方的 `channel`、home 和端口；
3. **绝不进入 04 §6.3**：不自动重启，也不降级连接。`--restart-server` 同样无效；
4. Web 端：页面由 server 自己提供，通道天然一致，这里不需要校验。

---

## 4. 硬保险丝二：继承凭证的通道绑定

09 §8.1 注入 Agent 子进程的环境变量增加一项：

| 变量 | 值 |
|---|---|
| `NAN_STUDIO_CRED_CHANNEL` | 签发凭证的 server 所在的通道 |

CLI 的取舍规则：

| 情况 | 行为 |
|---|---|
| 有 `NAN_STUDIO_TOKEN`，且 `NAN_STUDIO_CRED_CHANNEL` 等于自己的通道 | 按 09 §8.1 使用临时凭证 |
| 有 `NAN_STUDIO_TOKEN`，但通道不同或缺少 `NAN_STUDIO_CRED_CHANNEL` | **忽略**全部继承来的 `NAN_STUDIO_URL` / `NAN_STUDIO_TOKEN` / `NAN_TURN_ID`，按自己的 home 走 04 §3.2 正常发现；向 stderr 输出一行提示 |
| 使用凭证握手时发现 server 的通道与自己不同 | 按 §3 报 `CHANNEL_MISMATCH`（兜底，防止环境变量被篡改） |

这样，正式版 Agent 在 nan-studio 仓库里执行 `pnpm nan …` 时，连的是开发版自己的 server；执行全局的 `nan …` 时，才使用正式版的临时凭证。

---

## 5. 硬保险丝三：home 解析护栏

所有组件都通过 runtime 的唯一入口 `resolveStudioHome(env, channel)` 取得 home：

```ts
function resolveStudioHome(env: Env, channel: RuntimeChannel, flagHome?: string): Result<string, StudioError> {
  const prodHome = canonical(path.join(os.homedir(), '.ns'));
  const legacyProdHome = canonical(path.join(os.homedir(), '.nan-studio'));
  const raw = flagHome ?? env.NAN_STUDIO_HOME;          // 优先级：--home > NAN_STUDIO_HOME > 通道默认（11 §4.1）
  const explicit = raw ? canonical(raw) : undefined;

  if (channel === 'test' && !explicit) return err('HOME_REQUIRED');
  const home = explicit ?? defaultHomeFor(channel);   // §2.2
  if (channel !== 'prod' && (isSameOrInside(home, prodHome) || isSameOrInside(home, legacyProdHome))) {
    return err('HOME_FORBIDDEN');
  }
  return ok(home);
}

/** 目标路径尚不存在时，也要穿透父级 junction / 软链 / 8.3 短名 */
function canonical(p: string): string {
  const resolved = path.resolve(p);
  let cursor = resolved;
  const missing: string[] = [];
  while (cursor !== path.dirname(cursor) && !fs.existsSync(cursor)) {
    missing.unshift(path.basename(cursor));
    cursor = path.dirname(cursor);
  }
  const realRoot = fs.existsSync(cursor) ? fs.realpathSync.native(cursor) : cursor;
  const joined = missing.length === 0 ? realRoot : path.join(realRoot, ...missing);
  return process.platform === 'win32' ? joined.toLowerCase() : joined;
}

// isSameOrInside：用 canonical 后的值比较，前缀判断以路径分隔符为界
```

- 判断只看 `channel`，**不嗅探 `VITEST` 等测试框架变量**，生产代码不感知测试框架。
- Windows 路径不区分大小写，而且可能经过 junction 或 8.3 短名；`canonical` **向上回溯到最近已存在的祖先**再 `realpathSync.native`，再拼回尚未创建的后缀。这样即使 `~/.ns` 尚未创建，或有人传入 `<junction_to_prod>/new_subdir`，也无法绕过 `HOME_FORBIDDEN`；同时保留对旧版 `~/.nan-studio` 的兼容拦截与迁移中文提示。
- 失败时 server 拒绝启动，CLI 以退出码 `1`（本地拦下，11 §5）退出，打印解析出的路径。memory 模式不解析 home，不受影响。

---

## 6. 硬保险丝四：浏览器 cookie

- 会话 cookie 名改为 `nan_sid_<channel>_<port>`（04 §4）。属性不变：`HttpOnly; SameSite=Strict; Path=/`。
- 作用：消除同一主机下不同端口之间的**互相覆盖**。
- 不解决的问题：浏览器仍会把 prod 的 cookie 发给 `127.0.0.1` 上的任意端口。在本机信任模型（D14、09 §8.3）下可以接受；cookie 本身随 server 重启失效（token 每次启动都重新生成）。
- 端口随机回退导致 cookie 名变化时，旧 cookie 自然失效，不需要清理。

---

## 7. 测试沙箱 `TestSandbox`

`tests/sandbox`（含 `tests/fakes`）声明为仓库内部私有 workspace 包 `@nan-studio/test-sandbox`（`private: true`，允许依赖 `protocol`、`sys-ops`、`client`），是全仓唯一豁免 `node:child_process` 与 `fs.mkdtemp` 禁令的模块。T2–T4 测试（[14](14-testing.md)）**只能**通过它申请环境（各业务包通过 `devDependencies` 引用它运行 T2，兼容 `tsconfig` `composite: true`）。其余所有测试文件与 `tests/e2e/**` 均禁止直接调用 `spawn` 或自建临时目录（由 01 §10 与 15 §4 的编译与 lint 规则锁死）。

日常画面见 [14 §2](14-testing.md)：自动化测试环境 = **一次性沙箱**，不是长期安装的「测试 Studio」；与 `pnpm nan` dogfood、正式版 `nan` 分家。

### 7.1 对外接口（窄 Options，禁止改宿主 `process.env`）

```ts
// @nan-studio/test-sandbox
export type RuntimeChannel = 'prod' | 'dev' | 'test';

export interface CreateTestSandboxOptions {
  readonly channel?: RuntimeChannel; // 默认 'test'；仅自更新用例可显式 'prod'（13 §7）
  readonly envOverrides?: Readonly<Record<string, string>>; // 仅允许白名单键或文档列出的测专用键（如 NAN_FAKE_SCRIPT、NPM_CONFIG_*）
  readonly fakeEngines?: boolean; // 默认 true：PATH 前置 tests/fakes/engines
}

export interface ChildHandle {
  readonly pid: number;
  readonly procStartAt: number; // 对齐 03 §3.3，防 PID 复用误杀
  wait(): Promise<{ code: number | null }>;
  kill(): Promise<void>;
}

export interface TestSandbox {
  readonly root: string;
  readonly home: string;
  readonly env: Readonly<Record<string, string>>; // 只读视图；改环境只能在 create 时传入
  spawnCli(args: readonly string[], opts?: { cwd?: string }): ChildHandle;
  spawnServer(opts?: { args?: readonly string[] }): ChildHandle;
  createGitRepo(name: string): Promise<string>; // 落在 <root>/repos/<name>
  dispose(): Promise<void>;
}

export function createTestSandbox(
  opts?: CreateTestSandboxOptions,
): Promise<TestSandbox>;
```

- 用例不得直接改 `process.env` 或可变地改写 `sandbox.env`；需要假 registry / 假引擎场景时走 `envOverrides`。
- `channel: 'prod'` 仍落在临时 `NAN_STUDIO_HOME` 下，只改变 `BuildInfo.channel` 与相关行为，**绝不**指向 `~/.ns`。

### 7.2 目录与环境

- 根目录：`os.tmpdir()/nan-test-<pid>-<rand>/`，下设 `home/`、`repos/`、`worktrees/`、`npm-global/`；
- 子进程的环境以**白名单**构造，不从宿主环境透传：

| 变量 | 值 |
|---|---|
| `NAN_STUDIO_HOME` | `<root>/home` |
| `NAN_STUDIO_CHANNEL` | 默认 `test`；自更新用例可经 Options 设为 `prod`（13 §7） |
| `NAN_STUDIO_PORT` | `0` |
| `NAN_STUDIO_NO_UPDATE_CHECK` | `1` |
| `GIT_CONFIG_NOSYSTEM` | `1` |
| `GIT_CONFIG_GLOBAL` / `GIT_CONFIG_SYSTEM` | `/dev/null`（Git for Windows 会把它映射为 `nul`） |
| `HOME` / `USERPROFILE` | `<root>/home`，避免外部 CLI 替身读到真实账号 |
| `PATH` | 系统 `PATH`，`fakeEngines !== false` 时前置替身目录 |
| 删除 | 所有以 `NAN_` 开头的宿主变量（包括 `NAN_STUDIO_URL` / `NAN_STUDIO_TOKEN` / `NAN_TURN_ID` / `NAN_STUDIO_CRED_CHANNEL`） |

- 工作区配置中的 `worktree.baseDir` 锁定为 `<root>/worktrees`（07 §2.1）。

### 7.3 进程登记与清理

1. 经 `spawnCli` / `spawnServer` 及替身拉起的进程全部登记 `{ pid, procStartAt }`；
2. `dispose()`：先优雅停止，最多等待 2 秒，超时后杀掉整棵进程树。复用 sys-ops 的 `proc.killTree`（08 §6）：Windows 用 `taskkill /pid <pid> /t /f`，POSIX 杀进程组。拉起时 POSIX 加 `detached: true`；
3. `afterEach` 自动调用 `dispose()`；另外注册 `process.once('exit')`，同步清理仍在运行的进程树；
4. 删除目录用 `fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 })`，消除 WAL 句柄刚释放时偶发的 `EBUSY`。

---

## 8. 错误码

| 错误码 | 场景 |
|---|---|
| `CHANNEL_MISMATCH` | 握手时双方通道不同（§3、§4） |
| `HOME_REQUIRED` | `test` 通道未设置 `NAN_STUDIO_HOME` |
| `HOME_FORBIDDEN` | 非 `prod` 通道的 home 落在正式版 home 内 |
| `CHANNEL_INVALID` | `NAN_STUDIO_CHANNEL` 不是三个合法值之一 |

---

## 9. 验收标准（R1）

- **AC-I1 不误杀**：正式版 server 空闲运行时，开发版 CLI 带 `NAN_STUDIO_HOME=~/.ns`（或 `--home ~/.ns`）执行任意命令：返回 `HOME_FORBIDDEN`；不带 home 执行：连接或拉起的是 `~/.ns-dev` 下的 server。两种情况下正式版 server 的 `instanceId` 都不变。
- **AC-I2 握手**：用伪造的 `server.json` 让 `dev` CLI 指向 `prod` server，CLI 以 `CHANNEL_MISMATCH` 退出，server 不重启；带 `--restart-server` 时结果相同。
- **AC-I3 继承凭证**：在正式版 Agent 环境下（带 `NAN_STUDIO_*` 临时凭证）运行开发版 CLI，请求落在开发版 server 上，正式版的审计日志里没有这次调用。
- **AC-I4 cookie**：同一个浏览器先后登录 prod 和 dev 的 Web，两边的登录态都保持有效。
- **AC-I5 home 护栏**：在 Windows 上把 `NAN_STUDIO_HOME` 写成大小写不同的正式版路径，同样返回 `HOME_FORBIDDEN`。
- **AC-I6 沙箱清理**：强制让用例超时退出后，没有残留子进程，临时目录被删除；连续跑 20 轮，不出现 `EBUSY`。
- **AC-I7 宿主不受污染**：全量测试跑完后，宿主 `~/.gitconfig`、`~/.ns`、正式版 server 的状态全部保持不变（由 CI 前后比对校验）。

# GitHub 对标调研：npm 单包发布与自我更新（`nan update`）

> [!NOTE]
> **状态：已收敛进 [design/13-release-and-self-update.md](../design/13-release-and-self-update.md)，纳入第一版（R1）。** 本文保留为调研记录，不再维护；口径（分层 7+3、模块数、行号锚点、命令名等）以 design 文档为准。

> 本文为 NaN-Studio R1/发版前的专项调研结论，配套文档：
> - [TS 工程规范与 GoF 设计模式实践](ts-standards-and-gof-practices.md)
> - [自动化测试体系与按模块最小测试范围](automated-testing-and-impact-selection.md)
> - [测试 / 开发版与正式版本机隔离](local-multi-channel-isolation.md)
>
> 目标：让正式版用户可通过 `nan update` 基于 npm 体系实现安全、跨平台（含 Windows）、兼容内网/镜像源且不误中断在跑任务的自我更新，并能离线完成端到端自动化测试。

---

## 1. NaN-Studio 实现 npm 自更新的 4 个核心难点

1. **Windows 目录文件锁（`EBUSY` / `EPERM`）**：正式版常驻 `server` 与当前执行的 `nan` CLI 都在全局 `node_modules/<pkg>/` 中运行；Windows 对打开中的文件句柄与运行中目录极其敏感，直接原地 `npm install -g` 极易失败或留下残缺安装。
2. **忙时覆写导致在跑任务崩溃**：若旧 `server` 正在执行 Agent 任务，直接覆写全局目录会导致后续懒加载模块或 `apps/web` 静态资源与内存中旧进程不匹配。
3. **开发版 / 测试版防误刷**：源码开发态（`dev`）或测试态（`test`）执行自更新必须被阻断，否则会覆盖本机全局正式版。
4. **7+3 Monorepo 的发布复杂度**：将 7 个内部包 + CLI + Web 拆成 9 个公开 npm 包发布，全局安装容易出现版本漂移和 peer 依赖问题。

---

## 2. GitHub 标杆项目对标

| GitHub 标杆项目 | 核心实现方式 | 映射到 NaN-Studio |
|---|---|---|
| [`vercel/vercel`](https://github.com/vercel/vercel) | 识别实际安装所用的包管理器（`npm` / `pnpm` / `yarn` / `bun`），拼装对应的全局升级命令并执行 | 探测全局安装路径与 `npm_config_user_agent`，调用对应包管理器升级，权限不足时回退打印可执行命令 |
| [`pnpm/pnpm`](https://github.com/pnpm/pnpm)（`self-update`） | 明确区分环境上下文、版本解析、校验与目标切换；Windows 侧严格处理自替换锁问题 | 区分 `prod` 与 `dev`/`test` 通道；Windows 下采用「停 server + 分离式临时升级脚本」规避 `EBUSY` |
| `tsdown`（Rolldown）单包 CLI 发布实践 | Monorepo 开发期多包分离，发布期打成单 npm 包（`noExternal` 内联内部 workspace 包 + 拷入静态 Web 资产）+ GitHub Actions `npm publish --provenance` | 内部保持 7+3，对外只发 1 个包（如 `nan-studio` / `@nan-studio/cli`），内嵌 `dist/web/` 静态资源与构建期固定 `buildId` |
| `update-notifier` 通用实践 | 后台非阻塞检查 + 本地缓存 TTL（12–24h）+ 超时快速静默失败 + CI/非交互自动关闭 | 缓存写入 `runtime/update-check.json`，遵循用户自己的 npm registry 配置，零启动阻塞 |

---

## 3. 发布形态：Monorepo 7+3 → 对外单个 npm 包

- **开发期**：维持 7+3 pnpm workspace + TS Project References 直接解析源码（D6）。
- **发布构建流水线**：
  1. 构建 `apps/web` 纯静态资源，输出至发布包 `dist/web/`；
  2. 用 `tsdown`（`noExternal: [/^@nan-studio\//]`）打包 `cli`、`server` 及内部 6 包为 ESM 入口（`dist/cli.js`、`dist/server.js`），并在编译期注入固定常量：
     - `BUILD_CHANNEL = 'prod'`
     - `BUILD_VERSION = <package.json semver>`
     - `BUILD_ID = <release sha / build hash>`（与 [04-server-and-cli-lifecycle.md §6.1](../design/04-server-and-cli-lifecycle.md#L148-L152) 对齐）
  3. **零原生 C++ 依赖优势**：由于底座选用 Node ≥ 24.15 内置 `node:sqlite`（D15），无需 `better-sqlite3` / `node-gyp`，跨平台 `npm install -g` 无需本地编译环境；
  4. **供应链与渠道**：通过 GitHub Actions 开启 `id-token: write` 使用 `npm publish --provenance` 发布；支持 `latest`（稳定）与 `beta`（预览）两个 npm dist-tag。

---

## 4. `nan update` 命令设计与执行协议

### 4.1 CLI 命令面

```text
nan update                     # 升级到当前轨道最新版（默认 latest）
nan update --check             # 仅检查是否有新版本（支持 --json，不做修改）
nan update --version <semver>  # 安装指定版本（兼作降级与回滚手段）
nan update --tag <latest|beta> # 切换发布轨道
nan update --force             # 若 server 忙，强制停止并中断在跑任务后升级
```

### 4.2 非阻塞后台版本检查
- **触发条件**：仅当 `channel === 'prod'`、交互式 TTY、非 CI、且未设 `NAN_STUDIO_NO_UPDATE_CHECK=1` 时启用。
- **缓存与超时**：读取 `runtime/update-check.json`（TTL 默认 12–24 小时）；过期时异步请求当前用户配置的 npm registry（优先读 `NPM_CONFIG_REGISTRY` 与 `npm config get registry`，**不写死 `registry.npmjs.org`**，兼容镜像与私服），超时 ≤ 1.5s，失败静默忽略，绝不拖慢命令启动。
- **展示方式**：有新版时在当前命令输出末尾追加一行弱提示，不弹窗、不打断脚本解析。

### 4.3 安装来源探测与通道保护
执行 `nan update` 时，先检测运行上下文（`channel` + `fs.realpathSync(process.argv[1])` + `npm_config_user_agent`）：

| 识别到的运行来源 | 处理策略 |
|---|---|
| `dev`（本地 git 源码）或 `test` 通道 | **硬拒绝**，提示 `当前为源码/测试环境，请执行 git pull && pnpm build` |
| `npm` / `pnpm` / `yarn` / `bun` 全局安装 | 选择对应的全局安装命令（如 `npm install -g <pkg>@<ver>`、`pnpm add -g <pkg>@<ver>`） |
| `npx` / `pnpm dlx` 临时执行或目标目录无写权限 | 拒绝原地更新，直接输出可复制执行的手动命令 |

### 4.4 与常驻 Server 协同 + Windows 防锁流程

```text
1. 查询目标版本（遵循当前 npm registry）：
   - 已是目标版本 → 直接退出（0）
2. 握手查询本机 server 状态（GET /api/hello，且先过 channel 一致性校验）：
   - server 忙（存在 runningNodes / runningRuns）：
     · 未带 --force → 列出正在运行的任务并拒绝更新（避免覆写破坏旧进程）
     · 带 --force   → 执行 nan server stop --force，等待进程退出与 studio.lock 释放
   - server 空闲：
     · 执行优雅停止（nan server stop），释放目录句柄与 studio.lock
   - server 未运行：直接进入下一步
3. 执行全局安装：
   - POSIX：前台流式执行 <pm> install -g <pkg>@<targetVersion>
   - Windows：为彻底规避正在运行的 CLI 自身锁定全局目录（EBUSY/EPERM）：
     ① 在 os.tmpdir() 写入极短的独立更新脚本（.cmd / .mjs）；
     ② 脚本逻辑：轮询等待当前 CLI PID 退出（≤ 3s）→ 执行 <pm> install -g <pkg>@<targetVersion>
        → 执行新版 nan --version 校验 → 自删临时脚本；
     ③ 主 CLI 以 detached 模式启动该更新脚本并立即 exit(0) 释放全部文件句柄
4. 升级后恢复与数据库兼容：
   - 下次任意 nan 命令（或升级脚本末尾触发 nan server status）自动拉起新版 server；
   - 若新版包含 SQLite schema 升级，沿用 03 §2 自动先落盘 runtime/backups/studio-<时间戳>.db；
   - 若用户通过 --version 降级且库内 schema_version 高于旧版支持上限，server 拒绝启动并明确指明备份文件路径，防止损坏数据
```

---

## 5. 自更新的离线自动化测试方案（零公网依赖、零污染全局 npm）

在 T3 进程级测试中建立 `self-update` 模块用例，**全程离线运行，绝不触碰公网 npm 与本机全局目录**：

1. **微型本地 Mock npm Registry（约 30–50 行 `node:http`）**
   - 测试前将构建产物通过 `npm pack` 打成两份测试包：`0.1.0` 与 `0.2.0`（含不同 `buildId`）；
   - 本地 `127.0.0.1:0` HTTP 服务按标准 npm registry 协议返回包元数据（`dist-tags`、`versions`、`dist.tarball`、`dist.integrity` SHA-512）并提供 `.tgz` 下载。
2. **完全隔离的全局安装沙箱**
   - 在 `TestSandbox` 的临时目录下注入：
     - `NPM_CONFIG_REGISTRY=http://127.0.0.1:<mockPort>`
     - `NPM_CONFIG_PREFIX=<tmpdir>/global-npm`
     - `NAN_STUDIO_HOME=<tmpdir>/home`
     - `NAN_STUDIO_CHANNEL=prod`
     - `PATH=<tmpdir>/global-npm/bin:...`（Windows 为 `<tmpdir>/global-npm;...`）
3. **必测验收用例（AC-U1..U5）**
   - **AC-U1 空闲升级**：旧版 `0.1.0` server 空闲运行 → `nan update` → 旧 server 停止 → 安装 `0.2.0` → 新 server 拉起且 `buildId` 变为 `0.2.0`；
   - **AC-U2 忙时保护**：`0.1.0` 有节点在跑 → `nan update` 默认拒绝且任务不受影响；加 `--force` 后任务按 `onInterrupt` 中断并完成升级；
   - **AC-U3 指定版本回滚**：`nan update --version 0.1.0` 正确降级（若遇高版本 schema 则拒绝启动并提示备份路径）；
   - **AC-U4 通道防误触**：`dev` / `test` 通道下执行 `nan update` 硬拒绝，Mock Registry 收到请求数为 0；
   - **AC-U5 离线不阻塞**：Mock Registry 不可达或超时时，后台版本检查静默降级，普通 CLI 命令耗时不受影响。

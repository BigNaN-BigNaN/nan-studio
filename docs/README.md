# NaN-Studio 设计总纲

> 本文是 NaN-Studio 设计文档的**唯一入口**。凡与本文冲突的文档以本文为准。
> 旧版文档已归档至 [legacy/](legacy/)，仅作素材参考，不再维护。

---

## 1. 我们在做什么

NaN-Studio 是一个**独立运行的多 Agent AI 工程协作平台**，从 `nan-dsh-plugin` 剥离重写，不保留任何 DSH 宿主耦合。

**North Star：黑盒自主推进，白盒可控验收。**
开发者给出需求或长线目标，系统按工作流驱动多个 Agent（外部 CLI 引擎或原生引擎）执行与自检。过程可观测但不打扰，只在关键决策点和最终交付处停下等人拍板：同意，或附意见打回。

**用户**：开发者本人与少量协作者。定位是个人/小团队工具，不是 SaaS。

**设计策略**：先把设计做完整再开工。不确定的地方靠调研补齐可行性，而不是砍掉功能。

---

## 2. 工程原则

1. **纯规则与编排分离**：`core` 只放纯函数（输入数据 → 输出数据）；所有异步、I/O、定时都在 `engine` 及以下各层。
2. **状态 = 事件折叠**：所有权威状态都由有序事件经 `evolve` 折叠得到；服务端和客户端用同一个 `evolve`。
3. **契约先行**：`protocol` 先于实现确定，各端只依赖 `protocol`。
4. **两条通道**：低频状态事件要求可靠、有序、持久化；高频流式输出允许合并、允许丢失、按偏移量补发。
5. **非法状态不可表达**：判别联合、`readonly`、Brand ID、显式 `Result`，不用 `any`。
6. **边界由编译器保证**：分层红线写进 `tsconfig` 和 lint，不靠口头约定。

---

## 3. 产品形态

| 端 | 定位 | 连接方式 |
|---|---|---|
| `apps/cli` | 终端客户端：日常直跑、脚本/CI、远端机器 | R0 只有 memory 模式；R1 起默认 attach 模式（连接常驻 server，没有就自动拉起），memory 保留给演示和测试。见 [04](design/04-server-and-cli-lifecycle.md) |
| `apps/web` | 可视化工作台：并行总览、步骤轨道、Diff/报告审阅、拍板 | 只依赖 `protocol` 与 `client`，经 HTTP + WebSocket 连 server |
| `apps/desktop` | **暂缓**。如果以后要做，只是一个复用 web 的壳 | 不在当前路线内 |
| IM 渠道 | 飞书 / 企微等 | **第一期不做**；日后为 server 上 `ChannelAdapter`，与 CLI/Web 平级（[21](design/21-channels-extensibility.md)） |

通信统一为 **HTTP + WebSocket**。

---

## 4. 编号与术语

### 4.1 标识体系（只保留这三套）

| 标识 | 含义 |
|---|---|
| **R0–R5** | 里程碑（Release） |
| **L0–L4** | 能力层级，自底向上：L0 底座 · L1 执行 · L2 Agent · L3 工作流 · L4 助理 |
| **模块名** | 领域模块一律用英文名（如 `workspace`、`agent-run`），不编号 |

### 4.2 术语表

| 术语 | 定义 | 层级 |
|---|---|---|
| **Workspace** | 一个被纳管的根目录，下挂 N 个受管仓（单仓时 N = 1，`relPath = '.'`） | L0 |
| **Lease** | 某个 Owner（Run 或 Work）对工作区隔离目录的租约 | L0 |
| **AgentRun**（Run） | 一段 Agent 会话，结构为 `Run → Turn[] → Part[]`，可以有多轮。所有 AI 执行都收敛到 Run | L1 |
| **Turn**（轮次） | Run 中的一轮。task 节点每执行一次对应一轮；`turnId` 由 Work 分配，用来识别过期结果和寻址流式帧 | L1 |
| **EngineDriver** | 执行引擎的统一契约（外部 CLI 适配器或原生 Loop），由 runtime 实现 | L1 |
| **Provider** | 原生 Loop 使用的模型 API 接入（`ProviderProfile`：别名、`baseUrl`、协议、密钥、模型列表）。对外部 CLI 引擎不适用，R3 起生效 | L1 |
| **AgentProfile**（Agent 定义） | 磁盘上的 Agent 定义文件（`agents/<id>.md`）：引擎、模型、人设、权限、超时；能力配装（Rules / Skills / MCP）在 R3 并入 | L2 |
| **Flow** | 工作流模板，分 Lite Flow（轻度流）和 Blueprint（重度蓝图） | L3 |
| **Work** | 一次工作流运行实例 | L3 |
| **Node** | FlowIR 中的一个顶点：task（执行）、gate（人工拍板）、branch / fork / join（控制）、start / end。界面上可以显示为「步骤」 | L3 |
| **FlowIR** | 所有编写格式（linear / lite / blueprint）编译后得到的统一图结构，启动时冻结进 Work | L3 |
| **Attempt** | 节点的一次执行尝试，每次启动（首次、重试、打回、循环、重跑）都新增一条 | L3 |
| **回跳边** | 指向前序节点的边。人工打回（reject）和条件循环（loop）都是回跳边，语义统一 | L3 |
| **黑板** | Work 的变量与文件（`vars` / `files`），以写入日志的形式做事件溯源 | L3 |
| **Stage** | 蓝图画布上的分组，只用于展示和导航，不参与状态机 | L3 |
| **Case** | 长线工作档案，下辖多个 Work，带 `CaseBrief` 与 `Timeline` | L4 |
| **Assistant**（助理） | L4 接口层与调度者，分 `WorkspaceAssistant` 与 `GlobalAssistant` | L4 |
| **Aggregate**（聚合） | 拥有独立事件流的领域实体（Work、Run、Lease、Case……） | 内核 |
| **Command / Signal** | Command 是客户端可发的公开指令；Signal 是 engine 内部回送的执行结果，客户端不可发 | 内核 |
| **Effect** | core 以数据形式描述、交由 engine 执行的副作用请求 | 内核 |
| **StreamFrame** | 流式通道上的帧，例如 Agent 吐字、日志行 | 内核 |

---

## 5. 分层与依赖（7+3）

```text
apps/       cli · web · (desktop 暂缓)
packages/   client    RemoteStudioClient：HTTP + WS 客户端（只依赖 protocol；Web 与 CLI 共用）
            server    HTTP + WS 网关、ChannelAdapter、唤醒调度、远端 Hub
            runtime   实现 engine 端口：子进程/引擎驱动、存储、日志、MCP 客户端
            engine    解释器：串行邮箱、持久化顺序、执行 Effect、广播；定义端口
            core      纯函数：decide / react（零 I/O、零定时器、零 Promise）
            protocol  类型契约 + evolve（零依赖；客户端也使用）
            sys-ops   无状态 OS / Git / FS / 进程指令 + nan-sys CLI（零内部依赖）
```

```mermaid
flowchart BT
  protocol --> core --> engine --> runtime --> server
  sysops["sys-ops"] --> runtime
  protocol --> client --> web["apps/web"]
  client --> cli["apps/cli"]
  server --> cli
  engine --> cli
  runtime --> cli
```

箭头含义：「被……依赖」。`apps/web` 只依赖 `protocol` 和 `client`；`apps/cli` 在 attach 模式下用 `client` 连接，并用到 `server` 里的拉起与发现逻辑，在 memory 模式下额外装配 `engine`。

**技术栈**：Node ≥ 24.15 · pnpm workspace · TypeScript strict · Biome · Vitest（+ fast-check、Playwright）· SQLite（`node:sqlite`）· tsdown（发布打包）。

各包能用什么、不能用什么，详见 [design/01-kernel-and-events.md §10](design/01-kernel-and-events.md)；编码约定与门禁见 [design/15-engineering-standards.md](design/15-engineering-standards.md)。

**对外形态**：内部 7+3，对外只发布一个 npm 包（含 `nan`、`nan-sys` 两个命令和 Web 静态资源），见 [design/13-release-and-self-update.md](design/13-release-and-self-update.md)。本机同时运行正式版、开发版与测试时按 `prod` / `dev` / `test` 三个通道隔离，见 [design/12-channels-and-isolation.md](design/12-channels-and-isolation.md)。

---

## 6. 模块目录

| 模块 | 层级 | 职责 | 主要所在包 | 首次落地 |
|---|---|---|---|---|
| `workflow` | L3 | FlowIR 编译器 + Work 解释器；linear → lite → blueprint | core + engine | **R0**（linear） |
| `sys-ops` | L0 | 无状态 Git/FS/进程原子指令（TS 函数 + CLI 双形态） | sys-ops | R1 |
| `agent-run` | L1 | EngineDriver → AgentRun：统一执行与续聊；外部 CLI 与原生 Loop 共用一套契约 | core + engine + runtime | R1（外部 CLI）/ R3（原生 Loop） |
| `gateway` | 横切 | server、HTTP 指令 / 查询、WS 多路订阅、客户端包、Agent 临时凭证、Hub 联邦路由；IM 渠道仅占位（[21](design/21-channels-extensibility.md)、[22](design/22-hub-federation-and-remote-workspace.md)） | server + client | R1（本地 server）/ R5（联邦） |
| `cli` | 横切 | `nan` 的命令树、公共参数、输出契约与退出码；`nan-sys` 另属 sys-ops | cli + client | R1 |
| `workspace` | L0 | 多仓建模、锁调度与租约、Worktree / shadow、合回、孤儿清理 | core + runtime + sys-ops | R1（direct/serial、资源锁）/ R2（worktree/shadow、合回） |
| `review` | 横切 | 两段式 Diff、decision_chain、增强信息块与 Web 验收台（非独立聚合） | protocol + runtime + server + `apps/web` | R2（[16](design/16-review-and-web.md)） |
| `config` | 横切 | 配置文件格式、三层作用域与解析、校验与热更新、版本迁移 | protocol + runtime + server | **R1**（settings / workspaces / agents） |
| `release` | 横切 | 运行通道与 home 解析护栏、单包发布构建、`nan update` 自更新与后台版本检查 | runtime + apps/cli + 构建脚本 | **R1** |
| `assets` | L0 | PromptTree / Rules / Skills / MCP 三层覆写；外部 CLI sync；原生经 `EngineDriver` 解耦接入 | protocol + runtime；原生实现在独立包 `@nan-studio/native-loop` | R3（[17](design/17-assets-and-native-loop.md)） |
| `agent-center` | L2 | Agent 管理面；单拉 = 与 Work 同构执行底座（Lease/锁/Diff），人↔单 Agent；可 handoff 给助理 | protocol + web + Run/Lease | R3（[18](design/18-agent-center-and-chat.md)） |
| `assistant` | L4 | 入口=`orchestrator`+builtin 提示词资产；答疑/规划资产/Case 拓扑活树；认领 handoff | protocol + runtime 资产 + Case；会话经 EngineDriver | R3 入口与资产 / R4–R5 Case（[19](design/19-assistant-and-case.md)） |
| `federation` | L4 | Hub 目录、A2/A3 `global_pos` 摘要拉取、Command 转发、H6 Diff 代理、A4 按需取产物 | protocol + server + cli + web | R5（[22](design/22-hub-federation-and-remote-workspace.md)） |

模块名同时是测试选测的单位：`tests/impact-map.json` 与本表一一对应（[design/14-testing.md §5](design/14-testing.md)）。新增模块时两处同时登记。

---

## 7. 里程碑

```mermaid
flowchart LR
  R0["R0 最小切片"] --> R1["R1 真实执行闭环"] --> R2["R2 可视化验收"] --> R3["R3 编排"] --> R4["R4 重度蓝图"] --> R5["R5 助理与联邦"]
```

| 里程碑 | 范围 |
|---|---|
| **R0** | protocol、core/work、engine（内存端口 + 模拟执行器）、CLI memory 模式的交互与 `--non-interactive`。规格见 [design/02-work-aggregate-r0.md](design/02-work-aggregate-r0.md)。**开工前置**：工程规范与门禁（`tsconfig` / Biome / 纯净度检查 / `pnpm check`、`AGENTS.md`、角色提示词同步，见 15）；T0 / T1 测试与 `test:affected` 骨架（14） |
| **R1（第一版，首次对外发布）** | sys-ops 子集、AgentRun 聚合与外部 CLI 引擎（agy / cursor / codebuddy / codex）作为 task 执行器、会话续接、配置文件与热更新、持久化与重启恢复、本地常驻 server（含本机鉴权与版本自动重启）、CLI attach 模式、工作区 direct/serial；**prod / dev / test 三通道隔离**（12）、**单包发布与 `nan update`**（13）、**T2 / T3 测试、`TestSandbox`、外部 CLI 替身与录制样本、三平台 CI、T4 基础设施**（14） |
| **R2** | Web 三屏验收台、Worktree 隔离与合回、两段式 Diff、decision_chain、增强信息块（[16](design/16-review-and-web.md)）；T4 完整 UI 用例 |
| **R3** | Agent 中心与单拉（[18](design/18-agent-center-and-chat.md)）、assets / PromptTree、**Lite FlowDocument**（[20](design/20-blueprint-and-flow-authoring.md)）、Provider；**原生 Loop 独立包**（[17](design/17-assets-and-native-loop.md)）；`orchestrator` 入口（[19](design/19-assistant-and-case.md)） |
| **R4** | Blueprint 源 + 画布侧车、引脚类型、黑板 / 条件回跳（运行语义见 [05](design/05-execution-model.md)，编写面见 [20](design/20-blueprint-and-flow-authoring.md)）、资产外部 CLI 同步；**Case 拓扑活树与画布交互**（`branch_*`/`join_*`、`canvas.isolation`、灰卡 draft） |
| **R5** | Assistant / Case 深化与 **Hub 联邦 + 远端工作区**（[22](design/22-hub-federation-and-remote-workspace.md)、H1–H12 / A1–A8）。**IM 渠道仍不做**，仅留 [21](design/21-channels-extensibility.md) 占位 |

---

## 8. 已定决策

| # | 决策 | 结论 |
|---|---|---|
| D1 | 打回目标 | 可以打回到任意前序 task，默认打回到最近的前序 task；具体语义见 05 §6 |
| D2 | R0 的 CLI 展示 | 轻量 ANSI + readline + `--non-interactive`，不引入 Ink |
| D3 | 首批外部引擎 | R1 一次接入 AGY、Cursor、CodeBuddy、Codex 四家（共用一个流解析器，修订了原先「AGY 再加一家」的结论） |
| D4 | 客户端状态同步 | 状态 + 增量事件 + 共享 `evolve` |
| D5 | 协议输入校验 | R0 手写类型守卫；R1 在 server 边界引入 zod |
| D6 | 包解析 | TS Project References，开发期直接解析源码，构建期 `tsc -b` |
| D7 | 执行节点命名 | 图中的顶点统一叫 `Node`，事件为 `node.*`；界面上可以显示为「步骤」（修订了原先「统一叫 Step」的结论） |
| D8 | 编号与术语 | 按本文 §4 |
| D9 | 里程碑 | 按本文 §7 |
| D10 | 拆分 core 与 engine | `engine` 为独立包，拓扑 6+3（D58 增加 `client` 后为 7+3） |
| D11 | 副作用表达 | core 产出 `Effect` 数据，engine 只负责解释执行，不写业务分支 |
| D12 | 事件溯源 | Work / Run / Case / Lease 全面事件溯源；LockScheduler 的事件只广播、不持久化 |
| D13 | 事件双通道 | `DomainEvent`（可靠有序）与 `StreamFrame`（合并、可丢、按偏移量补发）分离 |
| D14 | 本机安全底线 | 本地 server 只绑 `127.0.0.1`，连接需带启动 token，并校验 `Origin`；MCP 密钥用 `${env:X}` 引用 |
| D15 | 运行环境与驱动 | Node ≥ 24.15；SQLite 用 `node:sqlite`，外面包一层 `SqliteDriver`，`better-sqlite3` 作为备用 |
| D16 | 流式帧存储 | JSONL 文件 + SQLite 稀疏索引，不进数据库正文 |
| D17 | 中断恢复 | 重启时处于 `running` 的节点默认判为 `NODE_INTERRUPTED`、等人重试；可以按节点选择 `resume` / `rerun` |
| D18 | 落盘强度 | WAL + `synchronous=NORMAL` |
| D19 | 配置与回放 | 配置文件不做事件溯源；Work 启动时把用到的定义冻结进 `work.created` |
| D20 | 单写者锁 | `studio.lock` 是一个 SQLite 文件，用独占锁模式打开，崩溃时由操作系统自动释放 |
| D21 | 传输与端口 | CLI 与 Web 统一走 `127.0.0.1` 的 TCP；优先使用 47120 端口，被占用时回退到随机端口 |
| D22 | 鉴权 | token 每次启动重新生成并写入 `server.json`；浏览器用一次性 ticket 换 `HttpOnly` cookie；校验 `Host` 与 `Origin` |
| D23 | 版本不一致 | 按 `buildId` 判断。空闲时自动重启；忙时询问一次，拒绝则进入「待重启」，任务结束后由 server 自行重启 |
| D24 | server 寿命 | 永不自动退出，只有显式 `stop` 或系统关机时才停止 |
| D25 | CLI 模式 | 只有 attach（默认）和 memory 两种；只有 server 会写数据库 |
| D26 | Desktop | 暂缓，当前只做 Web |
| D27 | 执行模型 | 只有一种 IR（FlowIR）和一个解释器（Work 聚合）；linear / lite / blueprint 只是编写格式和编译 profile 不同 |
| D28 | R0 的形态 | R0 就采用图结构的状态与事件，只开放 task / gate / 顺序边 / reject 回跳 |
| D29 | 打回与循环 | 统一为回跳边，配合编译期算出的重置候选集；必须满足支配关系和同作用域；reject 不限次数，loop 必须设 `maxLoops` |
| D30 | 黑板 | 写入日志 + 重置时作废；文件按「节点@轮次」保存为不可变版本；人工写入不会被回跳作废 |
| D31 | 并行失败 | 默认其他分支继续跑；`fork` 上可以选配 `failFast` |
| D32 | Run 与 Turn | Run 是一段会话，可以有多轮；task 节点每执行一次对应一轮。`turnId` 由 Work 分配，过期结果按 `turnId` 判断；实际 `runId` 随结果 Signal 带回 |
| D33 | 会话续接 | task 配置 `firstRun`（默认新开，可 `continueFrom` 上游）与 `onRestart`（默认续接）；打回、重试、被连带重置都按 `onRestart`。引擎不支持、引擎不同或工作目录变了就退回新开，并记录原因 |
| D34 | 会话并发 | 一个 Run 同一时间只能有一轮在跑；可能并发的两个节点解析到同一会话时编译期报错 |
| D35 | Run 的通道分工 | 事件只放生命周期与权限；吐字和工具调用走流式帧；每轮的完整记录存为 blob。流式帧、`LogRef`、fsync、`processes` 都按轮 |
| D36 | Run 的重启恢复 | Run 只把进行中的轮次标为「中断」，不判失败，由 Work 的 `onInterrupt` 决定续跑还是失败 |
| D37 | 权限 | `read_only` / `auto` / `ask` 加规则，按引擎真实能力生效，做不到就报错。外部 CLI 只有前两档。等权限的事项进「待处理收件箱」，不改 Work 状态 |
| D38 | 引擎超时 | 空闲默认 30 分钟、总时长默认不限，都可以按 Agent 覆盖 |
| D39 | 租约归属 | Lease 聚合只承载隔离目录（worktree / shadow），owner 为 Work 或 Run，每个 (owner, 工作区) 最多一个活跃租约。串行锁只持有到连续执行段结束（没有 running / queued 节点时释放） |
| D40 | Worktree 拉起 | 默认显式拉起，未挂载时在主目录直跑；可声明 `autoMount`。Work 结束不自动销毁，等显式合回或释放 |
| D41 | 并行子 worktree | worktree 模式下同一 fork 有 ≥ 2 条分支涉及同一工作区时，按分支拉子 worktree；`join` 改为异步合回父 worktree，冲突且 AI 解决失败时 join 失败、可重试 |
| D42 | 合回 | 只保留一条流水线（快照 → 仓库级合回锁 → worktree 内追平 → verify → 落到目标分支，失败立即释放锁），默认 squash，只能显式触发 |
| D43 | 合回冲突 | 默认先开 Run 让 AI 解决，冲突标记清除后自动继续，否则停在 conflict 等人 |
| D44 | dirty-carry | 拉起 worktree 时默认 `move`：改动带入 worktree，主仓 stash 备份后清空 |
| D45 | 资源锁 | 显式 `requiredLocks` + 工作区规则匹配提示词，编译期算出、节点级抢放；R3 起原生 Loop 做到工具级 |
| D46 | Git 执行 | 统一在 sys-ops（异步 spawn、结构化结果、不吞 stderr）；按仓库串行写操作，处理残留的 `index.lock` |
| D47 | 孤儿 worktree | 启动时和手动刷新时扫描，标黄，由人选择快照后清理或强制清理（`nan workspace gc`），绝不静默删除 |
| D48 | sys-ops 结果信封 | `{ ok, status, data?, message?, diagnostics?, durationMs }`，状态集含 `locked` / `blocked` 等 10 种；除参数错误外从不抛异常，由 runtime 映射为错误码 |
| D49 | `nan-sys` CLI | 单一入口 `nan-sys <域> <指令>`，标准输出最后一行是结果信封，`--stream` 输出 NDJSON 进度；退出码 0 / 1 / 2 / 3 |
| D50 | shadow 文件链接 | 不允许退化为复制：文件软链失败即挂载失败，提示开启开发者模式；配置为 shadow 时提前探测 |
| D51 | shadow 拆除 | 只拆 worktree 根目录下的路径；逐项 `lstat`，链接只删链接本身；遇到意外的真实文件停下报告 |
| D52 | Agent 与 sys-ops | 不把 `nan-sys` 注入给 Agent；Agent 操作业务对象走 `nan` CLI → server（网关专题） |
| D53 | Git 默认值 | 超时读 10 秒 / diff 15 秒 / 写 60 秒 / push 120 秒；Windows 加 `core.longpaths=true`；未配置身份时用「NaN Studio」兜底重试一次 |
| D54 | 网关通道 | 写入与查询全走 HTTP；每个客户端一条多路复用 WebSocket，每个订阅先补发再接实时（按 `seq` / `offset` 去重），心跳 20 秒 |
| D55 | 慢消费者 | 只重置积压的那个订阅（`resync`），客户端按断点重新订阅；流式帧照旧可丢；整条连接只在 socket 积压超过 16 MB 时断开（修订了 01 原先「积压后断开」的结论） |
| D56 | HTTP 写入 | 业务指令统一 `POST /api/commands` + `Idempotency-Key`（内存保留 10 分钟）；配置写入走 `PUT /api/config/...` + `If-Match`，写文件后在 `config` 主题广播；错误为 `{ error: { code, message, details? } }` 配 HTTP 状态码 |
| D57 | 过时视图保护 | 人工指令带上看到的版本（节点指令带 `attempt`，黑板与租约带 `seenSeq`），不一致返回 `STALE_VIEW`；`work.cancel` 不带 |
| D58 | 客户端包 | 新增 `packages/client`（`RemoteStudioClient`），只依赖 protocol，Web 与 CLI 共用 |
| D59 | zod 位置 | zod schema 放 server，protocol 保持零依赖；每个 schema 配编译期类型相等断言 |
| D60 | Agent 调用 Studio | 每轮签发临时凭证（`NAN_STUDIO_URL` / `NAN_STUDIO_TOKEN`），本轮结束即作废，只有白名单权限；拍板、打回、重试、合回、释放租约、权限裁决永不开放。定位为防误操作的护栏，不是安全边界 |
| D61 | 配置格式 | Agent 用 Markdown + YAML 头，正文即人设；`settings`、`workspaces`、`flows` 用 JSON |
| D62 | 配置作用域 | 工作区 > 全局 > 内置三层，同 id 整份覆盖；取消「到所有工作区里按 id 找」的兜底，当前上下文找不到就是 `AGENT_NOT_FOUND` |
| D63 | 配置热更新 | 监听文件 + 300 ms 防抖重载；坏掉的那一项标为不可用并给诊断，不沿用旧版本、也不回退到其他层；`settings` 非法键回落默认值且 server 照常启动；另提供 `nan config reload` |
| D64 | 默认权限 | Agent 未写 `permission` 时为 `read_only`，要改代码必须显式写 `auto`；不提供全局放宽开关 |
| D65 | 模型假名 | 假名表只在 `settings.json`；Agent 用 `@名字` 显式引用，其他写法一律当作具体模型 id；`@名字` 找不到时报诊断、Agent 不可用，不退回默认模型 |
| D66 | 节点级覆写 | task 节点只能覆写 `model` / `permission` / `timeouts`；`engine` 与人设不可覆写，要换就换 Agent（它们决定会话能否续接） |
| D67 | 内置 Agent | R1：`researcher` / `developer` / `reviewer`。R3 起增加 `orchestrator`（流程编排师）= 产品「助理」唯一入口，合并旧「编排师+规划师」；能力靠 **builtin 提示词/assets**；编辑内置=另存覆盖（10 §10、19） |
| D68 | 配置版本 | 每个文件都带 `schemaVersion`；读取时在内存里迁移到最新版、不回写，只有保存时才写成新版；比程序更新的版本该项不可用（`settings` 降级为默认值但仍启动） |
| D69 | CLI 命令面 | 域名式 `nan <域> <动作>`（work / config / workspace / engine / server / admin / web / update）；`run` 域留给 R3 的 AgentRun，R0 的 `nan run <scenario>` 改名 `nan demo`；不设 `agent` 域，合并进 `nan config` |
| D70 | CLI 输出与退出码 | `--json` 时 stdout 全为 NDJSON、最后一行是结果信封（与 `nan-sys` 同一形状）；退出码 0 成功 / 1 用法 / 2 已送达但非期望终态 / 3 等人工 / 4 连不上 server |
| D71 | CLI 模式 | memory 只对 `demo` 与 `config validate` 成立，其余 attach-only；`--home` 优先于 `NAN_STUDIO_HOME`，memory 下忽略 |
| D72 | 图片输入 | R1 支持。入口是 `nan work new --attach` → `input.attachments = Attachment[]`（`BlobRef` 形状不变）→ `ResolvedInput.kind = 'blob'`；引擎能力 `images` 取 `native` / `via_file` / `none` 三值，`none` 报 `IMAGES_UNSUPPORTED` 不静默丢图 |
| D73 | 图片限制 | 单张 ≤ 20 MB、单轮 ≤ 8 张、合计 ≤ 64 MB、mime 限 png/jpeg/webp/gif；超限报错不截断；R1 为常量，不进 `settings` |
| D74 | 开发批次 | B0 工程底座 → B1 protocol/core 内核 → B2 core-work/engine/CLI memory（=R0）→ B3 持久化 / B4 server+gateway+client / B5 sys-ops+workspace+agent-run+四家 CLI（可并行）→ B6 配置与内置 Agent；每批以 `pnpm check` 绿 + 该批 AC 全绿为闸门；第一版（R1）还包括：测试基础设施（D83）与工程门禁（D84）从 B0 起每批补齐，通道隔离（D75–D79）随 B4，单包发布与 `nan update`（D80–D82）作为 B7，在 R1 发版前完成 |
| D75 | 运行通道 | `prod` / `dev` / `test` 三个通道，写入 `BuildInfo.channel`；日常入口为全局 `nan` / `pnpm nan` / `pnpm test:`（12 §1）；握手时先比较通道，不同就报 `CHANNEL_MISMATCH` 退出，绝不触发 D23 的自动重启（12 §3） |
| D76 | 默认 home 与端口 | prod：`~/.ns`、47120；dev：`~/.ns-dev`、47220；工作区层 `<root>/.ns/`；test：必须显式指定 home，端口 0。非 prod 通道不能指向正式版 home（含兼容保护旧 `~/.nan-studio`）；`canonical` 对尚不存在的路径向上找已存在祖先做 realpath 再拼后缀（12 §5）。dev 登记业务仓为约定不强制（12 §2.2） |
| D77 | 继承凭证的通道绑定 | 临时凭证附带 `NAN_STUDIO_CRED_CHANNEL`；CLI 只有在通道一致时才使用继承来的凭证，否则忽略并按自己的 home 发现（12 §4） |
| D78 | 会话 cookie | 名为 `nan_sid_<channel>_<port>`，消除同主机不同端口之间的覆盖（RFC 6265 §8.5） |
| D79 | 运行期不读程序包 | Web 资源启动时载入内存；服务端产物不懒加载；server 的 cwd 不在包目录内（04 §3.4） |
| D80 | 发布形态 | 内部 7+3，对外只发一个 npm 包（tsdown 内联、单文件入口、`dist/web`、零原生模块），带 provenance，`latest` / `beta`；`package.json#nanStudio` 含 `dbSchema`、按五类拆分的 `configSchema`、`protocol.{major,minor}`（13 §2） |
| D81 | `nan update` | 日常五幕：空闲升 / 忙时热装待重启 / `--force` / 降级预检 / 非 prod 硬拒（13 §1）；`update.lock`；`--check` 不等锁；`--restore-backup` 在持锁后执行；Windows 分离更新仅当父进程为 `cmd.exe` 才等父退出；`update-result.json` 固定字段，`--json` 时提示走 stderr（13 §4–§5） |
| D82 | 后台版本检查 | 只在 prod、交互式 TTY、非 CI 时启用；缓存 24 小时，超时 1.5 秒，失败静默；`--json` / `--non-interactive` 不提示（13 §6） |
| D83 | 测试日常画面与选测 | 以「同机三轨 + 五幕日常路径」为入口（自动化 vs dogfood 分家）；T0–T4 五层；`TestSandbox` 窄 Options 为唯一 spawn 入口；`test:affected` 含未提交改动，命中 e2e 时默认先 `build:release`；`impact-map` 三层选测；占位模块允许 `tests: []`；CI/日常绝不调真实模型，外部 CLI 用替身+录制样本（14） |
| D84 | 工程门禁与日常画面 | 日常五幕（写核 / 写壳 / affected / check / dogfood）；`pnpm check` = typecheck → `biome check`（只验格式不 write）→ boundaries → `test:fast`；另提供 `pnpm format`；git hook 推荐不强制；不另建 `coding-standards.md`，权威在 15；`AGENTS.md` 为 B0 产物（15） |
| D85 | Review 与 Web 验收 | review **不是**事件聚合；两段式 Diff（summary → file）；决策链为 Work gate 事件投影；增强信息块仅 text/markdown/blob；Web 三屏（总览 / Work / Lease）；R2 交付，R1 仅静态页 AC-I4（16） |
| D86 | 资产一份 + 原生硬解耦 | assets 只在 Studio 解析；外部 `via_assets_sync` / 原生吃 Turn 数据；**`@nan-studio/native-loop` 独立包**，禁止依赖 core/server/apps/assets 文件布局；Studio 仅薄适配器 + `EngineDriver`；Provider 配置在 settings、协议实现在 Loop；sync 失败不静默（17） |
| D87 | 单拉同构 + 转交助理 | 单拉不是瘦聊天框：复用 Run + Lease/锁/sys-op/Diff，仅调度变为人↔单 Agent；`turnId` 由 Run 在 `run.send` 时分配；R3 `run.handoff` 先落 draft Work，R5 由助理认领展开（18） |
| D88 | 编排师=助理入口 | 产品助理 = 内置 Agent `orchestrator` + builtin 提示词资产；三责（答疑/规划 Agent·Lite/Case）主要由资产表达；会话走同一 EngineDriver；Studio 只解析步骤、确认与副作用；不另起助理大脑；认领 handoff（19） |
| D89 | Flow 编写面 | 可执行源 `flows/<id>.json`（lite/blueprint）与画布侧车 `flows/<id>.canvas.json` 分离；Work 只吃 FlowIR；Lite 禁 branch/黑板；编排师只产 FlowDocument 不产 Canvas；Stage 仅导航（20） |
| D90 | IM 渠道延后；Hub 联邦收敛交付 | 本期不交付 IM（保留 `ChannelAdapter` 端口与 `settings.channels: []` 占位，非空报 `CONFIG_FEATURE_UNAVAILABLE`，见 [21](design/21-channels-extensibility.md)）；**Hub 联邦与远端工作区按 H1–H12 / A1–A8 在 R5 落地**，默认单机仍零联邦壳（见 [22](design/22-hub-federation-and-remote-workspace.md)） |
| D91 | 可靠与迭代基建 | 在 14/15 日常门禁之上，以 [23](design/23-reliability-and-iteration.md) 锁定合并 DoD、契约演进、CI/兼容回归、狗粮黄金路径与诚实验收；禁止验收文档覆盖 design；自动化与 dogfood 分家（12） |

---

## 9. 文档索引

| 文档 | 内容 |
|---|---|
| [design/01-kernel-and-events.md](design/01-kernel-and-events.md) | 内核分层、决策者模式（decide / evolve / react）、engine 解释器、事件双通道、客户端接口、包边界 |
| [design/02-work-aggregate-r0.md](design/02-work-aggregate-r0.md) | R0 规格：linear 编写格式与编译、R0 的转移规则、模拟执行器、CLI 交互、验收标准 AC |
| [design/03-persistence-and-recovery.md](design/03-persistence-and-recovery.md) | 存储布局、SQLite 表结构与写入事务、快照、流式日志、重启恢复（`host.recovered` / `onInterrupt` / 孤儿进程 / `rehydrate`）、版本演进 |
| [design/04-server-and-cli-lifecycle.md](design/04-server-and-cli-lifecycle.md) | 进程模型、单写者锁、发现与拉起、鉴权、握手、版本不一致时的自动重启、停止流程 |
| [design/05-execution-model.md](design/05-execution-model.md) | 统一执行模型：FlowIR、引用与表达式、节点状态与就绪判定、回跳（打回 / 循环）、重试与重跑、黑板、并行、编译器、各阶段开放表；编写面见 20 |
| [design/06-agent-run-and-engines.md](design/06-agent-run-and-engines.md) | AgentRun 聚合（Run / Turn）、会话续接与退回、事件与流式通道分工、EngineDriver 契约、权限与收件箱、外部 CLI 适配层、重启恢复 |
| [design/07-workspace-and-isolation.md](design/07-workspace-and-isolation.md) | 工作区建模、四种隔离策略、锁调度、Lease 聚合与 Worktree 生命周期、dirty-carry、并行子 worktree、合回流水线、Git 执行、恢复与孤儿清理 |
| [design/08-sys-ops.md](design/08-sys-ops.md) | sys-ops 的边界、结果信封、`nan-sys` CLI、git / proc / env / fs 四个指令域、shell 与 shadow 的平台规则、调用授权 |
| [design/09-gateway-protocol.md](design/09-gateway-protocol.md) | 网关线协议：HTTP 指令 / 配置写入 / 查询、错误与幂等、过时视图保护、WebSocket 帧与主题、补发与慢消费者、Agent 临时凭证、`packages/client`、zod 边界校验 |
| [design/10-configuration-and-agents.md](design/10-configuration-and-agents.md) | 配置文件：目录与格式（Agent 用 Markdown + YAML 头）、三层作用域与解析、载入校验与热更新、模型假名、权限与超时默认值、节点级覆写、内置 Agent、版本与迁移 |
| [design/11-cli-surface.md](design/11-cli-surface.md) | `nan` 命令面：命令树、公共参数、`--json` 与结果信封、退出码、模式矩阵、附件入口、实现位置 |
| [design/12-channels-and-isolation.md](design/12-channels-and-isolation.md) | 日常三轨与五幕保险丝、prod / dev / test、握手与凭证绑定、home `canonical` 护栏、cookie、`TestSandbox` |
| [design/13-release-and-self-update.md](design/13-release-and-self-update.md) | 日常更新五幕、单包与 `nanStudio` 元数据、`nan update` 协议、Windows 分离更新、`update-result.json`、离线测试 |
| [design/14-testing.md](design/14-testing.md) | 日常开发测试画面、功能完成定义、T0–T4、替身与录制样本、`impact-map` 与 `test-affected`、命令约定 |
| [design/15-engineering-standards.md](design/15-engineering-standards.md) | 日常门禁画面、`tsconfig` / 编码约定 / GoF、三道锁与 `pnpm check`+`format`、`AGENTS.md` |
| [design/16-review-and-web.md](design/16-review-and-web.md) | 验收五幕、两段式 Diff、decision_chain、增强信息块、Web 三屏、与 CLI 分工 |
| [design/17-assets-and-native-loop.md](design/17-assets-and-native-loop.md) | assets / PromptTree、外部 sync vs 原生数据面、**native-loop 硬解耦**、Provider 边界、ask 桥 |
| [design/18-agent-center-and-chat.md](design/18-agent-center-and-chat.md) | Agent 中心、单拉与 Work 同构执行体验、handoff 转交助理 |
| [design/19-assistant-and-case.md](design/19-assistant-and-case.md) | 助理=`orchestrator`+builtin 提示词资产；三责、Case、唤醒、handoff 认领 |
| [design/20-blueprint-and-flow-authoring.md](design/20-blueprint-and-flow-authoring.md) | Lite/Blueprint 源格式、画布侧车、引脚与 Stage、编排师草稿边界 |
| [design/21-channels-extensibility.md](design/21-channels-extensibility.md) | IM 渠道占位不做（`ChannelAdapter` 与 `channels: []`）；联邦能力由 22 接管 |
| [design/22-hub-federation-and-remote-workspace.md](design/22-hub-federation-and-remote-workspace.md) | Hub 联邦与远端工作区（H1–H12 / A1–A8、A2/A3 摘要拉取、H6 Diff 代理、A4 按需取产物） |
| [design/23-reliability-and-iteration.md](design/23-reliability-and-iteration.md) | 可靠稳定与可持续迭代基建（合并 DoD、契约演进、CI/兼容回归、dogfood 黄金路径、诚实验收、运维 Runbook） |
| [uml/index.html](uml/index.html) | 工程师 UML（M0–M18）：Mermaid class/sequence/state；密实工程页，全离线 |
| [research/](research/) | 开工前的对标调研（结论已收敛进 12–15，冲突时以 design 为准） |
| [research/conversation-transcript-ui.md](research/conversation-transcript-ui.md) | M1 Conversation 全站唯一渲染层：对标老插件 Switchboard 的实现预期与验收（待实现） |
| [research/agent-center-engine-defaults.md](research/agent-center-engine-defaults.md) | 资产中心消费面 + 每引擎默认模型/假名真源；Web 设置与 `nan engine default\|alias` 同构（待实现） |
| [research/assistant-prompt-facets.md](research/assistant-prompt-facets.md) | 助理提示词：Facet 数据面 ∪ when-Contribution 策略面 ∪ Asset 文案；可扩充、不对 Assembler 堆 switch |
| [generated/agent-work-roadmap.html](generated/agent-work-roadmap.html) | **推荐先看**：按智能体 / 工作两条线看已落地 → 正在对齐 → 后续 |
| [generated/class-inventory.html](generated/class-inventory.html) | 全仓 `class` 清单（实现向）；`node scripts/generate-class-inventory.mjs` 重生成 |
| [legacy/](legacy/) | 旧版文档归档（只作参考） |

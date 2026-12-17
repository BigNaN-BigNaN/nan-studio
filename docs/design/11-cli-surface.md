# 11 · CLI 命令面

> 依赖：[02](02-work-aggregate-r0.md)、[04](04-server-and-cli-lifecycle.md)、[05](05-execution-model.md)、[08](08-sys-ops.md)、[09](09-gateway-protocol.md)、[10](10-configuration-and-agents.md)。
> 范围：`nan` 的命令树、公共参数、输出契约、退出码、模式矩阵、每条命令背后的 HTTP 调用、附件的入口。
> 进程模型、发现、鉴权、版本重启见 04；线协议见 09；`nan-sys` 见 08。本文只讲「人在终端里敲什么」。

---

## 1. 定位

`nan` 是 Studio 的终端客户端，一个**薄遥控器**：

```text
参数 → 组装 Command / 查询 → StudioClient → 渲染
```

- **不做业务判断**：某个动作合不合法只由 server 的 `decide` 决定，CLI 只翻译按键与展示错误（02 §7.3 已定，R1 起同样成立）。
- **不直接读写数据**：除了 `config validate` / `demo` 这两个 memory 场景，所有命令都经 HTTP + WS 到 server（D25 单写者）。
- **两种形态共存**：`nan` 面向人和脚本；`nan-sys` 面向 Agent 与 CI，只碰 OS / Git / FS（08）。两者不互相调用。

---

## 2. 命令树

```text
nan <域> <动作> [参数]

（无子命令）        打印 server 状态、待处理收件箱与命令索引；R1 不做全屏 TUI
demo  <scenario>    R0 三场景回放，仅 memory 模式（02 §7）
work  new | list | show | start | watch | approve | reject | retry | rerun | cancel
run   （R3）        单拉：new / send / attach / close / handoff（与 Work 同构可挂租约，见 18）
config list | show | validate | reload
workspace list | show | gc
engine list [--probe]
server start | status | stop | restart | logs
admin backup | export | rebuild-projections
update [--check] [--version <v>] [--tag <t>] [--force]   仅 prod 通道（[13](13-release-and-self-update.md)）
web
```

| 规则 | 说明 |
|---|---|
| 域名式 | 扁平动词会让 `config` / `status` / `list` 这类名字互相撞车；R1 起有 7 个域（含 `update`） |
| `demo` 而不是 `run` | `run` 在协议里是 AgentRun 聚合（06 §2），R3 的单拉对话要用 `nan run send`；R0 的场景回放永远只是测试入口（D69） |
| 不设 `agent` 域 | Agent 的查看与校验合并进 `nan config`（§3.4）；`@假名` 解析结果、选中的层是配置问题，不是另一套对象 |
| `nan-sys` 独立 | 不进 `nan` 的子命令树（08 §2 的边界） |

---

## 3. 命令

### 3.1 `work`

| 命令 | 作用 | 背后 |
|---|---|---|
| `nan work new [--title] [--goal] [--source f.json] [--attach f]… [--start]` | 创建 Work（默认停在 `draft`，带 `--start` 时顺带启动并跟进），打印 id 与首个面板 | `POST /api/blobs` + `work.create`（`--start` 时自动续接 `work.start` + `work watch`） |
| `nan work start <id>` | 启动一个 `draft` Work，跟进到停下或终态 | `work.start` + `work watch` |
| `nan work list [--status] [--limit] [--cursor]` | 列表 | `GET /api/works` |
| `nan work show <id>` | 节点面板、黑板、附件、最近事件 | `GET /api/works/:id` + `/api/streams/.../events` |
| `nan work watch <id> [--from <seq>]` | 持续跟踪，默认从当前 `lastSeq` 起 | `sub stream:work:<id>` |
| `nan work approve <id> <nodeId> [--attempt n] [--comment]` | 批准 gate | `node.approve` |
| `nan work reject <id> <nodeId> [--attempt n] --reason <text> [--to <nodeId>]` | 打回 | `node.reject` |
| `nan work retry <id> <nodeId> [--attempt n]` | 重试失败节点 | `node.retry` |
| `nan work rerun <id> <nodeId> [--attempt n] [--mode cascade\|single_step]` | 重跑（R3） | `node.rerun` |
| `nan work cancel <id> [--reason]` | 取消，不带版本 | `work.cancel` |

- `nan work new` 默认只执行附件上传与 `work.create` 创建 `draft` Work，打印 `workId` 与首个节点面板后立即以退出码 `0` 返回（兼容 D40 先建单、显式挂载 worktree、再启动）；显式传入 `--start` 时，CLI 自动衔接 `subscribe` + `dispatch(work.start)` + `work watch` 跟进到终态（退出码 `0`）或停在 gate / `failed`（退出码 `3`）。
- `--attempt` 是**过时视图保护**的版本字段（09 §6）。省略时，交互模式先打印当前 attempt 并问一句 `y/N`；`--non-interactive` 下省略则直接以退出码 1 拒绝，提示补上 `--attempt`。R1 不接受「自动取最新」——那正好绕过了保护。
- `work watch` 断线按 09 §7.5 自动重连并续订，人不用重敲。

### 3.2 `demo`（R0 保留）

```text
nan demo happy | fail-retry | reject  [--non-interactive] [--decide <list>] [--speed n]
```

只在 memory 模式成立，不受 `--home` 影响，不读写磁盘、不连 server（02 §7）。

### 3.3 `config`

| 命令 | 作用 | 背后 |
|---|---|---|
| `nan config list [agents\|flows\|workspaces]` | 列出各层文件与状态（`ok` / `invalid`） | `GET /api/config/:kind` |
| `nan config show <kind>/<id>` | 解析后的字段 + 原文 + 选中的层 + etag | `GET /api/config/:kind/:id` |
| `nan config validate [kind]` | 只校验不写入，按文件列诊断 | `POST /api/config/:kind/validate` |
| `nan config reload` | 立即重扫并替换快照 | `POST /api/admin/config-reload` |

`nan config show agents/developer` 的输出要回答两件事：**`@假名` 解析成了哪个具体模型**、**这一层选中了哪份文件**（10 §4、§6）。这两件事是 Agent 配置里最容易「看起来生效了其实没有」的地方。

`validate` / `reload` 有 error 级诊断时退出码为 2（§5）。

### 3.4 `workspace` / `engine`

| 命令 | 作用 |
|---|---|
| `nan workspace list` · `nan workspace show <id>` | 工作区与其拓扑、锁桶、租约（07 §2.2、§4.1、§5） |
| `nan workspace gc <path> [--mode snapshot\|force]` | 清理孤儿 worktree（07 §9.2）；**永不静默删除**，必须显式给路径 |
| `nan engine list [--probe]` | 各引擎的可用性与能力（06 §5）；`--probe` 强制刷新探测缓存 |
| `nan engine default <engine> [--model …]` · `alias list\|set\|rm` | **预期补齐**（见 [agent-center-engine-defaults.md](../research/agent-center-engine-defaults.md)）：读写 `settings.engines.<id>.defaultModel` / `aliases`，与 Web 设置同构 |

`engine list` 是开工与排障的第一条命令：四家 CLI 哪家没装、`images` 是 `native` 还是 `via_file`、`permissionModes` 有几档，一屏看完。默认模型与假名是开工第二条：不配齐则内置 Agent（省略 `model`）无法稳定解析。

### 3.5 `server` / `admin` / `web` / `update`

沿用 04 §7.1 与 03 §8.4，不重复：

`nan server start | status | stop [--force] | restart | logs [-f]` · `nan admin backup [path] | export <workId> | rebuild-projections` · `nan web`。

`nan update` 的参数、执行协议与退出码映射见 [13 §3](13-release-and-self-update.md)。它是唯一不需要 server 也能完成的 attach 域命令；`dev` / `test` 通道下以退出码 1 拒绝。

### 3.6 无参数

打印三块：server（通道、home、pid、端口、`buildId`、是否待重启；prod 下有新版时追加一行提示，13 §6）、收件箱（等人拍板的 gate、等权限的 Run）、命令索引。**R1 不进入全屏交互界面**（D2 已定轻量 ANSI + readline + `--non-interactive`）；真正的持续交互是 `nan work watch`。

---

## 4. 公共参数与输出约定

### 4.1 参数

| 参数 | 作用 |
|---|---|
| `--home <path>` | 覆盖通道默认 home（prod `~/.ns`、dev `~/.ns-dev`）；优先级 flag > `NAN_STUDIO_HOME` > 默认（04 §1）；非 prod 通道不能指向正式版 home（含旧 `~/.nan-studio`，[12 §5](12-channels-and-isolation.md)） |
| `--json` | 机器可读输出（§4.2） |
| `--no-color` | 关闭 ANSI；stdout 不是 TTY 时自动关闭 |
| `--non-interactive` | 不读 stdin；需要人决策的地方按 §3.1 的规则处理 |
| `--stream` | 仅 `work watch` / `demo`：逐帧输出，不做合并显示 |

单机默认连接 `127.0.0.1`；远程/联邦场景支持 `--server <url>` 与 `nan hub <init|join|status|members|workspaces|sync|dispatch|diff>`（[22](22-hub-federation-and-remote-workspace.md)）。IM 第一期仍不做，扩展预留见 [21](21-channels-extensibility.md)。

### 4.2 `--json`

沿用 08 D49 已经验证过的形状，两个 CLI 的输出契约完全一致：

```text
stdout：每条一行 JSON（NDJSON）
        进度 / 事件 / 流式帧在前，最后一行一定是结果信封
stderr：人类可读的补充信息（颜色提示、进度条）
```

```ts
// 与 sys-ops 用同一个形状（08 §3）
interface CliEnvelope {
  readonly ok: boolean;
  readonly status: 'ok' | 'conflict' | 'dirty' | 'not_found' | 'locked' | 'blocked'
                       | 'timeout' | 'aborted' | 'permission_denied' | 'error';
  readonly data?: JsonValue;
  readonly message?: string;
  readonly diagnostics?: readonly JsonValue[];
  readonly durationMs: number;
}
```

`work watch --json` 的中间行是 `{ "kind": "event" | "frame" | "summary", ... }`，与 09 的 WS 帧一一对应。Agent 只要读最后一行就能判断成败，和调 `nan-sys` 一样。

### 4.3 人类可读

默认沿用 02 §7.2 的形态：追加输出、不清屏、领域事件带 `#seq`、流式帧以 `┊` 起头、每次停下重印节点面板。R1 的差别只有两条：

- 停下时额外打印**收件箱摘要**（谁的 gate、哪个 Run 等权限），而不是只打印当前 Work。
- 配置有 `error` 级诊断时，每条命令启动先打一行提示，指向 `nan config validate`。

---

## 5. 退出码

| 码 | 含义 | 典型 |
|---|---|---|
| 0 | 命令完成，结果符合预期 | Work 到达 `completed`；`config validate` 无 error |
| 1 | 参数或用法错误（本地拦下，没发到 server） | 未知子命令、缺 `--attempt` |
| 2 | 已送达，但结果不是期望终态 | Work 被取消、validate 有 error、server 拒绝业务指令（`error.code` 在信封里） |
| 3 | 需要人工介入 | `work start` / `watch` 停在 gate 或 `failed` |
| 4 | 连不上或拉不起 server | 握手超时、端口被占、通道不一致（`CHANNEL_MISMATCH`，12 §3） |

02 §7.4 的 R0 退出码落在 0 / 1 / 2 / 3 之内，语义不变。

---

## 6. 附件入口

R1 没有 Web、也没有单拉对话（那两个分别在 R2、R3），所以图片**只能从 CLI 进**：

```text
nan work new --goal "按这张设计稿实现登录页" \
             --attach ./mock.png --attach ./ref.jpg \
             --source login.linear.json
```

```text
1. 每个 --attach → POST /api/blobs（09 §3.3）→ BlobRef
2. 组装 input.attachments = [{ blob, name }]  写入 work.create
3. 编译时把 input.attachments 绑到 task 的隐式输入 attachments（05 §10）
4. 执行时由引擎能力决定图像怎么送（06 §5.3）
```

| 规则 | 说明 |
|---|---|
| 校验在客户端先做一遍 | mime 白名单、单张 ≤ 20 MB、≤ 8 张、合计 ≤ 64 MB；不合法直接退出码 1，不回环一趟 server |
| `nan work show` | 打印附件清单：名称、mime、字节数、`sha256` 前 8 位 |
| `nan work show --json` | `data.attachments` 为 `Attachment[]` |
| 重复文件 | 内容寻址天然去重：同一张图传两次只有一个 blob，`name` 取第一次的 |

限制值是 R1 的常量，不进 `settings.json`——还没有需要调的迹象，进配置只会多一个可以配错的地方。

---

## 7. 模式矩阵

| 命令 | attach（默认） | memory |
|---|---|---|
| `demo` | — | ✓ |
| `work *` | ✓ | — |
| `config validate` | ✓ | ✓（只读文件） |
| `config list` / `show` / `reload` | ✓ | — |
| `workspace *` / `engine *` / `server *` / `admin *` / `web` | ✓ | — |
| `update` | ✓（不要求 server 在运行） | — |

memory 模式下 `--home` 被忽略：不落盘、不读 `server.json`、不读数据库（04 §1.2）。

---

## 8. 实现位置

```text
apps/cli/src/
├── main.ts            入口：全局参数、域分发
├── args.ts            参数解析（手写，不引框架）
├── commands/
│   ├── work.ts        new / list / show / start / watch / approve / reject / retry / rerun / cancel
│   ├── config.ts      list / show / validate / reload
│   ├── workspace.ts   list / show / gc
│   ├── engine.ts      list
│   ├── server.ts      start / status / stop / restart / logs
│   ├── admin.ts       backup / export / rebuild-projections
│   ├── demo.ts        R0 三场景（memory）
│   └── …
├── update/            nan update 与后台版本检查（13）
├── render/
│   ├── panel.ts       节点面板与收件箱摘要
│   ├── event-line.ts  领域事件行
│   ├── frame-line.ts  流式帧行
│   ├── envelope.ts    结果信封（人类可读与 `--json` 两种）
│   └── color.ts
└── interactive.ts     readline 按键：a / r / t / c
```

`commands/*` 每个文件只做三件事：解析参数、调 `StudioClient`、交给 `render/*`。**任何 `if (state.status === ...)` 的判断都不该出现在这一层**——那是 01 §10 给 `apps/cli` 划的红线。

---

## 9. 验收标准（R1）

- **AC-L1 命令树**：`nan` 无参数打印三块摘要；未知子命令退出码 1 并列出相近命令；`nan run` 提示「保留给 R3，当前用 `nan demo`」。
- **AC-L2 结果信封**：任一命令加 `--json` 时 stdout 全部可解析为 JSON，最后一行 `status = 'ok'` 或带 `error.code`；stderr 不混入 stdout。
- **AC-L3 退出码**：五个码各有对应用例；`work start` 停在 gate 时返回 3；`config validate` 有 error 时返回 2。
- **AC-L4 过时视图**：交互模式下 `work approve` 省略 `--attempt` 时先确认；`--non-interactive` 下省略直接退出码 1，且**没有发请求**。
- **AC-L5 断线续订**：`work watch` 期间重启 server，CLI 自动重连并从最后 `seq` 续上，输出无重复、无缺口。
- **AC-L6 附件**：`--attach` 超过 8 张或 mime 不在白名单时本地拒绝，不产生 blob；合法时 `work show` 的清单与 `work.create` 入参一致。
- **AC-L7 模式隔离**：memory 模式下 `nan work list` 报「memory 模式不支持该命令」并退出码 1；`nan demo` 在 attach 模式下不接受 `--memory` 以外的语义。

---

## 10. 测试要点

- **参数解析**：表驱动，覆盖 `--attempt` 缺省、重复 `--attach`、`--json` 与 `--stream` 组合、未知 flag。
- **渲染**：给定事件序列，断言人类可读输出与 `--json` 两种形态都稳定（快照测试）；`NO_COLOR` 与管道输出必须一致。
- **退出码**：每个命令 × 成功 / 业务拒绝 / 用法错误三种情况。
- **端到端**：`--non-interactive` 跑「新建 → 启动 → 拍板 → 完成」与「打回 → 重跑」两条链路，断言退出码与信封。

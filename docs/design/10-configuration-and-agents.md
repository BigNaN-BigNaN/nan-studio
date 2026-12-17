# 10 · 配置文件与 Agent 定义

> 依赖：[01](01-kernel-and-events.md)、[03](03-persistence-and-recovery.md)、[05](05-execution-model.md)、[06](06-agent-run-and-engines.md)、[07](07-workspace-and-isolation.md)、[09](09-gateway-protocol.md)。
> 范围：配置目录与文件格式、三层作用域与解析、载入校验与热更新、Agent 的最小字段、模型假名、节点级覆写、内置 Agent、版本与迁移。
> 落地：R1 交付 `settings.json`、`workspaces.json`、`agents/`、热更新、版本迁移；`flows/` 从 R3（Lite Flow）起使用，`assets/` 从 R3 起使用（格式与 PromptTree / 原生解耦见 [17](17-assets-and-native-loop.md)）。

---

## 1. 来自 nan-dsh-plugin 的已验证事实

参考：插件 `host` 侧的配置存储与 Agent 读取实现（配置目录、读取时机、字段结构已逐项核对）。

| 事实 | 对设计的影响 |
|---|---|
| 配置集中在 `~/.ns/config/`（旧版为 `~/.nan-studio/config/`）：`settings.json`、`agents/<id>.md`、`flows/<id>.json`、`assets/` | 目录结构沿用（§2）；位置由 `NAN_STUDIO_HOME` 或通道决定（04 §1），旧目录触发迁移提示 |
| 三层覆盖：工作区 > 全局 > 内置，同 id 整份覆盖；另有第四层「当前工作区找不到就到所有工作区里按 id 找」 | 保留三层，**删掉跨工作区兜底**（D62） |
| 不监听文件变化，每次请求重新读盘；坏文件静默跳过，非法字段静默丢弃 | 改为快照 + 热更新 + 显式诊断（§5） |
| `settings.json` 只有 `version: 1`；Agent 文件连版本号都没有；代码里有带版本迁移的 `JsonCollectionStore`，但配置文件没有用它 | 每份文件都带 `schemaVersion` 并走同一套迁移（§11） |
| Agent 字段：`id / name / description / routingTags / engine / model / initialPrompt`（`{{input}}` 占位），人设与提示词混在一起 | 人设独立成正文；提示词模板归 Flow（§3.1） |
| 没有按 Agent 的权限与超时，只有全局 `cliIdleTimeoutSec` | 权限与超时下沉到 Agent，默认只读（§7） |
| 模型假名：每个引擎一张表，其中一个为默认；Agent 可写 `alias:<id>`、假名或具体模型 id；假名被删后静默退回默认模型 | 改为显式 `@名字`，找不到即报诊断（§6） |
| 流程步骤额外冗余存了 `engine`、`model`、`promptTemplate` | IR 只存 `agentRef` + 三项覆写（§8） |
| 内置 Agent 两个（「轻度流编排师」「智能体规划师」）写死在代码里 | 合并为**一个**内置 Agent `orchestrator`（流程编排师），人设与能力靠**内置提示词/assets**；随包 Markdown，编辑即另存（§10、[19](19-assistant-and-case.md)） |

---

## 2. 目录与文件种类

```text
<home>/                                  按通道取默认值（prod：~/.ns；dev：~/.ns-dev），可由 NAN_STUDIO_HOME 覆盖（04 §1、12 §5）
├── config/
│   ├── settings.json                    全局默认值与引擎假名（§3.2）
│   ├── workspaces.json                  工作区清单（§3.3，字段见 07 §2.1）
│   ├── agents/<id>.md                   Agent 定义（§3.1）
│   ├── flows/<id>.json                  流程模板（§3.4，R3）
│   └── assets/                          PromptTree / Rules / Skills（R3）
└── runtime/                             机器写入（03 §2）
```

| 种类 | 格式 | 层数 | 落地 |
|---|---|---|---|
| `settings` | JSON | 只有全局一份 | R1 |
| `workspaces` | JSON | 只有全局一份 | R1 |
| `agents` | Markdown + YAML 头 | 工作区 / 全局 / 内置三层 | R1 |
| `flows` | JSON | 工作区 / 全局 / 内置三层 | R3 |
| `assets` | Markdown | 工作区 / 全局 / 内置三层 | R3 |

- **只有 `settings` 和 `workspaces` 是单层**：它们是「这台机器」和「这台机器上纳管了哪些目录」的事实，多份会让语义变得不可判定。
- 工作区层的根目录由 03 §2 的 `resolveWorkspaceConfigDir` 解析：`repo` 模式是 `<工作区根>/.ns/`（默认初始化形态），`external` 模式是 `<home>/config/workspaces/<名称>_<hash8>/`。两者内容格式相同。若存在旧版 `<工作区根>/.nan-studio/` 而无 `.ns/`，系统报 `LEGACY_WORKSPACE_DIR` 警告提示人工拷贝迁移，绝不静默丢数据。

---

## 3. 文件格式

### 3.1 Agent：Markdown + YAML 头

人设通常是一长段自然语言，用 JSON 写没法手改。**正文就是人设**，字段放在 YAML 头里。

```markdown
---
schemaVersion: 1
name: 标准开发
description: 按需求改代码并自测
engine: codex
model: "@fast"
permission: auto
timeouts: { idleSec: 1800 }
studioAccess: []
tags: [dev]
---
你是一名资深工程师。收到任务后先读相关代码，再改，最后跑测试并汇报结果……
```

| 字段 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `name` | ✓ | — | 显示名，可作为中文 |
| `engine` | ✓ | — | 必须是已注册引擎（06 §5） |
| `model` | | 引擎的 `defaultModel` | `@名字` 是假名，其他写法是具体模型 id（§6） |
| `permission` | | `read_only` | 可写 `auto` / `read_only` 简写，或 `{ mode, rules }`（06 §6.1） |
| `timeouts` | | 取自 `settings.timeouts` | `{ idleSec, hardSec }`，`hardSec` 为 `null` 表示不限 |
| `studioAccess` | | `[]` | Agent 调 `nan` CLI 的额外能力（09 §8.2），例如 `["config.write:flows"]` |
| `requiredLocks` | | `[]` | 资源锁声明（07 §4.3），编译期并入节点的 `locks` |
| `description` / `tags` | | — | 只用于列表与筛选，不参与执行 |
| `schemaVersion` | | `1` | 缺省视为 1（§11） |

- **最小 Agent = `name` + `engine` + 一段正文。** 其余全部有安全默认值。
- **文件名就是 id**：`config/agents/<id>.md`，`id` 只允许 `[a-z0-9][a-z0-9_-]{0,63}`。中文名放 `name`。头里写了 `id` 时必须与文件名一致，否则 `CONFIG_ID_MISMATCH`。
- **正文不能为空**：人设是 Agent 的必要组成，空正文报 `CONFIG_SCHEMA_INVALID`。
- **正文可以做任何事**：只认第一个 `---` 行到下一个 `---` 行为头，之后的 `---` 都是人设的一部分。头不是文件开头报 `CONFIG_PARSE_ERROR`。
- YAML 用标准解析器，禁用自定义标签与锚点合并（`<<`）；解析后统一交给 zod 校验，**未知字段直接报错**（拼错的字段静默忽略是插件里最难查的那类故障）。
- `routingTags` 不保留：Agent 的自动选择属于 R3 的 agent-center，届时按 `tags` 扩展。

### 3.2 `settings.json`

```json
{
  "schemaVersion": 1,
  "server": { "port": 47120 },
  "timeouts": { "idleSec": 1800, "hardSec": null },
  "engines": {
    "codex": { "defaultModel": "@fast", "aliases": { "fast": "gpt-5-codex-high", "deep": "o4-high" } },
    "cursor": { "defaultModel": "claude-opus-5-5-medium", "aliases": {} }
  },
  "logging": { "streamRetentionDays": 90, "serverRetentionDays": 14 }
}
```

| 键 | 默认 | 说明 |
|---|---|---|
| `server.port` | 按通道：prod `47120`，dev `47220`，test `0` | 04 §3.3、12 §2.2；环境变量 `NAN_STUDIO_PORT` 优先；改后需重启 server |
| `timeouts.idleSec` / `hardSec` | `1800` / `null` | 全局默认超时（06 §7.4） |
| `engines.<id>.defaultModel` | 引擎内置首选 | 可以写 `@假名` |
| `engines.<id>.aliases` | `{}` | 假名表（§6） |
| `logging.streamRetentionDays` / `serverRetentionDays` | `90` / `14` | 03 §5、04 §8 |

- **非法值回落默认值**：类型不对、越界、引用了不存在的引擎，都只影响那一个键，其余照常生效，同时产生一条 `error` 级诊断。`settings.json` 整体语法错误或比程序新时，**全部取默认值，server 照常启动**（D63），诊断在 CLI 与 Web 顶部显示。
- 未知键：`warning` 并忽略，不阻断。
- **不提供 `permission` 的全局放宽开关**（§7）：想放开权限必须写在具体的 Agent 文件上，让它在 diff 里被人看见。

### 3.3 `workspaces.json`

```json
{ "schemaVersion": 1, "workspaces": [ { "id": "ws_…", "title": "…", "rootPath": "…", "isolation": "serial" } ] }
```

字段与不变量完全按 07 §2.1、§2.2；本文只管文件外壳与版本。配置诊断里的 `WORKSPACE_INVALID` 由此产生。

### 3.4 `flows/<id>.json` 与侧车（R3 / R4）

```json
{ "schemaVersion": 1, "id": "dev-with-review", "name": "开发加审查", "profile": "lite", "nodes": [], "edges": [] }
```

| 文件 | 作用 |
|---|---|
| `flows/<id>.json` | **FlowDocument**（可执行源）；`profile`: `lite`（R3）\| `blueprint`（R4） |
| `flows/<id>.canvas.json` | **CanvasDocument**（可选）；坐标 / Stage 几何；**不参与** `compile`（[20](20-blueprint-and-flow-authoring.md)） |

源可含编写糖（如 lite 的 `contextFrom`），加载后交给 `compile(profile, env)` 降糖为 FlowIR（05）。`work.create` 内联 `source`（05 §12.1）不落文件，与模板走同一编译器。lite 禁用 branch/黑板等特性的门禁见 20 §4。

### 3.5 遗留的 JSON Agent

`agents/` 下出现 `.json` 文件时报 `CONFIG_LEGACY_FORMAT`（提示改写为 `.md`），该文件不参与解析。R1 不做自动转换器：插件 Agent 的 `initialPrompt` 把提示词与提示模板混在一起，机械转换只会把错误固化下来。

---

## 4. 作用域与解析

```text
解析 (agentId, 工作区 W)：
  1. W 的工作区层有 `<id>.md` → 用它（不管它是否合法）
  2. 否则全局层 `config/agents/<id>.md` → 用它
  3. 否则内置层 → 用它
  4. 都没有 → 不存在
```

| 规则 | 说明 |
|---|---|
| 同 id 整份覆盖 | 不做字段合并、不做继承；覆盖层的文件就是完整定义 |
| 文件存在即遮蔽 | 工作区层那份写坏了，结果是「这个 id 不可用」，**不会回退到全局层**。否则「我改的文件没生效」和「我改坏了」在界面上无法区分 |
| 没有跨工作区兜底 | 只在当前上下文里找；找不到就是找不到 |
| 编译期报错 | 引用了不存在的 id → `AGENT_NOT_FOUND`；存在但不可用 → `AGENT_UNAVAILABLE`（§12）。Work 不会被创建 |
| 解析上下文 | R1 只有单工作区，上下文 = 该工作区 + 全局 + 内置；R2 起多工作区按节点所在 `workspace` 解析，冻结时按节点记录 |

- 拖着一份别的工作区的 Agent 来用，靠「复制到本工作区」或「复制到全局」，而不是靠隐式查找。跨工作区兜底会让同一份 Flow 在不同目录下解析出不同结果，而编译期无法解释这件事。

---

## 5. 载入、校验与热更新

### 5.1 载入管线

```text
扫描（config/ 与各工作区的 .ns/）
  → 解析（YAML 头 / JSON）→ 校验（zod）→ 迁移（§11）→ 分层解析（§4）→ 解析模型（§6）
  → 生成不可变快照 ConfigSnapshot，原子替换
```

```ts
// packages/runtime/src/config/snapshot.ts
export interface ConfigSnapshot {
  readonly generation: number;                 // 单调递增，每次替换 +1
  readonly loadedAtMs: number;
  readonly settings: Settings;                 // 已合并默认值，永远可用
  readonly workspaces: readonly WorkspaceConfig[];
  readonly agents: ReadonlyMap<AgentId, AgentEntry>;
  readonly diagnostics: readonly ConfigDiagnostic[];
}

export type AgentEntry =
  | { readonly status: 'ok'; readonly def: ResolvedAgentDef }
  | { readonly status: 'invalid'; readonly layer: ConfigLayer; readonly file: string;
      readonly diagnostics: readonly ConfigDiagnostic[] };
```

```ts
export interface ResolvedAgentDef {
  readonly id: AgentId;
  readonly layer: 'workspace' | 'global' | 'builtin';
  readonly name: string;
  readonly description?: string;
  readonly engine: EngineId;
  readonly model: string;                      // 已解析为具体模型 id
  readonly permission: PermissionPolicy;
  readonly timeouts: { readonly idleSec: number; readonly hardSec: number | null };
  readonly studioAccess: readonly StudioScope[];
  readonly requiredLocks: readonly string[];   // 编译期并入节点的 locks（07 §4.3），不进 FrozenAgent
  readonly personaRef: BlobRef;                // 人设正文写进 blob（03 §2.1）
  readonly etag: string;                       // 文件内容哈希，配置写入的 If-Match（09 §3.2）
}
```

- 解析与校验都是同步纯函数，放 `packages/runtime/src/config/`；`core` 只收到已校验的数据，`protocol` 保持零依赖。
- 首次载入是 03 §6.1 的第 4 步：客户端连进来时配置已就绪，不会出现「刚启动时 Agent 全部不存在」的瞬时状态；任何一个配置文件坏了都不阻止启动。
- 快照发布后，正在编译的指令继续用它开始时的那个快照，不会读到一半换掉。

### 5.2 跟随修改

| 项 | 规则 |
|---|---|
| 监听 | 对 `<home>/config/` 与每个已登记工作区的配置目录做递归 `fs.watch`。变更按路径归并成「哪几个种类变了」，重新载入这几个种类的全部文件（文件数很少，避免增量实现的分支） |
| 防抖 | 300 ms，期间的新变更重新计时 |
| 监听不可用 | 网络盘等场景递归监听会失败：退化为 2 秒轮询，并给出 `CONFIG_WATCH_FALLBACK` 诊断 |
| 手动重载 | `nan config reload`（→ `POST /api/admin/config-reload`），立即重扫，不等防抖 |
| 广播 | 替换后通过 09 §7.2 的 `config` 主题推 `{ kind, id, etag, change }`；settings 的推送带 `restartRequired` |
| 生效范围 | 只影响之后的编译。运行中的 Work 用冻结定义（§9），配置怎么改都不动它 |
| 审计 | 只有写入记 `config-audit.jsonl`（09 §3.2）；读与重载只记 server 日志 |

### 5.3 坏文件

| 情况 | 结果 |
|---|---|
| 某个 Agent 文件语法错误 / 字段非法 / 假名找不到 / 版本比程序新 | 该项 `status: 'invalid'`，给出诊断；**不沿用上一次成功的版本**，也不回退到其他层；引用它的编译得到 `AGENT_UNAVAILABLE` |
| 某个 Flow 文件坏 | 同上，模板不可用；内联 `source` 不受影响 |
| `settings.json` 整份坏 | 全部取默认值，server 照常启动，诊断级别 `error` 并在 CLI / Web 顶部常驻提示 |
| `settings.json` 单个键非法 | 该键取默认值，其余照常 |
| `workspaces.json` 整份坏 | 工作区列表为空，server 照常启动；所有需要工作区的编译报 `WORKSPACE_NOT_FOUND` |
| 目录不可读 | 该层视为空，诊断 `CONFIG_UNREADABLE` |

「不沿用旧版本」是硬规则：配置文件是人的输入，改坏了就应该立刻可见地坏掉，而不是继续按旧定义悄悄跑。

---

## 6. 模型与假名

> 产品面缺口与 Web / `nan engine default|alias` 同构路径见调研稿 [agent-center-engine-defaults.md](../research/agent-center-engine-defaults.md)（落地前以该文补齐实现预期）。

| 写法 | 含义 |
|---|---|
| `@fast` | 该引擎假名表里的 `fast`，编译期解析成具体模型 id |
| `gpt-5-codex-high` | 具体模型 id，原样传给引擎 |
| 省略 | `settings.engines.<engine>.defaultModel` |

- 假名表只存在于 `settings.json`，Agent 文件里不能定义假名。
- **解析只做一跳**：假名的目标不能又是 `@假名`，否则 `MODEL_ALIAS_INVALID`。链式解析会让「改了 A 影响 B」变得难以追踪。
- `@` 后面找不到 → `MODEL_ALIAS_NOT_FOUND`，**Agent 不可用**，不退回默认模型。插件「假名被删就静默用默认模型」的行为是最容易让人误判成本的一次故障。
- 具体 id 不在引擎探测出的模型列表里：只给 `warning`（`MODEL_NOT_LISTED`）。codex 的列表是配置里的静态值，缺项是常态，不值得阻断。
- 解析发生在**载入期和编译期**，运行期一律是具体 id：`TurnRecord.model`、`TurnRequest.model` 都是解析后的值。
- 旧写法 `alias:<id>` 不再支持：出现时按 `CONFIG_LEGACY_FORMAT` 报诊断，而不是当成模型 id 传给引擎。

---

## 7. 权限与超时的默认值

| 项 | 默认 | 来源 |
|---|---|---|
| `permission.mode` | `read_only` | Agent 文件缺省；**不可全局配置** |
| `timeouts.idleSec` | `1800` | `settings.timeouts`，Agent 可覆写，节点可覆写 |
| `timeouts.hardSec` | `null`（不限） | 同上 |

- **要改代码就必须显式写 `auto`。** 外部 CLI 的 `auto` 是「跳过一切确认」（06 §7.2），默认值不应该替人做这个决定；`read_only` 写不进去东西，错了也只是白跑一轮。
- 优先级：节点覆写 > Agent 文件 > `settings` > 内置常量（后两者默认相同）。
- 权限仍要过引擎能力（06 §6.2）：外部 CLI 配 `ask`、`toolFilter = 'none'` 的引擎配规则，都在载入期报诊断、编译期报 `PERMISSION_UNSUPPORTED`。

---

## 8. 节点级覆写

流程里的 task 节点可以覆写所引用 Agent 的三项：

```ts
// 05 §2 ExecutorSpec 的 agent 分支
readonly overrides?: {
  readonly model?: string;                       // 允许 @假名，编译期解析
  readonly permission?: PermissionPolicy;
  readonly timeouts?: { readonly idleSec?: number; readonly hardSec?: number | null };
};
```

| 允许覆写 | 为什么 |
|---|---|
| `model` | 每轮一次进程调用，可以逐轮换（06 §2.2） |
| `permission` | 同上；同一角色在不同步骤可以要不同的档位 |
| `timeouts` | 同上 |

| 不允许覆写 | 为什么 |
|---|---|
| `engine` | Run 开时冻结，决定会话能不能续接（06 §3.3 的 `engine_mismatch`）。要换引擎就换 Agent |
| 人设（`personaRef`） | 同上：系统提示按 Run 冻结；换人设等于换一个会话身份 |

- 覆写值在**编译期**解析并写进 IR，随 `work.created` 冻结；运行期不再查配置。
- `engine`、`persona`、`prompt` 等键出现在 `overrides` 里时，校验期报 `OVERRIDE_NOT_ALLOWED`，**明确报错而不是静默丢弃**。插件的每一步都冗余存了 `engine` 和 `model`，改一次全局默认要去追几十个步骤，正是静默容忍造成的。
- 三项覆写都不影响 `firstRun` / `onRestart`（06 §3.1）：会话续接看的是引擎、工作目录和人设，这三项都没有变。

---

## 9. 冻结

`work.created` 增加 `definitions`（03 §2.2 的落地形态）：

```ts
export interface FrozenAgent {
  readonly id: AgentId;
  readonly layer: 'workspace' | 'global' | 'builtin';
  readonly engine: EngineId;
  readonly model: string;
  readonly permission: PermissionPolicy;
  readonly timeouts: { readonly idleSec: number; readonly hardSec: number | null };
  readonly personaRef: BlobRef;
  readonly studioAccess: readonly StudioScope[];
}

readonly definitions: {
  readonly configGeneration: number;                       // 编译时用的快照
  readonly agents: Readonly<Record<AgentId, FrozenAgent>>; // 只含本 Work 引用到的
};
```

- 人设走 blob：内容寻址天然去重，`RunConfig.systemPrompt` 与 `definitions` 引用同一个 `BlobRef`（06 §2.2）。
- `configGeneration` 让「这份 Work 是按哪一版配置跑的」可以事后回答，出问题时能对着当时的文件复现。
- 冻结之后，配置的删除、改名、改坏都不影响正在运行和历史上的 Work，回放也不读配置文件。

---

## 10. 内置 Agent

### 10.1 R1：业务三件套

| id | 名称 | 权限 | 用途 |
|---|---|---|---|
| `researcher` | 只读调研 | `read_only` | 读代码、查资料、写调研报告；不碰文件 |
| `developer` | 标准开发 | `auto` | 按需求改代码、跑测试、自检 |
| `reviewer` | 代码审查 | `read_only` | 只读审查改动，输出问题清单与结论 |

### 10.2 R3：流程编排师（= 产品里的「助理」入口）

| id | 名称 | 权限 | 用途 |
|---|---|---|---|
| `orchestrator` | 流程编排师 | `read_only`（写配置须经人确认的草稿协议，见 19） | 平台使用答疑；规划/起草 Agent 与 Lite Flow 等资产；配合 Case 长线调度。**合并**旧版「轻度流编排师」与「智能体规划师」为一个入口 |

- 助理**不是**另一套运行时大脑：答疑稿、规划套路、输出 JSON/Markdown 草稿的格式说明，都是 **`builtin/assets` 提示词与规则资产**（17），挂在 `orchestrator` 的 `assets` 引用上；换提示词 = 改内置资产/另存覆盖，不必改 Case 状态机。
- 与人对话走与单拉相同的 Run 通道（`agentId: orchestrator`）；Studio 侧把结构化草稿/派活意图收成 `AssistantStep`（19），确认后再写 config 或开 Work。
- Web/CLI「助理」入口 = 打开/附着与 `orchestrator` 的会话，**不**再做第二个聊天产品。

### 10.3 共同规则

- 内置定义是随包的 Markdown 文件（`packages/runtime/resources/builtin/agents/*.md`），**不是代码里的常量**：走同一解析器与校验器，CI 校验失败则构建失败。
- 配套内置 assets：`packages/runtime/resources/builtin/assets/**`（平台说明书摘录、草稿 schema 说明、Lite 模板提示等）。
- **编辑内置 Agent = 另存一份同 id 文件到全局层或工作区层**；删掉即恢复内置；assets 同理。
- 内置层缺失或损坏属于打包错误，启动时报 `error` 诊断。

---

## 11. 版本与迁移

| 规则 | 说明 |
|---|---|
| 每份文件带 `schemaVersion` | 缺省视为 `1`；非整数或小于 1 报 `CONFIG_SCHEMA_INVALID` |
| 读取时在内存里迁移 | 迁移链逐级 `n → n+1`，纯函数，输入输出都是解析后的对象 |
| 不回写 | 磁盘上的文件保持用户写的样子；只有用户（或客户端）保存时才写成最新版 |
| 比程序新 | `CONFIG_VERSION_TOO_NEW`，该项不可用；`settings` 降级为全默认值但仍然启动（§3.2） |
| 保存 | 09 §3.2 的 `PUT` 一律写当前最新版 |
| 测试 | 每个迁移步骤配一份旧版本样例，断言迁移结果；与 03 §8.1 的事件 upcaster 同一套写法 |

迁移函数放在 `packages/runtime/src/config/migrate/<kind>.ts`，只做结构变换，不做语义修正（例如「旧版的 `alias:` 前缀」不在这里翻译，见 §6）。

---

## 12. 诊断与错误码

### 12.1 配置诊断（runtime）

```ts
export interface ConfigDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly kind: ConfigKind;
  readonly id?: string;
  readonly file: string;                       // 绝对路径
  readonly path?: string;                      // 字段路径，如 'permission.mode'
  readonly message: string;
}
```

| 诊断码 | 级别 | 场景 |
|---|---|---|
| `CONFIG_PARSE_ERROR` | error | YAML 头 / JSON 语法错误，缺少头部 |
| `CONFIG_SCHEMA_INVALID` | error | 字段类型、必填缺失、未知字段、空人设 |
| `CONFIG_VERSION_TOO_NEW` | error | `schemaVersion` 高于程序支持的版本 |
| `CONFIG_ID_MISMATCH` | error | 头里的 `id` 与文件名不一致 |
| `CONFIG_DUPLICATE_ID` | error | 同一层出现两个同 id 文件（例如 `dev.md` 与 `Dev.md`，Windows 大小写不敏感；或外部工具写出了同名副本） |
| `CONFIG_LEGACY_FORMAT` | error | 遗留 `.json` Agent、`alias:` 前缀 |
| `CONFIG_UNREADABLE` | error | 目录或文件不可读 |
| `MODEL_ALIAS_NOT_FOUND` / `MODEL_ALIAS_INVALID` | error | 假名查不到、目标又是假名 |
| `MODEL_NOT_LISTED` | warning | 具体 id 不在探测出的模型列表里 |
| `PERMISSION_UNSUPPORTED` | error | 权限档位或规则超出引擎能力（06 §6.2） |
| `WORKSPACE_INVALID` | error | 来自 `workspaces.json`（07 §2.2） |
| `CONFIG_WATCH_FALLBACK` | warning | 递归监听不可用，已退化为轮询 |
| `CONFIG_RESTART_REQUIRED` | warning | 改动要重启才生效（例如 `server.port`） |

### 12.2 编译诊断（core）

| 诊断码 | 场景 |
|---|---|
| `AGENT_NOT_FOUND` | 三层里都没有这个 id |
| `AGENT_UNAVAILABLE` | 有，但该项的 `status` 是 `invalid` |
| `OVERRIDE_NOT_ALLOWED` | `overrides` 里出现 `engine`、`persona` 等不允许覆写的键 |
| `MODEL_ALIAS_NOT_FOUND` | 覆写里的 `@假名` 查不到 |

`AGENT_*` 只在编译期出现，配置诊断里对应的是那一项自己的错误码（§12.1），两者通过 `id` 与 `file` 关联。

---

## 13. 客户端与 CLI

| 入口 | 说明 |
|---|---|
| `nan config reload` | 立即重扫并替换快照，打印本次的诊断摘要；退出码 0（无 error）/ 1（有 error） |
| `nan config validate [kind]` | 只校验不写入，等同于 `POST /api/config/:kind/validate`，按文件列出诊断 |
| `GET /api/config/:kind[/:id]` | 09 §3.2；`agents` 返回解析后的字段与原文 |
| `PUT` / `DELETE /api/config/:kind/:id` | 带 `If-Match`（etag）；写入后走同一套校验，通过才落盘并广播 |
| Web 配置页 | R3，随 agent-center 一起做；R1 的 Web 只读展示诊断 |

---

## 14. 验收标准（R1）

- **AC-C1 解析**：人设正文里含 `---`、含 `#` 和缩进的内容原样保留；头不在文件开头、缺右分隔符时报 `CONFIG_PARSE_ERROR`；头里拼错字段名报 `CONFIG_SCHEMA_INVALID`。
- **AC-C2 三层覆盖**：同 id 在工作区层与全局层各一份时取工作区层；删掉工作区层那份后回到全局层；只剩内置层时用内置。
- **AC-C3 找不到**：Flow 引用不存在的 id，编译返回 `AGENT_NOT_FOUND`，`work.create` 不产生任何事件。
- **AC-C4 坏文件**：把一个 Agent 的 `@假名` 改成不存在的名字，该项立即不可用并出现诊断，引用它编译得到 `AGENT_UNAVAILABLE`；改回后恢复可用。坏掉期间不回退到全局层或旧版本。
- **AC-C5 热更新**：修改一个 Agent 文件，300 ms 防抖后完成重载并推送 `config`；运行中的 Work 行为不变；`nan config reload` 在防抖窗口内也能立即生效。
- **AC-C6 settings 降级**：删除 `settings.json` 或写成语法错误，server 仍能启动，端口回落到通道默认值（prod 为 47120，占用时随机），诊断出现在 `nan config validate` 与 Web 顶部。
- **AC-C7 默认权限**：不写 `permission` 的 Agent 解析结果为 `read_only`，外部 CLI 收到只读参数；要写文件必须显式 `auto`。
- **AC-C8 假名**：`@fast` 解析成具体 id 并写进 IR 与 `work.created`；不带 `@` 的字符串原样传给引擎；`@nope` 编译失败并给诊断。
- **AC-C9 节点覆写**：覆写 `model` / `permission` / `timeouts` 生效并冻结；覆写 `engine` 或人设报 `OVERRIDE_NOT_ALLOWED`。
- **AC-C10 内置**：全局层放一份同 id 的 `developer.md` 后生效；删除后恢复内置人设，`layer` 回到 `builtin`。
- **AC-C11 版本**：`schemaVersion: 2` 的文件在只支持 1 的程序里不可用并诊断；旧版文件被内存迁移读取，磁盘内容在未保存时保持不变。

---

## 15. 阶段开放

| 能力 | R1 | R3 | R4 |
|---|---|---|---|
| `settings` / `workspaces` | ✓ | 同左 | 同左 |
| `agents` 三层 | ✓（工作区 / 全局 / 内置） | + agent-center 管理界面与单拉对话 | 同左 |
| `flows` 模板 | — | ✓（Lite FlowDocument） | + Blueprint 源；画布为 `.canvas.json` 侧车（20） |
| `assets` | — | PromptTree / Rules / Skills / MCP（Studio 解析；外部 sync / 原生数据面，见 17） | 同左 |
| 节点覆写 | model / permission / timeouts | 同左 | 同左 |
| 热更新 | 全部种类 | 同左 | 同左 |

---

## 16. 测试要点

- **解析**：YAML 头的边界（正文含 `---`、BOM、CRLF、只有头没有正文），字段类型与未知字段，表驱动。
- **分层**：三层组合的笛卡尔积（存在 / 不存在 × 合法 / 非法），断言选中的层与是否回退。
- **热更新**：用临时目录 + 真实文件系统，测防抖合并、连续快速写入、原子替换、监听回退到轮询。
- **版本**：每个迁移步骤一份样例；「比程序新」与「缺省为 1」各一条。
- **冻结**：编译 → 删除配置文件 → 继续跑 Work，断言行为不变、`definitions` 引用的 blob 还在。
- **CLI**：`nan config validate` 的退出码与诊断格式在 `--non-interactive` 下稳定。

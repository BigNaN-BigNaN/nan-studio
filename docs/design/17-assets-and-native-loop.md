# 17 · 资产配装（assets）与原生 Loop 解耦边界

> 依赖：[06](06-agent-run-and-engines.md)、[10](10-configuration-and-agents.md)、[01 §8](01-kernel-and-events.md)、[07](07-workspace-and-isolation.md)、[09](09-gateway-protocol.md)。
> 落地：**R3**（assets + PromptTree 升级组装；外部 CLI 的 `via_assets_sync`；原生 Loop **独立包**经 `EngineDriver` 接入）。
> 与调研/占位的关系：06 §9「完整 PromptTree 放到 assets 专题」、README `assets` 模块、`EngineId = 'native'`——本文一次定清。

---

## 1. 要解决的矛盾（解题入口）

### 1.1 一份资产，两套引擎吃法不同

外部 CLI（R1）多数没有独立 system / 进不去进程内 MCP；原生 Loop 可以。若各搞一套「人设·规则·技能·MCP」模型，用户配两遍、Work 冻结两套，必漂。

**解法：磁盘与解析只在 NaN-Studio；消费经能力开关分叉。**

### 1.2 原生 Loop 要可独立深度研发

Native Loop 不是「Studio 里的一个文件夹里的业务代码」，而是**后续会长期演进的执行内核**（协议、工具面、上下文、供应商差异）。若写进 `runtime/engines/native/**` 并 import Work/Flow/assets 文件格式，会把 Studio 编排语义焊死进 Loop，两边都动不了。

**解法：硬解耦——唯一偶合面是 `EngineDriver`（+ Turn 数据契约）；Loop 零认知 Studio 领域。**

---

## 2. 硬解耦红线（D86）

| 规则 | 含义 |
|---|---|
| **包分离** | 原生 Loop 落在独立 workspace 包（工作名 `@nan-studio/native-loop`；将来可拆成独立仓库仍保持同一驱动契约）。**禁止**放进 `packages/core` / `engine` 业务目录或 `runtime/src/engines/native` 大块实现 |
| **依赖方向** | `native-loop` **只允许**依赖：驱动契约所需的最小类型（见 §2.1）。**禁止**依赖 `core`、`server`、`apps/*`、`sys-ops`、Studio 的 `assets` 文件解析、Work/Flow/Lease 类型 |
| **NaN-Studio 侧** | `runtime` 只保留 **薄适配器**（几十～百行量级）：读 `settings` 的 Provider、把本轮 `TurnRequest` 交给 Loop、把 `TurnHooks.requestPermission` 接到已有 Signal 桥、注入临时凭证 env |
| **编排仍在 Studio** | PromptTree / Rules / Skills / MCP **清单的解析与三层覆写**在 Studio（assets）；组装进 `TurnRequest` 后再交给 Loop。Loop 不读 `<home>/config/assets/**` |
| **测试** | Loop 包自带单测与假 Provider；Studio 侧只测适配器 +「assets → TurnRequest」；T2 用 Fake 或 Loop 的 test double，不把 Loop 内部实现当 Studio 单元测 |

### 2.1 契约放哪

- **`EngineDriver` / `TurnRequest` / `TurnHooks` / `StreamSink` / `TurnOutcome`**：已在 [06 §5](06-agent-run-and-engines.md) / engine ports——这是 **Studio 与一切引擎（含原生）的稳定 ABI**。
- 原生包实现 `EngineDriver`（`id: 'native'`），由 Studio 的 `EngineRegistry` 注册。
- 若将来契约要对外开源 Loop：允许把「纯数据 Turn 契约」再抽到更窄的包；**不得**反过来让 Studio 核心依赖 Loop。

```text
┌─────────────────────────────────────────────────────────┐
│  NaN-Studio                                              │
│  assets 三层 → ResolvedAssets → PromptAssembler          │
│       → TurnRequest（已折好的 prompt / system / 工具清单） │
│  runtime/thin NativeDriverAdapter                        │
│       → registry.get('native').runTurn(...)              │
│  ask Signal ← hooks.requestPermission（桥接，非 Loop 知 inbox）│
└──────────────────────────┬──────────────────────────────┘
                           │ 仅 EngineDriver 数据面
                           ▼
┌─────────────────────────────────────────────────────────┐
│  @nan-studio/native-loop（独立深度研发）                   │
│  Provider 协议、Agent Loop、工具执行、MCP client、流式解析  │
│  不知 Work / gate / FlowIR / Lease / Studio home 布局      │
└─────────────────────────────────────────────────────────┘
```

外部四家 CLI 适配器仍在 Studio `runtime`（它们是「适配脏活」，不是第二套编排内核）。

---

## 3. assets：Studio 拥有的那一份

### 3.1 磁盘与作用域

与 [10](10-configuration-and-agents.md) 同构：

```text
<configDir>/assets/
  prompts/          # PromptTree 片段（可组合）
  rules/            # 规则条文
  skills/           # 技能说明（+ 可选元数据）
  mcp/              # MCP 服务器清单（id、命令/URL、env 引用）
```

- 层：工作区 > 全局 > 内置；同 id **整份覆盖**（D62）。
- 格式：Markdown + YAML 头（与 Agent 一致，便于手改）；MCP 清单可用 JSON（一种 kind 一种格式，在专题内定死即可）。
- 热更新：走 ConfigWatcher 同一套管线；坏项标 `invalid`，不拖垮整台（对齐 10）。

### 3.2 PromptTree

> 助理侧按 Facet 条件剪枝、专项资产插拔的预期见 [assistant-prompt-facets.md](../research/assistant-prompt-facets.md)。

不可变递归树（Composite），叶子/节点 kind 至少包括：

`persona` | `rules` | `skill` | `task_template` | `turn_input` | `feedback`

- **R1 退化**：Assembler 等价于「persona + task_template + feedback」字符串替换（06 §9），视为 PromptTree 的退化展开。
- **R3**：Assembler **只吃** `ResolvedAssets` + 本轮 `PromptAssembleRequest`，按引擎 `systemPrompt` 能力 fold：
  - `fold_into_prompt`：折成单条 user 文本（可截断低优先级叶子并出诊断）
  - `native`：persona+rules → `TurnRequest.systemPrompt`；其余 → `input`；skills 可进「工具说明」字段（见下）而不是硬塞正文

### 3.3 Agent 如何引用

Agent 头字段（10 扩展，R3）增加可选：

```yaml
assets:
  rules: [safety-default, repo-style]   # id 列表
  skills: [patch-and-test]
  mcp: [filesystem, browser]            # 清单 id；是否对外部 CLI sync 见 §4
```

未写则仅用人设正文 + 节点模板（兼容 R1 Agent 文件）。

### 3.4 Work 冻结

启动时把用到的 `ResolvedAssets` 摘要（id、层、内容哈希）冻进 `work.created`（对齐 D19），保证回放与审计：本轮到底配了哪套规则。

---

## 4. 两种消费：`via_assets_sync` vs `native`

| | 外部 CLI | 原生 Loop |
|---|---|---|
| `capabilities.mcp` | `via_assets_sync` | `native`（契约值；实现在 Loop 包内） |
| Studio 做什么 | 将本轮 Resolved MCP/规则 **物化**到引擎约定目录/配置，再 `spawn` | 把 MCP 连接信息与工具清单作为 **TurnRequest 的数据字段** 传给 Loop（Loop 自行连接） |
| 失败 | 同步失败 → 本轮 `failed{ ASSETS_SYNC_FAILED }`，**不静默开跑** | 连接失败策略由 Loop 回报 `TurnOutcome.failed` 或工具级错误；Studio 不解析其内部 |

**工具清单字段**（R3 写入 06 `TurnRequest` 扩展，纯数据）：

```ts
// 示意：具体字段名在实现前锁进 protocol
readonly toolSurface?: {
  readonly skills: readonly { id: string; description: string }[];
  readonly mcp: readonly { id: string; transport: JsonValue; env?: Readonly<Record<string, string>> }[];
};
```

Studio 负责从 assets **解析出数据**；Loop 负责 **执行**。Loop 不出现「读 assets 目录」的代码路径。

---

## 5. Provider（模型接入）挂在哪

- **配置归 Studio**：`settings.json` 增加 `providers` / 假名表扩展（具体 schema 在实现前写入 10），密钥仅 `${env:…}`（D14）。
- **执行归 Loop**：薄适配器把「本轮选中的 Provider 配置快照」放进 `TurnRequest`（或 driver 构造期注入的只读选项）。Loop 实现 HTTP/SDK，Studio 不实现供应商协议。
- Agent `model: "@fast"` 仍按 10 解析成具体 model id + provider 别名，再交给 Loop。

这样 Provider 协议升级、新供应商接入 = **只改 native-loop 包**（或它的插件），不动 Work 状态机。

---

## 6. `ask`、资源锁、临时凭证（Studio 的桥，不是 Loop 的领域）

| 能力 | 谁实现 | 谁编排 |
|---|---|---|
| `hooks.requestPermission` | Loop 在需要时调用 | Studio 适配器 → Signal `permission.asked` → Run/inbox（06 §6.3） |
| 工具级资源锁 | Loop 在 shell/工具前可回调或遵守 Turn 内下发的锁规则数据 | 规则编译在 Studio（07）；**匹配执行**可在 Loop，但「锁桶状态」仍在 Studio LockScheduler——若跨进程成本高，R3 首版允许：锁规则作为 Turn 数据，Loop 内乐观遵守 + Studio 节点级仍兜底 |
| `NAN_STUDIO_*` 临时凭证 | Studio `TurnCredentialIssuer` 注入 `injectedEnv` | Loop / 外部 CLI 一视同仁当环境变量；Loop **不要**自己签发 Studio token |

权限模式：`ask` 仅当 `capabilities.permissionModes` 含 `ask`（原生）；外部 CLI 配置 `ask` → 编译期 `PERMISSION_UNSUPPORTED`（06 已定）。

---

## 7. 日常画面（人怎么用）

| 幕 | 行为 |
|---|---|
| 配资产 | 改 `<config>/assets/**` 或工作区层；热更后新 Work 用新快照；在途 Work 仍用冻结版 |
| 配模型 | `settings` 里 Provider；Agent 头选 `@假名` |
| 跑外部引擎 | 与 R1 相同；若声明了 mcp，开跑前 sync，失败则节点失败可见 |
| 跑原生 | Agent `engine: native`；Studio 只登记驱动；卡 `ask` 时收件箱出现权限项（Web/CLI 拍板） |
| 深研 Loop | 在 `@nan-studio/native-loop` 仓库/包内迭代；Studio 升级依赖版本即可，不改编排 |

---

## 8. 包与里程碑

| 包 / 目录 | 职责 | 里程碑 |
|---|---|---|
| `packages/protocol` + `runtime` + `config` 管线 | assets 格式、ResolvedAssets、PromptTree、Assembler、sync、TurnRequest 扩展 | R3 |
| `@nan-studio/native-loop` | Loop / Provider / 工具 / MCP client | R3 起可并行深研；Studio 仅薄适配 |
| `runtime/.../NativeDriverAdapter.ts` | 注册 `native`、注入桥接 | R3 |
| 外部 CLI adapters | 不变 + sync 钩子 | R1 已有；R3 加 sync |

---

## 9. 验收标准（R3 核心）

- **AC-A1 解耦编译**：`native-loop` 的 `package.json` 不得声明对 `@nan-studio/core` / `server` / `apps/*` 的依赖；CI 扫 import 违规即失败。
- **AC-A2 一份资产**：同一套 rules id，外部 CLI 与 native Agent 冻进 Work 的哈希一致（消费路径不同）。
- **AC-A3 sync 失败可见**：故意写坏 MCP 命令，外部引擎节点 → `ASSETS_SYNC_FAILED`，不产生成功 Turn。
- **AC-A4 ask 桥**：native 发起 permission → inbox 可见 → `permission.decide` 后 Loop 侧 Promise resolve（适配器测，可不启真模型）。
- **AC-A5 PromptTree 退化兼容**：仅有人设正文的 R1 Agent 在 R3 Assembler 下行为与 06 §9 表一致。

---

## 10. 刻意不做（留给 Loop 深研或更后里程碑）

- Studio 内实现具体模型厂商 SDK / 多模态复杂工具链  
- Loop 读取 Studio 的 SQLite、Work 事件、gate 语义  
- 将 PromptTree 编辑器做成 Web 配置页（可随 agent-center；资产文件先手改）  
- 为「助理」另建不经 Agent/assets 的提示词体系（助理 = `orchestrator` + builtin assets，见 10/19）  
- 跨机器共享 Loop 进程（本机驱动即可）

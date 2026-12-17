# 资产中心 · 引擎默认与模型假名 · 实现预期

> 状态：**已对齐方向、待实现**（可持续修订）。
> 对标只读：`D:\nan-dsh-plugin` 的 `EngineConfigView`（每引擎假名表 + ★默认）与 `resolveDynamicModel`。
> 权威契约已写在 [10 §3.2 / §6](../design/10-configuration-and-agents.md)；本文补齐 **产品面缺口** 与 **Web ↔ Nan CLI 同构路径**。
> 相邻：Conversation 呈现见 [conversation-transcript-ui.md](conversation-transcript-ui.md)；单拉入口见 [18](../design/18-agent-center-and-chat.md)。

---

## 1. 品读：为什么「上来跑不起来」

内置智能体（如 `developer` / `researcher`）头信息是：

```yaml
engine: codex
# 故意不写 model
permission: auto
```

语义（10 §6）：**省略 model → 用 `settings.engines.<engine>.defaultModel`**。  
所以开箱即用的闭环是：

```text
装好并登录某个 CLI
  → 在「引擎设置」里写清该引擎的 defaultModel（可写成 @假名）
  → 按需为该引擎维护 aliases
  → 智能体要么省略 model（跟默认），要么写 @假名
  → Web 单聊 / `nan run …` 同一套解析结果开跑
```

当前断点（实现层，不是契约层）：

| 断点 | 现状 | 后果 |
|---|---|---|
| 默认模型不可配 | 设置页只**展示**探测到的 `defaultModel`，不能写入 `settings.json` | 引擎默认长期空/漂移，智能体「看起来有引擎」实际无稳定模型 |
| 假名表无 UI / 无 CLI | `aliases` 协议有、loader 能解析，人只能手改 JSON | 假名形同虚设 |
| 选假名绑死具体 id | [`ModelSelect`](../../apps/web/src/components/ModelSelect.tsx) 选项 `value={target}`，写入的是具体模型 id | 改假名映射后智能体/发射台不跟随；与 10「Agent 写 `@名字`」相反 |
| CLI 不对称 | `nan engine` 有 list / models / login / install，**无** default / alias | 狗粮与脚本无法只靠终端完成开工配置 |

**结论**：资产中心不是「再造一套引擎配置」；它是**消费者**。真源必须是 **每引擎一张默认 + 假名表**，Web 设置与 `nan engine …` 同构可写。

---

## 2. 配置真源（不另起对象）

落在全局层 `config/settings.json`（通道 home：dev=`~/.ns-dev`，prod=`~/.ns`）：

```json
{
  "schemaVersion": 1,
  "engines": {
    "codex": {
      "defaultModel": "@fast",
      "aliases": {
        "fast": "gpt-5-codex-high",
        "deep": "o4-high"
      }
    },
    "agy": {
      "defaultModel": "gemini-4-hydrogen-medium",
      "aliases": {}
    }
  }
}
```

| 规则 | 说明 |
|---|---|
| **按引擎隔离** | 假名表只在该引擎下有效；`codex` 的 `@fast` 与 `agy` 的 `@fast` 互不相干 |
| **一跳解析** | 假名目标必须是具体模型 id，禁止 `@a → @b`（`MODEL_ALIAS_INVALID`） |
| **`@` 找不到即不可用** | `MODEL_ALIAS_NOT_FOUND` → Agent `invalid`，**不**静默退默认（10 已否掉插件旧行为） |
| **defaultModel 可写 `@假名`** | 载入期解析成具体 id；运行期 `TurnRecord.model` 只见具体 id |
| **智能体文件不定义假名** | 假名只活在 settings；Agent 只引用 |

「默认 CLI / 模型」解析顺序（2026-03-17 对齐）：

```text
1. 显式值（Agent 头 / 发射台覆写 / CLI --model|--engine）
2. 该引擎 settings.engines.<id>.defaultModel（可写 @假名）
3. 仅当上面都「找不到」时 → 全局默认（settings 级；未配置则字面量 "default"）
```

- **全局默认是兜底，不是覆盖**：有引擎级或 Agent 级显式配置时绝不抢戏。
- **未设置全局默认 → 传给引擎的模型名为 `"default"`**（交给外部 CLI / 原生引擎自己的默认策略），不假装解析成功成某个具体 id。
- 发射台仍可**当次覆写**引擎/模型，但不替代 settings 真源。

---

## 3. 智能体怎么用假名

| `model` 写法 | 含义 |
|---|---|
| 省略 | `settings.engines.<engine>.defaultModel`（解析后） |
| `@fast` | 该引擎 `aliases.fast` |
| `gpt-…` / 探测列表里的 id | 原样传给引擎 |

持久化铁律：

- UI / CLI **凡选择假名，必须写入 `@name`**（或 Agent 头里的 `model: "@name"`），禁止把解析后的具体 id 写回配置。
- 仅「自定义输入具体 id」才持久化裸 id。
- 展示层可渲染 `✦ fast → gpt-…`；存储层保持 `@fast`。

资产中心职责：

1. **只读消费**：列表/详情展示「引擎 · 解析后的模型 · 若来自假名则标 ✦」。
2. **另存 / 编辑工作区或全局 Agent** 时：引擎选择器 + 模型选择器（假名组优先）；保存进 `.md` 头。
3. **「新对话」发射台**：可选当次覆写 engine / model；覆写若选假名，Command 载荷同样带 `@name`，由 server 载入/开跑路径解析（与文件头同一函数）。
4. **不**在资产中心内嵌假名表编辑器——编辑入口统一在 **设置 · 引擎**（对标老插件 EngineConfigView），避免两处改 aliases。

资产正文（rules/skills/prompts）是否复用 `MarkdownView`：与 Conversation 调研稿对齐，**建议复用**，但不阻塞本篇引擎默认/假名落地。

---

## 4. Web 界面预期

### 4.1 设置 · 引擎（真源编辑面）

每个已注册引擎一行可展开卡片，在现有「安装 / 登录 / 模型列表」之上增加：

1. **默认模型**：下拉 =「假名组 + 已探测模型 + 自定义」；可存 `@假名` 或具体 id。
2. **假名表**：行编辑 `假名 → 模型 id`（datalist 用探测列表）；★/「设为默认」把 `defaultModel` 写成 `@该假名`；增删改写回 `settings.engines.<id>`（If-Match / etag）。
3. 空表引导文案：先登录并刷新模型，再「+ 新增假名」（如 `fast` / `deep`）。

对标老插件：假名行 + 星标默认；**不**引入 `alias:<uuid>` 档案 id——Studio 已定 `@名字` 字符串键（10），比插件更短、更好手改 JSON。

### 4.2 资产中心（消费者 + 发射台）

保持现布局（左：智能体 / 全部资产；右：人设、挂载、正文、三层覆盖说明），补强：

- 头栏明确：**引擎默认未配置**时出警告条（「请到设置为 `codex` 配置默认模型」），禁止假装能跑。
- 模型选择与设置页共用同一 `ModelSelect` 行为（写入 `@name`）。
- 「新对话」成功后进入单聊；Run 冻结的是**解析后**的具体 model（事件/Turn 可观测）。

### 4.3 单聊侧栏发射台

与资产中心同一套引擎/模型控件与解析语义，避免第三套。

---

## 5. Nan CLI 同构（必须跑通）

设计原则：**终端能独立完成开工配置**，不强制打开 Web。

### 5.1 建议命令（薄封装，最终写 settings）

```text
nan engine list [--probe]
nan engine models <engine> [--refresh]

nan engine default <engine> [--model <@alias|id>]
  # 读：省略 --model 时打印当前 defaultModel 与解析结果
  # 写：更新 settings.engines.<engine>.defaultModel

nan engine alias list <engine>
nan engine alias set <engine> <name> <modelId>
nan engine alias rm  <engine> <name>
```

实现要点：

- 内部走现有配置写入通道（`putConfig(settings)` + etag），**不做**第二套存储。
- `--json` 输出含：`raw`（`@fast`）、`resolved`（具体 id）、`aliases` 表。
- 假名非法 / 目标仍是 `@…` → 非 0 退出 + 诊断码与 Web 一致。

### 5.2 智能体与单拉

```text
nan config show agents/developer
  # 必须能回答：选中层、原文 model、@假名解析成了谁、引擎 default 是谁

nan run new --agent developer --workspace <id> [--engine …] [--model @fast|id]
nan run send <runId> --text …
```

- `--model @fast` 与文件头同一解析器。
- `nan config put agents <id> --file …` 手写 `@假名` 必须被 validate / show 正确理解。

### 5.3 推荐狗粮路径（dev 通道）

```text
pnpm nan engine list --probe
pnpm nan engine login codex          # 或 agy / cursor / …
pnpm nan engine models codex --refresh
pnpm nan engine alias set codex fast <concrete-id>
pnpm nan engine default codex --model @fast
pnpm nan config show agents/developer
pnpm nan run new --agent developer --workspace <id>
```

Web 设置里做的同一件事，刷新后 CLI `engine list` / `config show` 必须看见。

---

## 6. 解析与运行时（已有，勿分叉）

复用 [`packages/runtime/src/config/loader.ts`](../../packages/runtime/src/config/loader.ts) 的假名解析；禁止在 web / cli 再写一套 `resolveModel`。

| 阶段 | 行为 |
|---|---|
| 载入 / validate | `@` → 具体 id；失败则 Agent `invalid` |
| `run.create` / `run.send` | Turn 只带解析后 id |
| 展示 | 可用别名表反查，标成 `✦ fast → …`（可选） |

---

## 7. 验收（DoD 摘录）

1. 空 home：内置 Agent 在未配 `defaultModel` 时，资产中心与 `nan config show` 明确不可用/警告，不静默开跑假成功。
2. Web 设置可写某引擎 `defaultModel` + `aliases`，落盘 `settings.json`，热更新后 Agent 解析变化可见。
3. 智能体或发射台选假名后，磁盘/Command 中为 `@name`；改 aliases 映射后，未改 Agent 文件即可解析到新具体 id。
4. `pnpm nan engine default|alias …` 与 Web 改同一真源；`nan config show agents/…` 展示解析结果。
5. `pnpm nan run new --agent … --model @fast` 开出的 Turn.model 为解析后具体 id。
6. `pnpm check` 通过；不引入与 10 冲突的 `alias:` 前缀（遗留格式继续 `CONFIG_LEGACY_FORMAT`）。

---

## 8. 非目标

- 不在资产中心做引擎安装/登录（仍在设置 · 引擎）。
- 不恢复插件「假名删除静默退默认」。
- 不做跨引擎共享假名表。
- 不把假名解析下沉进各外部 CLI；Studio 边界解析后只传具体 id。
- Case / Canvas / Hub 不在本变更集展开。

---

## 9. 与资产中心整体规划的关系

| 主题 | 本文 | 后续另开 |
|---|---|---|
| 引擎默认 + 假名 + CLI 对称 | ✅ 锁定预期 | 实现任务拆条 |
| 资产正文 Markdown 复用 Conversation 的 `MarkdownView` | 建议复用 | 随 Conversation 落地顺带 |
| 三层覆盖另存 / 热更新文案 | 现状可接受 | 体验打磨 |
| 从中心「新对话」与单聊头栏字段一致 | 依赖本篇解析语义 | Conversation 头栏展示 |

---

## 10. 修订记录

| 日期 | 说明 |
|---|---|
| 2026-03-17 | 初稿：对标老插件每引擎假名+默认；锁定 settings 真源、`@name` 持久化、Web 设置编辑面与 `nan engine default/alias` 同构；资产中心为消费者 |
| 2026-03-17 | 补齐解析顺序：显式 → 引擎 default → 全局默认仅找不到时兜底；全局未设则模型字面量 `"default"` |

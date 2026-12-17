# AGY 任务：M1 · 全中文界面 + 智能体/提示词资产 + 任意工作区 + 单聊全引擎跑顺

> 全文丢给 AGY orchestrator（可用 Neon）。仓库：`D:\nan-studio`。  
> **本里程碑优先于** Canvas 活树 / 联邦 / 石墨大视觉 / Case 灰卡。那些后置。  
> 产品拍板：**界面全中文**；**先做智能体与提示词资产、工作区初始化**；**单聊跑顺**后再谈 Case/画布。

---

## 0. 里程碑定义（M1）

**一句话**：本机 Web **全中文**；可对**任意本地目录**初始化工作区；智能体与提示词资产可浏览/选用；**四家外部引擎 + native（若已有）单聊均能多轮跑顺**（含权限 Ask、中止、续聊）。

### 成功标准（人验收）

1. `cmd\start.bat`（或文档等价命令）→ 浏览器打开 → **界面文案中文**  
2. 能「添加/初始化工作区」：选 **任意目录**（不必是 nan-studio 本仓）→ 列表可见 → 可设为当前工作区  
3. **智能体中心**：列出 builtin（至少 researcher / developer / reviewer / orchestrator）→ 点「新对话」进入单聊  
4. **提示词/资产**：能看到该 Agent 关联的 prompts/rules/skills（只读浏览 + 刷新）；配置层覆写路径有说明  
5. **单聊跑顺**（对每个已接引擎至少一条通路）：  
   - `run.new` → 多轮发送 → 输出可见（流式或分段）→ 可中止  
   - `permission` Ask 能在 UI 中文答复（允许/拒绝）  
   - 会话可续（同 run 再 send）  
6. 引擎：**agy / cursor / codebuddy / codex 都要通**（适配器 + 本机探测/文档）；无 Key/未登录时 **中文明确失败原因**，禁止静默假成功；`simulated` 可作为无引擎时的兜底演示，但不得替代「四家已通」的验收条目  
7. 默认 **dev channel**；不做 IM；不静默 `lease.land`  
8. **工作区目录约定（已拍）**：初始化工作区时在该目录下创建 **`.ns/`**（原 design 中的工作区层 `.nan-studio/` **全量更名为 `.ns`**）。采用经典「清单在 Studio home + 仓内 `.ns` 放工作区层 agents/assets」；**不做** Pack/Binding 另套方案。

### 工作区与 `.ns`（M1 必须落地）

| 项 | 约定 |
|---|---|
| 初始化 | 用户选**任意目录** → 登记进 home 的 `workspaces.json` → 在该目录创建 `<root>/.ns/`（若不存在） |
| `.ns/` 内容 | 工作区层配置：agents / assets / flows 等（对齐原 10「repo 模式」目录形态，路径段从 `.nan-studio` 改为 `.ns`） |
| Studio home | 通道 home 亦统一更名：`~/.nan-studio` → **`~/.ns`**，`~/.nan-studio-dev` → **`~/.ns-dev`**（代码、12、cmd、AGENTS、文档全改）；`NAN_STUDIO_HOME` 可保留兼容别名，但默认路径用 `.ns` |
| 迁移 | 若检测到旧路径 `.nan-studio` / `~/.nan-studio*`：启动或 `workspace` 命令时中文提示迁移/拷贝到 `.ns`，或自动 rename（写清策略，忌静默丢数据） |
| git | runbook 说明：`.ns` 内哪些可提交、哪些应 gitignore（密钥/本机覆盖） |

全仓字符串/文档/实现：工作区层与默认 home 的 **`.nan-studio` 标识改为 `.ns`**（含 `resolveWorkspaceConfigDir`、测试、README、design 10/03/12 等回写）。

### 明确后置（M1 不做或灰显）

- Case 活树 / 灰卡拉合 / 联邦 Hub  
- Blueprint 大编辑器、石墨仪器台大改版（**允许**：先把现壳文案全中文化，小改导航；大视觉可另任务）  
- Pack + Binding 分拆方案（已否决，走 `.ns` 初始化）

---

## 1. 主界面（M1 信息架构）

导航以中文为主轴（不要默认进 Canvas）：

| 入口 | 中文名 | 职责 |
|---|---|---|
| 工作区 | 工作区 | 添加任意目录、查看拓扑/隔离、设当前 |
| 智能体 | 智能体 | 列表、详情、资产、开单聊 |
| 单聊 | 单聊 | 当前/历史 Run；主对话舞台 |
| 设置 | 设置 | 通道说明、引擎探测、资产路径说明 |
| （可选灰显） | 画布 / 蓝图 / 联邦 | 标注「后续里程碑」或隐藏 |

登录页、按钮、空态、错误码旁注：**中文**。技术 id（runId、buildId）可 mono 英文。

---

## 2. 工作区初始化（任意目录 + `.ns`）

必交付：

- CLI 与/或 Web：`添加/初始化工作区` → 输入任意绝对路径 →  
  1. 写入 Studio home（`~/.ns-dev` 等）的 `workspaces.json`（`configMode: 'repo'` 为默认）  
  2. 在该路径创建 **`<root>/.ns/`** 骨架（agents/assets 目录可空 + 简短 README 中文）  
- 校验：路径存在；非 git 也可登记（拓扑 `non_git` 诚实展示）  
- `isolation` 可选/默认按 07；不支持时中文提示降级  
- 列表：标题、路径、策略、当前标记、`.ns` 是否已就绪  
- **不要**写死本仓路径；默认空让用户自选  
- 代码/文档中所有工作区层目录名 **`.nan-studio` → `.ns`**；默认 home **`~/.nan-studio*` → `~/.ns` / `~/.ns-dev`**

文档：`docs/runbooks/m1-workspace-and-chat.zh.md`（如何添加目录、`.ns` 里有什么、如何开聊）。

---

## 3. 智能体与提示词资产

- 展示 builtin agents（runtime `resources/builtin/agents` + 配置层覆写）  
- 每个 Agent：显示名（中文优先，可来自 frontmatter）、engine、model、权限摘要  
- 资产：挂载的 prompts/rules/skills 列表；点开只读正文；说明「改文件后热更新/刷新」  
- orchestrator 可开聊，但 M1 **不要求** Case 规划灰卡；单聊即可  
- 补中文空态：「尚未选择智能体」「尚未配置工作区」

---

## 4. 单聊跑顺（四家引擎都要通）

对 **agy、cursor、codebuddy、codex** 各做：

1. `engine probe` / 设置页探测：已安装？可执行？中文状态  
2. 适配器路径已接（现有 `packages/runtime/src/engines/external/*`）修到真能拉起  
3. Web 单聊选该 engine 的 Agent（或临时指定）→ 多轮对话  
4. 无凭据：UI/CLI **中文报错**（如未登录 Cursor、无 API Key），附 runbook 一节「如何登录/配置」  
5. 自动化：可用 fake 保 CI；另写 `temp/M1-ENGINE-MANUAL.md` 列出四家**手工冒烟步骤**（用户本机执行）——验收「通」= 适配+探测+错误可读+有 Key 时能聊；CI 不强制真联网  

native-loop：若 Agent 配置为 native，同样要能聊或中文说明未配 Provider。

单聊 UI 最低：消息列表、输入框、发送、中止、Ask 弹层/侧栏、可选「关联工作区 cwd」（有工作区则 Run cwd 指向该 root 或 lease；M1 可不强制 worktree，**direct/serial 能聊即可**；改码+Diff 标为 M1.1 可选加分）。

---

## 5. 启动与中文

- 更新 `cmd/start.bat` / `web.bat`：启动后进中文界面；打印中文下一步（「请添加工作区 → 智能体 → 新对话」）  
- 全站用户可见字符串中文化（`apps/web`）；CLI 面向人的帮助亦可中文或中英（Web 必须中文）  
- `data-testid` 保留英文，避免 e2e 脆

---

## 6. 测试与文档交付

| 交付 | 要求 |
|---|---|
| `temp/M1-ACCEPTANCE.md` | 对照成功标准逐项 ✅/⚠️/❌ |
| `temp/M1-ENGINE-MANUAL.md` | 四家引擎本机冒烟 |
| `docs/runbooks/m1-workspace-and-chat.zh.md` | 用户向导 |
| 测试 | 工作区登记、中文关键文案或路由、单聊 simulated e2e；四家用 fake 回归不破 |
| 门禁 | `pnpm check` 绿；相关 e2e 绿 |

---

## 7. 不做

- Case 拓扑 / 联邦 / 大视觉翻修抢主路径  
- 强制本仓 dogfood  
- 假称四家已在 CI 联网通过  

---

## 8. 粘贴头

```text
按 D:\nan-studio\temp\prompt-m1-zh-agents-workspace-chat.md 执行。
里程碑 M1：全中文 Web；任意目录初始化工作区并创建 <root>/.ns/；智能体+提示词资产；单聊四家引擎都要通。
全仓将工作区层与默认 home 的 .nan-studio 更名为 .ns / ~/.ns / ~/.ns-dev（含迁移策略）；主入口工作区/智能体/单聊；Canvas/Case/联邦后置。
不做 IM；不静默 land；不做 Pack 方案。
交付 temp/M1-ACCEPTANCE.md、M1-ENGINE-MANUAL.md、docs/runbooks/m1-workspace-and-chat.zh.md；pnpm check 绿。
```

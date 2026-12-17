# M1 操作指南：工作区初始化、智能体资产与多引擎单聊（dev 通道）

本文档说明如何在 Windows 本地通过 **`dev` 通道**启动 NaN-Studio，完成任意本地目录的工作区接入与 `<root>/.ns/` 初始化、浏览与热加载智能体及提示词资产，并与 5 种执行引擎（`agy`、`cursor`、`codebuddy`、`codex`、`native`）进行单聊、续聊、中断与工具授权交互。

> [!IMPORTANT]
> **通道隔离约定**
> - 本文档所有操作默认运行在 **`dev` 通道**（数据目录 `~/.ns-dev`，默认端口 `47220`）。
> - `prod` 通道保留在 `~/.ns`（默认端口 `47120`）；`test` 通道使用显式 `--home` 与随机端口 `0`。
> - 日常开发与 M1 试用**不要修改或覆盖 `~/.ns`**。

---

## 1. 启动 Web 与服务（dev 通道）

在仓库根目录执行：

```bat
cmd\start.bat
```

或使用开发快捷脚本：

```bat
cmd\web.bat
```

脚本行为说明：
1. 自动切换控制台编码为 UTF-8（`chcp 65001 >nul`），输出中文引导。
2. 若尚未构建发布包或需要构建 `dist/`，会启动受控服务并绑定 `dev` 通道（`~/.ns-dev`，`47220` 端口）。
3. 自动签发本地登录 ticket 并在浏览器打开主入口 `/`（默认进入 **工作区** 页面，而非直接跳入 Canvas 编排视图）。

等价 CLI 命令：

```powershell
pnpm build:release
pnpm nan start --open
```

`pnpm nan` 固定映射为 `--channel dev`（`~/.ns-dev`）。

---

## 2. 任意本地目录工作区接入与 `.ns/` 初始化

NaN-Studio 不再要求将代码挂载在本仓 `D:\nan-studio` 下。任意已存在的本地目录（无论是否是 Git 仓库）均可作为工作区接入：

### 2.1 在 Web 界面初始化

1. 在顶部导航点击 **「工作区」**。
2. 点击 **「选择本地目录…」**，在弹窗内的本地目录浏览器中（支持用户目录/桌面/磁盘盘符快捷跳转及关键字筛选）挑选任意已存在的本地文件夹（例如 `D:\projects\my-app` 或非 Git 目录 `D:\notes\scratch-dir`）。
3. 选定目录后页面会**自动开始检测**，并实时展示目录类型（Git 仓库或「普通目录（非 Git）」）与是否已存在 `<root>/.ns/`。
4. 如需调整展示名称或 ID（默认自动按目录名填充），确认后点击 **「添加并初始化 .ns」** 即可完成登记。

### 2.2 等价 CLI 初始化

```powershell
# 预览目录状态
pnpm nan workspace inspect D:\projects\my-app

# 登记并初始化 <root>/.ns/（自动切换为当前激活工作区）
pnpm nan workspace init D:\projects\my-app --title "我的项目"

# 查看/切换/移除（仅移除登记与释放租约，不删除原目录内容）
pnpm nan workspace list
pnpm nan workspace use <workspaceId>
pnpm nan workspace remove <workspaceId>
```

### 2.3 `<root>/.ns/` 目录骨架与 Git 管理建议

初始化会在工作区根目录生成如下结构：

```text
<root>/.ns/
├── agents/            # 工作区级自定义智能体定义（*.md，YAML frontmatter）
├── assets/
│   ├── prompts/       # 可复用提示词片段（*.md）
│   ├── rules/         # 注入智能体的团队规范（*.md）
│   ├── skills/        # 专项技能说明（*.md）
│   └── mcp/           # 工作区级 MCP 配置
├── flows/             # 工作区流程/蓝图资产
└── README.md          # 工作区 .ns 说明文件
```

建议配合 `.gitignore` 使用：
- **建议提交 Git**：`.ns/agents/`、`.ns/assets/`、`.ns/flows/`、`.ns/README.md`（团队共享提示词与智能体资产）。
- **建议忽略（加入 `.gitignore`）**：`.ns/synced-assets/`、`.ns/attachments/`（运行时派发到外部 CLI 的临时同步产物与附件，不建议入库）。

---

## 3. 智能体（Agents）与提示词资产管理

1. 点击顶部导航 **「智能体」**。
2. 默认内置 4 个中文可读智能体：
   - **调研分析员（researcher）**：只读检索代码库与输出事实摘要。
   - **功能开发者（developer）**：实施编码修改与基础验证。
   - **代码评审员（reviewer）**：检查回归风险、依赖边界与测试充分性。
   - **任务统筹员（orchestrator）**：负责复杂问题拆解与单聊总控。
3. 选中任意智能体后，右侧面板展示：
   - 配置的引擎、模型、权限模式（`read_only` / `ask` / `auto`）与挂载规则/技能标签。
   - 只读 **提示词与资产预览**（点击列表中的 `prompts` / `rules` / `skills` / `mcp` 即可查看原文）。
   - **覆盖优先级说明**：`内置 builtin 默认资产` < `用户全局 ~/.ns-dev/`（或 `~/.ns/`）< `当前工作区 <root>/.ns/`。
4. 在磁盘上新增或修改 `~/.ns-dev/` 或 `<root>/.ns/` 下的 Markdown 文件后，文件监视器会触发热重载；也可直接点击右上角 **「刷新」** 按钮立即拉取最新快照。
5. 可直接选择覆写引擎/模型后点击 **「用此智能体开始单聊」**，或点击 **「复制自定义智能体 ID」** 用于新建/定制。

---

## 4. 多引擎单聊、多轮续聊与工具授权

### 4.1 发起与管理单聊

1. 点击顶部导航 **「单聊」**（或从「智能体」页直接发起）。
2. 新建会话前可选择：
   - **工作区**：绑定当前活跃工作区（决定 `cwd` 与工作区 `.ns` 资产注入）。
   - **智能体** 与 **覆写引擎 / 模型**：支持 `agy`、`cursor`、`codebuddy`、`codex`、`native`。
3. 输入提示词发送后，界面实时展示流式文本输出、工具调用记录、耗时与报错信息；在同一会话框继续发送消息会自动触发多轮续聊（外部 CLI 使用各自 `--resume` / `exec resume` 参数承接上下文，`native` 在会话内存历史基础上继续推理）。
4. 执行中可点击 **「中止」** 终止当前轮次进程树（Windows 下通过进程树清理避免残留子进程锁目录）。
5. 当使用权限为 `ask` 的 `native` 智能体触发写文件或执行命令时，页面会弹出中文 **工具授权确认卡片**（显示工具名与参数预览），可选择 **「允许执行」** 或 **「拒绝」**。

### 4.2 Canvas / Case / 联邦的定位

M1 将 **「工作区 / 智能体 / 单聊 / 设置」** 设为一级主入口；**Canvas / 工作台（Desk）/ 蓝图（Blueprints）/ 联邦（Federation）** 收纳于顶栏 **「更多」** 菜单中（单机模式下联邦隐藏），作为后续里程碑的演进能力保留。

---

## 5. 5 家引擎的环境与鉴权准备

可在 Web **「设置 -> 引擎可用性与登录状态」** 点击 **「探测全部引擎」**，或执行：

```powershell
pnpm nan engine list --probe
```

各引擎认证方式及未认证行为说明：

| 引擎 ID | 安装命令与路径覆写环境变量 | 认证方式（任选其一） | 未登录 / 缺 Key 时行为 |
| --- | --- | --- | --- |
| `agy` | 终端 `agy` 可执行或 `%LOCALAPPDATA%\agy\bin\agy.exe`（可用 `NAN_AGY_BIN` 覆写） | 运行 `agy login` 完成系统凭据登录，或设置环境变量 `GEMINI_API_KEY` | Probe 显示未登录提示；单聊明确返回中文 `ENGINE_AUTH_REQUIRED` 报错（绝不静默假成功）。 |
| `cursor` | 优先识别 `cursor-agent` 或 `%LOCALAPPDATA%\cursor-agent\versions\*`（自动排除 IDE GUI 包装器 `resources/app/bin/cursor.cmd`，可用 `NAN_CURSOR_BIN` 覆写） | 运行 `cursor-agent login` 登录，或设置 `CURSOR_API_KEY` / `GROK_BUILD_API_KEY` | Probe 检测 `cursor-agent status`；未登录时单聊返回中文 `ENGINE_AUTH_REQUIRED`。 |
| `codebuddy` | PATH 上的 `codebuddy` 或全局 npm 包 `@tencent-ai/codebuddy-code`（自动解包直连 `node.exe`，可用 `NAN_CODEBUDDY_BIN` 覆写） | 运行 `codebuddy` 登录，或配置环境变量 / `~/.codebuddy/settings.json` 中的 `CODEBUDDY_API_KEY` / `CODEBUDDY_AUTH_TOKEN` | 若仅检测到 `~/.codebuddy/local_storage` 且未显式配置 Env Key，Probe 状态为 `unknown` 并附带登录引导；运行时鉴权失败返回中文 `ENGINE_AUTH_REQUIRED`。 |
| `codex` | PATH 上的 `codex` 或全局 npm 包 `@openai/codex`（可用 `NAN_CODEX_BIN` 覆写） | 运行 `codex login` 登录，或设置 `OPENAI_API_KEY` | Probe 调用 `codex login status` 检测是否出现 `Not logged in`；单聊带 `--skip-git-repo-check` 适配非 Git 目录；未登录返回中文 `ENGINE_AUTH_REQUIRED`。 |
| `native` | 内置执行环，无需外部 CLI | 在「设置」或 `~/.ns-dev/settings.json` 配置 `providers.<id>`（如 `protocol: "openai_compatible"`、`baseUrl`、`apiKeyEnv`）与 `engines.native.provider`，并在环境变量配置对应 API Key | 未配置 provider 或环境变量缺失 Key 时，Probe 标记为未配置/未认证，运行立即报错 `ENGINE_AUTH_REQUIRED`（已移除早期静默降级 `FakeProvider` 行为）。 |

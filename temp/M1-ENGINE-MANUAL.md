# M1 本地引擎联调与真实环境冒烟手册（M1-ENGINE-MANUAL）

本手册用于区分 **自动化测试（Fake CLI / Mock OpenAI Server）** 与 **本机真实 CLI / 真实 API Key** 的手工冒烟验证。

---

## 1. 本机真实环境无损探测基线（非破坏性检查记录）

在未发送真实推理请求/未篡改本机用户目录（`~/.ns`、`~/.codebuddy` 等）的前提下，本机 Windows 环境已观测到如下 CLI 基础事实：

1. **`agy`**
   - 位置：`C:\Users\jackynlin\AppData\Local\agy\bin\agy.exe`
   - 版本：探测输出 `1.5.32`
   - 模型列表命令：`agy models` 可正常返回制表符分隔的模型清单
   - 备注：集成测试修复前的偶然实测中，真实 `agy` CLI 也实际响应了中文两轮 `--resume` 续聊请求并正常返回。
2. **`cursor` (`cursor-agent`)**
   - 位置：`C:\Users\jackynlin\AppData\Local\cursor-agent\cursor-agent.cmd`（版本目录 `versions\2026.12.15-99da7c2`）；注意 `D:\Program Files\cursor\resources\app\bin\cursor.cmd` 为 IDE GUI 入口，已被 `adapters.ts` 显式排除。
   - 鉴权命令：`cursor-agent status` 返回 `Logged in as jackynlin@tencent.com`
   - 模型列表命令：`cursor-agent --list-models` 返回 `Available models` 标题与 `<id> - <label>` 列表。
3. **`codebuddy`**
   - 位置：`C:\Users\jackynlin\AppData\Roaming\npm\codebuddy.cmd`（指向无扩展名脚本 `node_modules\@tencent-ai\codebuddy-code\bin\codebuddy`，已由 `unwrapNpmGlobalScript` 直连 `node.exe` 启动）
   - 版本：`2.179.3`
   - 本地凭据检查：`~/.codebuddy/settings.json` 中当前无 `env.CODEBUDDY_API_KEY`，存在 `~/.codebuddy/local_storage`；因此无 API Key Env 时 Probe 应如实显示为 `unknown`（需在终端确认是否已登录）。
4. **`codex`**
   - 位置：`C:\Users\jackynlin\AppData\Roaming\npm\codex.cmd`（`@openai/codex`）
   - 版本：`codex-cli 0.163.0`
   - 鉴权命令：`codex login status` 输出 `Not logged in`；`codex --help` 验证支持 `exec --skip-git-repo-check` 与 `exec resume`（`resume` 不带 `-s` 参数）。

---

## 2. 真机手工冒烟检查清单（每个引擎执行两条：无 Key/未登录报错 + 有凭据多轮）

> [!CAUTION]
> **执行原则**
> - 请先启动 `cmd\start.bat`（使用 `dev` 通道 `~/.ns-dev`），确保新建/绑定的是测试临时目录（如 `D:\tmp\m1-smoke-dir`），避免在未审查的目录执行写操作。
> - 如果某台机器上某个 CLI 尚未安装或尚未登录，请在下方记录框勾选实际情况，**严禁伪造“真实通过”**。

### 2.1 `agy`

- **用例 A（未认证报错）**：清空 `GEMINI_API_KEY` 且确保 `agy logout` 状态（或模拟无效 Key）后发消息 -> 预期：单聊卡片返回中文失败提示（含 `ENGINE_AUTH_REQUIRED` / `未登录或缺少 API Key`），不返回伪造成功回复。
- **用例 B（有凭据多轮）**：确保 `agy login` 已登录或设置 `GEMINI_API_KEY`；在「设置」点击「探测全部引擎」确认显示「已就绪」并列出模型；在「单聊」选择任意测试目录，发送第 1 轮消息确认流式返回后再发送第 2 轮确认上下文承接（如记住前轮数字/代号）。
- **验证状态**：`[ ] Case A 未认证拦截` / `[ ] Case B 多轮实测（说明：集成调试期曾偶然观测真实 agy 两轮中文续聊返回，待正式人工闭环签收）`

### 2.2 `cursor`

- **用例 A（未认证报错）**：未登录 `cursor-agent` 且无 `CURSOR_API_KEY` 时运行单聊 -> 预期：报错中文 `ENGINE_AUTH_REQUIRED`，提示 `cursor-agent login` 或配置 `CURSOR_API_KEY`。
- **用例 B（有凭据多轮）**：本机 `cursor-agent status` 已显示 `Logged in as jackynlin@tencent.com`；探测后应识别为「已就绪」，发起第 1 轮 + 第 2 轮（`--resume`）问答验证成功返回。
- **验证状态**：`[ ] Case A` / `[ ] Case B`

### 2.3 `codebuddy`

- **用例 A（未认证报错）**：在未登录且无 `CODEBUDDY_API_KEY` / `CODEBUDDY_AUTH_TOKEN` 时发送单聊 -> 预期：返回中文 `ENGINE_AUTH_REQUIRED` 报错（若进程返回 401/unauthenticated），不出现静默成功。
- **用例 B（有凭据多轮）**：通过终端 `codebuddy` 完成登录或配置 `~/.codebuddy/settings.json` 中 `env.CODEBUDDY_API_KEY`；探测列表可见模型（如 `--help` 解析列表）；验证第 1 轮与第 2 轮 `--resume` 对话连贯。
- **验证状态**：`[ ] Case A` / `[ ] Case B`

### 2.4 `codex`

- **用例 A（未认证报错，本机可直接复现）**：本机 `codex login status` 当前为 `Not logged in` 且未设置 `OPENAI_API_KEY` -> 预期：Probe 显示 `未认证/未登录`，在单聊中选择任意普通（非 Git）目录发送消息，预期返回明确中文报错（提示执行 `codex login` 或设置 `OPENAI_API_KEY`）。
- **用例 B（有凭据多轮）**：执行 `codex login` 或设置 `OPENAI_API_KEY` 后重试「探测全部引擎」-> 状态变为「已就绪」，在非 Git 目录与 Git 目录分别完成第 1 轮（`exec --skip-git-repo-check`）与第 2 轮（`exec resume`）测试。
- **验证状态**：`[ ] Case A` / `[ ] Case B`

### 2.5 `native`

- **用例 A（无 Provider / 无 Key 报错）**：在默认空 `~/.ns-dev`（未配置 `settings.providers` 或删除环境变量 Key）下用 `native` 智能体发送消息 -> 预期：Probe 与单聊均明确给出中文 `ENGINE_AUTH_REQUIRED`（提示配置模型服务商 `provider` 与 `apiKeyEnv`），已移除旧版静默退化到 `FakeProvider` 的行为。
- **用例 B（真实兼容 OpenAI 接口多轮 + Ask 授权）**：在「设置」或 `~/.ns-dev/settings.json` 填入真实 `openai_compatible` 端点与可用 Key Env，测试普通多轮问答以及会触发文件修改 tool call 的提示词，验证弹出中文 `允许执行` / `拒绝` 授权卡片并正确继续执行。
- **验证状态**：`[ ] Case A` / `[ ] Case B`

---

## 3. 常见问题排查

1. **Windows 识别到 Cursor IDE 而不是命令行 Agent**：确认 `where cursor-agent` 能找到 `%LOCALAPPDATA%\cursor-agent\cursor-agent.cmd`；若安装在非默认目录，可设置环境变量 `NAN_CURSOR_BIN` 指向实际脚本或 `index.js`。
2. **`codebuddy` / `codex` `.cmd` 参数截断或乱码**：适配器已使用 `unwrapNpmGlobalScript` 自动解析全局 npm shim 并直接调用 `node.exe` 执行底层 JS/无扩展名入口，避免经由 `cmd.exe` 解析引号和换行 prompt。
3. **长时间无输出或手动中止后目录被占用**：点击 Web 端「中止」会等待进程树清理（最多 1500ms）后再结束轮次，避免外部 CLI 子进程持有临时目录句柄。

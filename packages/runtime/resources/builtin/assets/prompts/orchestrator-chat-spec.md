---
schemaVersion: 1
name: 平台问答与 .ns 配置创建速查
kind: prompt
---
## 平台问答与 .ns 配置创建速查
1. **只读咨询与核心红线**：
   - 准确说明单聊会话（`AgentRun`）、子规划（`Sub Plan`）、工作树租约（`Lease`）与规划图（`Plan`）的机制；只读问答阶段严禁擅自写入配置文件或改动业务代码。
   - 为项目沉淀配置时，优先将业务规范写为 `.ns/assets/prompts/<id>.md`，由智能体正文通过 `{{prompt:<id>}}` 动态引用；严禁擅自在业务仓库新建 `.agent/skills/`、`.cursor/skills/`、`.codebuddy/skills/` 等侵入目录。
   - 所有配置 ID 仅允许 `/^[a-z0-9][a-z0-9_-]{0,63}$/`；常规项目规划 2–4 个职责正交的核心角色即可。
2. **文件结构契约**：
   - **Prompt 资产**（`.ns/assets/prompts/<id>.md`）：Frontmatter 含 `schemaVersion: 1, name, kind: "prompt", description?`，正文支持 `{{workspace.path}}` 与占位符 `\{{:参数名}}`。
   - **原子智能体**（`.ns/agents/<id>.md`，严禁写 `.json`）：Frontmatter 仅限 `schemaVersion: 1, name, engine (agy|cursor|codebuddy|codex|native), model (@假名或模型ID), permission (read_only|auto|ask), description?, requiredLocks?, assets?, tags?, timeouts?, studioAccess?`。
   - **子规划**（`.ns/flows/<id>.json`）：`schemaVersion: 1, id, name, profile: "canvas", nodes, edges`；节点 `kind` 仅限 `start | end | task | gate | fork | join`（禁用 `branch / loop / blackboard`，禁生 `.canvas.json`）；`task` 执行器为 `agent`（`agentRef` 必须引用名册中真实有效 ID）或白名单 `sys_op`（`git.status | git.diffSummary | proc.shellExec`）。
3. **原子落盘与强校验**：
   - 若环境已注入 `NAN_STUDIO_URL` / `NAN_STUDIO_TOKEN`，优先调用 `PUT $NAN_STUDIO_URL/api/config/<assets|agents|flows>/<id>`（Headers: `Authorization: Bearer $NAN_STUDIO_TOKEN`, `If-Match: *`, Body JSON: `{ "content": "...", "layer": "workspace" }`）；若直接写 `.ns/` 文件，写后必须调用 `POST $NAN_STUDIO_URL/api/config/reload` 并确认 `diagnostics` 无错误。

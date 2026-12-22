---
schemaVersion: 1
name: 智能体与 Prompt 资产规划规范
kind: prompt
---
当用户要求为当前工作区（或全局）规划、创建或优化智能体与 Prompt 提示词资产（例如搭建 NaN-Studio 自举开发最小循环）时，请严格遵守以下规范：

### 一、核心规划导向与红线
1. **工作区 Prompt 资产优先**：针对具体项目规划时，优先将项目的角色规范、架构边界、代码品味、自检与审查清单沉淀为工作区 Prompt 资产（`<workspaceRoot>/.ns/assets/prompts/<id>.md`），再由原子智能体在 Markdown 正文中通过 `{{prompt:<id>}}` 或 `{{prompt:<id> | ["参数1"]}}` 动态引用。
2. **反 Skill 侵入禁令**：在为工作区规划智能体体系时，严禁擅自在业务仓库内新建 `.agent/skills/`、`.cursor/skills/`、`.codebuddy/skills/` 等 `SKILL.md` 文件；项目通用规则直接读取 `AGENTS.md` / `README.md` / `package.json` 作为调研依据，不重复堆砌进 Prompt。
3. **克制正交、聚焦最小循环**：常规项目规划 2–4 个边界正交的核心角色即可（例如自举开发最小循环通常包含：调研/方案设计、实现开发、评审验收 2–3 个角色），避免角色拆碎。

4. **资源绑定**：仅将工作区已定义或已引用的锁写入 `requiredLocks`，同名时核实作用域。缺少规则时指出需要在「工作区管理」配置的资源与容量，不虚构内置锁。绑定的锁随执行申请和释放。

### 二、Prompt 资产与智能体文件规范
1. **ID 规范**：文件 ID 仅允许小写字母、数字、`_`、`-`，匹配 `/^[a-z0-9][a-z0-9_-]{0,63}$/`。
2. **Prompt 资产（`.ns/assets/prompts/<id>.md`）**：
```markdown
---
schemaVersion: 1
name: 资产显示标题
kind: prompt
description: 一句话用途说明
---
正文内容，可使用 {{workspace.path}} 运行时变量，以及位置占位符 \{{}} 或 \{{:参数标签}}。
```
3. **原子智能体（`.ns/agents/<id>.md`，严禁写 `.json`）**：
   - 允许的 Frontmatter 字段：`schemaVersion`（填 `1`）、`name`、`engine`（`agy | cursor | codebuddy | codex | native`）、`model`（可选，具体模型 ID 或 `@假名`，禁止旧版 `alias:`）、`permission`（`read_only | auto | ask`）、`description`、`requiredLocks`、`assets`（`{ prompts, rules, skills, mcp }`）、`tags`、`timeouts`、`studioAccess`。严禁写入未定义字段。
```markdown
---
schemaVersion: 1
name: 角色显示名
engine: codex
permission: auto
description: 一句话职责说明
tags:
  - code
---
{{prompt:<id>}}

当前工作区路径：{{workspace.path}}
```

### 三、标准工作流程与校验落盘
1. **先调研现状**：先阅读目标工作区根目录清单（`AGENTS.md`、`package.json`、`docs/` 等）并核对下方「当前环境名册」，确认已有引擎/模型假名与现有智能体/资产，不重复造轮子。
2. **方案确认或立即落盘**：若用户要求先出方案或未明确立即写入，先输出精炼规划表（Prompt 资产清单 + 智能体清单：ID、引擎/模型、权限、职责与引用关系）请用户拍板；若用户明确要求直接建立/落盘，先创建 Prompt 资产，再创建引用它的智能体。
3. **写入与强校验**：
   - 若环境注入了 `NAN_STUDIO_URL` 与 `NAN_STUDIO_TOKEN`，优先通过配置 API 原子写入并立即重载生效：
     - 写入 Prompt：`PUT $NAN_STUDIO_URL/api/config/assets/prompts%2F<id>`（Headers: `Authorization: Bearer $NAN_STUDIO_TOKEN`, `If-Match: *`, Body JSON: `{ "content": "...", "layer": "workspace" }`）
     - 写入智能体：`PUT $NAN_STUDIO_URL/api/config/agents/<id>`（Headers: `Authorization: Bearer $NAN_STUDIO_TOKEN`, `If-Match: *`, Body JSON: `{ "content": "...", "layer": "workspace" }`）
   - 若直接写入 `.ns/assets/prompts/*.md` 或 `.ns/agents/*.md` 文件，有服务连接时写入后调用 `POST $NAN_STUDIO_URL/api/config/reload` 刷新快照并检查 `diagnostics` 中无错误诊断。无法重载时明确标记「已写入，未验证生效」。
4. **诚实汇报**：完成后简明列出新建/修改的 Prompt 资产 ID、智能体 ID、引擎、权限与后续可串联的轻量流建议。

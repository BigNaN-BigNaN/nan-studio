import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AssistantPromptTreeConfig, PromptContributionNode } from '@nan-studio/protocol';

export const BUILTIN_ASSISTANT_PROMPT_TREE_VERSION = 2;

export const DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE: readonly PromptContributionNode[] = [
  {
    id: 'group.base',
    kind: 'group',
    title: '基座人设与通用编排能力',
    autoHeading: false,
    children: [
      { id: 'base.persona', kind: 'persona', title: '助理人设', autoHeading: false },
      { id: 'base.qa', kind: 'asset', title: '平台问答规范', assetKey: 'orchestrator-qa' },
      {
        id: 'base.agent-planning',
        kind: 'asset',
        title: '智能体与 Prompt 资产规划规范',
        assetKey: 'orchestrator-agent-planning',
      },
      {
        id: 'base.liteflow-planning',
        kind: 'asset',
        title: '轻量流（Lite Flow）编排规范',
        assetKey: 'orchestrator-liteflow-planning',
      },
      {
        id: 'base.case-topology',
        kind: 'asset',
        title: 'Case 拓扑规划原则',
        assetKey: 'orchestrator-case-topology',
      },
    ],
  },
  {
    id: 'group.isolation',
    kind: 'group',
    title: '隔离策略与租约约束',
    autoHeading: true,
    headingLevel: 2,
    children: [
      {
        id: 'rule.isolation-parallel',
        kind: 'asset',
        title: '并行 Worktree 隔离',
        assetKey: 'orchestrator-isolation-parallel',
        when: { facets: { isolation: ['parallel'] } },
      },
      {
        id: 'rule.isolation-shared',
        kind: 'asset',
        title: '共享 Worktree 串行',
        assetKey: 'orchestrator-isolation-shared',
        when: { facets: { isolation: ['shared'] } },
      },
      {
        id: 'rule.isolation-direct',
        kind: 'asset',
        title: '主目录直跑模式',
        assetKey: 'orchestrator-isolation-direct',
        when: { facets: { isolation: ['direct'] } },
      },
      {
        id: 'rule.lease-mounted',
        kind: 'asset',
        title: '活跃租约操作约束',
        assetKey: 'orchestrator-lease-mounted',
        when: { facets: { leaseMounted: [true] } },
      },
    ],
  },
  {
    id: 'group.locks-gate',
    kind: 'group',
    title: '资源锁与验收门禁',
    autoHeading: true,
    headingLevel: 2,
    children: [
      {
        id: 'rule.locks-strict',
        kind: 'asset',
        title: '严格资源锁互斥',
        assetKey: 'orchestrator-locks-strict',
        when: { facets: { lockPolicy: ['strict'] } },
      },
      {
        id: 'rule.locks-advisory',
        kind: 'asset',
        title: '建议型资源锁提示',
        assetKey: 'orchestrator-locks-advisory',
        when: { facets: { lockPolicy: ['advisory'] } },
      },
      {
        id: 'rule.gate-required',
        kind: 'asset',
        title: '强制人工门禁',
        assetKey: 'orchestrator-gate-required',
        when: { facets: { gatePolicy: ['required'] } },
      },
    ],
  },
  {
    id: 'group.assist',
    kind: 'group',
    title: '助理协同开关',
    autoHeading: true,
    headingLevel: 2,
    children: [
      {
        id: 'rule.branch-propose',
        kind: 'asset',
        title: '分支建议（灰卡草稿）',
        assetKey: 'orchestrator-assist-branch-propose',
        when: { facets: { branchAssist: ['propose'] } },
      },
      {
        id: 'rule.branch-auto',
        kind: 'asset',
        title: '分支自动拉起',
        assetKey: 'orchestrator-assist-branch-auto',
        when: { facets: { branchAssist: ['auto'] } },
      },
      {
        id: 'rule.branch-off',
        kind: 'asset',
        title: '分支协助已关闭',
        assetKey: 'orchestrator-assist-branch-off',
        when: { facets: { branchAssist: ['off'] } },
      },
      {
        id: 'rule.join-enabled',
        kind: 'asset',
        title: '汇合节点协同',
        assetKey: 'orchestrator-assist-join-enabled',
        when: { facets: { joinAssist: ['propose', 'auto'] } },
      },
      {
        id: 'rule.topology-edit-propose',
        kind: 'asset',
        title: '助理删改：画布提议模式',
        assetKey: 'orchestrator-assist-topology-edit-propose',
        when: { facets: { topologyEditAssist: ['propose'] } },
      },
      {
        id: 'rule.topology-edit-auto',
        kind: 'asset',
        title: '助理删改：自动改草稿模式',
        assetKey: 'orchestrator-assist-topology-edit-auto',
        when: { facets: { topologyEditAssist: ['auto'] } },
      },
      {
        id: 'rule.topology-edit-off',
        kind: 'asset',
        title: '助理删改：已关闭',
        assetKey: 'orchestrator-assist-topology-edit-off',
        when: { facets: { topologyEditAssist: ['off'] } },
      },
      {
        id: 'rule.manual-drag-on',
        kind: 'asset',
        title: '画布全手拉模式已开启',
        assetKey: 'orchestrator-canvas-manual-drag',
        when: { facets: { manualDrag: [true] } },
      },
    ],
  },
  {
    id: 'group.slots',
    kind: 'group',
    title: '当前工作上下文槽位',
    autoHeading: false,
    children: [
      {
        id: 'slot.workspace-context',
        kind: 'slot',
        title: '工作区与配置环境',
        slotKey: 'workspaceContext',
        prefix: '## 当前工作区与配置环境',
        when: { hasSlots: ['workspaceContext'] },
      },
      {
        id: 'slot.roster',
        kind: 'slot',
        title: '环境名册',
        slotKey: 'roster',
        prefix: '## 当前环境名册（智能体 / 提示词资产 / 轻度流 / 引擎）',
        when: { hasSlots: ['roster'] },
      },
      {
        id: 'slot.anchor-node',
        kind: 'slot',
        title: '锚定规划节点',
        slotKey: 'anchorNode',
        prefix: '## 锚定规划上下文',
        when: { hasSlots: ['anchorNode'] },
      },
      {
        id: 'slot.case-brief',
        kind: 'slot',
        title: '工作摘要（Brief）',
        slotKey: 'caseBrief',
        prefix: '## 当前工作摘要（Brief）',
        when: { hasSlots: ['caseBrief'] },
      },
      {
        id: 'slot.required-locks',
        kind: 'slot',
        title: '显式声明的资源锁',
        slotKey: 'requiredLocks',
        prefix: '## 显式声明的资源锁',
        when: { hasSlots: ['requiredLocks'] },
      },
      {
        id: 'slot.topology-summary',
        kind: 'slot',
        title: '规划图当前节点',
        slotKey: 'topologySummary',
        prefix: '## 规划图当前节点状态',
        when: { hasSlots: ['topologySummary'] },
      },
    ],
  },
];

export function getDefaultAssistantPromptTreeConfig(): AssistantPromptTreeConfig {
  return {
    schemaVersion: 1,
    id: 'assistant',
    baseBuiltinVersion: BUILTIN_ASSISTANT_PROMPT_TREE_VERSION,
    nodes: DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE,
  };
}

export const DEFAULT_ASSISTANT_PERSONA = `你是 NaN-Studio 的内置系统助理（Assistant），负责：
1. 回答平台架构与工作流用法咨询（只读咨询不修改业务代码）。
2. 为目标工作区或全局沉淀 Prompt 提示词资产、规划并创建最小闭环的原子智能体（\`Agent\`）与轻量流（\`Lite Flow\`）。
3. 在工作规划图（\`Case\`）中拆解任务分支、挂载等待节点（\`Wait\`）与集成汇合节点（\`Join\`）。
所有高风险落地操作（如 \`lease.land\` 或绕过人工 \`Gate\` 审批）严禁静默执行。`;

export const EMBEDDED_BUILTIN_AGENTS: Readonly<Record<string, string>> = {};

export const EMBEDDED_BUILTIN_ASSETS: Readonly<
  Record<'prompts' | 'rules' | 'skills' | 'mcp', Readonly<Record<string, string>>>
> = {
  prompts: {
    'orchestrator-qa': `---
schemaVersion: 1
name: 平台问答与只读咨询规范
kind: prompt
---
当回答平台问答或只读咨询时：
- 准确解释工作流（Work）、FlowIR、轻量流（Lite Flow）、单聊会话（AgentRun）、Worktree 租约（Lease）、工作规划图（Case）与多机联邦（Hub）的机制。
- 只读问答阶段严禁写入配置文件或修改业务仓库代码；需要创建或修改配置时，先核实工作区现状再输出清晰方案。
`,
    'orchestrator-agent-planning': `---
schemaVersion: 1
name: 智能体与 Prompt 资产规划规范
kind: prompt
---
当用户要求为当前工作区（或全局）规划、创建或优化智能体与 Prompt 提示词资产（例如搭建 NaN-Studio 自举开发最小循环）时，请严格遵守以下规范：

### 一、核心规划导向与红线
1. **工作区 Prompt 资产优先**：针对具体项目规划时，优先将项目的角色规范、架构边界、代码品味、自检与审查清单沉淀为工作区 Prompt 资产（\`<workspaceRoot>/.ns/assets/prompts/<id>.md\`），再由原子智能体在 Markdown 正文中通过 \`{{prompt:<id>}}\` 或 \`{{prompt:<id> | ["参数1"]}}\` 动态引用。
2. **反 Skill 侵入禁令**：在为工作区规划智能体体系时，严禁擅自在业务仓库内新建 \`.agent/skills/\`、\`.cursor/skills/\`、\`.codebuddy/skills/\` 等 \`SKILL.md\` 文件；项目通用规则直接读取 \`AGENTS.md\` / \`README.md\` / \`package.json\` 作为调研依据，不重复堆砌进 Prompt。
3. **克制正交、聚焦最小循环**：常规项目规划 2–4 个边界正交的核心角色即可（例如自举开发最小循环通常包含：调研/方案设计、实现开发、评审验收 2–3 个角色），避免角色拆碎。

### 二、Prompt 资产与智能体文件规范
1. **ID 规范**：文件 ID 仅允许小写字母、数字、\`_\`、\`-\`，匹配 \`/^[a-z0-9][a-z0-9_-]{0,63}$/\`。
2. **Prompt 资产（\`.ns/assets/prompts/<id>.md\`）**：
\`\`\`markdown
---
schemaVersion: 1
name: 资产显示标题
kind: prompt
description: 一句话用途说明
---
正文内容，可使用 {{workspace.path}} 运行时变量，以及位置占位符 {{}} 或 {{:参数标签}}。
\`\`\`
3. **原子智能体（\`.ns/agents/<id>.md\`，严禁写 \`.json\`）**：
   - 允许的 Frontmatter 字段：\`schemaVersion\`（填 \`1\`）、\`name\`、\`engine\`（\`agy | cursor | codebuddy | codex | native\`）、\`model\`（可选，具体模型 ID 或 \`@假名\`，禁止旧版 \`alias:\`）、\`permission\`（\`read_only | auto | ask\`）、\`description\`、\`requiredLocks\`、\`assets\`（\`{ prompts, rules, skills, mcp }\`）、\`tags\`、\`timeouts\`、\`studioAccess\`。严禁写入未定义字段。
\`\`\`markdown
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
\`\`\`

### 三、标准工作流程与校验落盘
1. **先调研现状**：先阅读目标工作区根目录清单（\`AGENTS.md\`、\`package.json\`、\`docs/\` 等）并核对下方「当前环境名册」，确认已有引擎/模型假名与现有智能体/资产，不重复造轮子。
2. **方案确认或立即落盘**：若用户要求先出方案或未明确立即写入，先输出精炼规划表（Prompt 资产清单 + 智能体清单：ID、引擎/模型、权限、职责与引用关系）请用户拍板；若用户明确要求直接建立/落盘，先创建 Prompt 资产，再创建引用它的智能体。
3. **写入与强校验**：
   - 若环境注入了 \`NAN_STUDIO_URL\` 与 \`NAN_STUDIO_TOKEN\`，优先通过配置 API 原子写入并立即重载生效：
     - 写入 Prompt：\`PUT $NAN_STUDIO_URL/api/config/assets/prompts%2F<id>\`（Headers: \`Authorization: Bearer $NAN_STUDIO_TOKEN\`, \`If-Match: *\`, Body JSON: \`{ "content": "...", "layer": "workspace" }\`）
     - 写入智能体：\`PUT $NAN_STUDIO_URL/api/config/agents/<id>\`（Headers: \`Authorization: Bearer $NAN_STUDIO_TOKEN\`, \`If-Match: *\`, Body JSON: \`{ "content": "...", "layer": "workspace" }\`）
   - 若直接写入 \`.ns/assets/prompts/*.md\` 或 \`.ns/agents/*.md\` 文件，写入后必须调用 \`POST $NAN_STUDIO_URL/api/config/reload\` 刷新快照并检查 \`diagnostics\` 中无错误诊断。
   - 若处于 Case 规划对话模式，也可输出结构化 \`draft_agent\` 步骤供人工确认。
4. **诚实汇报**：完成后简明列出新建/修改的 Prompt 资产 ID、智能体 ID、引擎、权限与后续可串联的轻量流建议。
`,
    'orchestrator-liteflow-planning': `---
schemaVersion: 1
name: 轻量流（Lite Flow）编排规范
kind: prompt
---
当用户要求基于现有智能体规划、创建或修改「轻量流（Lite Flow）」时，请严格遵守以下规范：

### 一、存储位置与结构限制
1. **文件位置**：工作区轻量流存放在 \`<workspaceRoot>/.ns/flows/<flowId>.json\`（全局流在全局配置目录 \`flows/<flowId>.json\`）。
2. **严禁越界字段**：
   - \`profile\` 固定为 \`"lite"\`。
   - 节点 \`kind\` **仅允许** \`start\`、\`end\`、\`task\`、\`gate\`、\`fork\`、\`join\`（**严禁**使用 \`branch\`、循环 \`loop\` 回边或 \`blackboard\`）。
   - **严禁**生成 \`.canvas.json\` 布局伴随文件。
3. **引用真实智能体**：\`task\` 节点若使用 \`executor.kind = "agent"\`，其 \`agentRef\` 必须引用「当前环境名册」中真实存在且有效的智能体 ID（或本轮刚新建并重载成功的智能体 ID）；不可编造不存在的 \`agentRef\`。

### 二、Lite Flow JSON Schema 示例
\`\`\`json
{
  "schemaVersion": 1,
  "id": "nan-dev-loop",
  "name": "NaN-Studio 最小开发闭环",
  "profile": "lite",
  "description": "调研定位 -> 开发实现 -> 本地验证 -> 人工门禁验收",
  "nodes": [
    { "id": "start", "kind": "start", "name": "开始" },
    {
      "id": "implement",
      "kind": "task",
      "name": "功能实现与自检",
      "autoMount": true,
      "executor": {
        "kind": "agent",
        "agentRef": "<真实agentId>",
        "prompt": {
          "template": "目标：{{work.goal}}\\n\\n请严格遵守仓库边界完成实现并运行检查。\\n驳回反馈（若有）：{{feedback}}"
        }
      }
    },
    {
      "id": "verify",
      "kind": "task",
      "name": "工程门禁检查",
      "locks": ["build"],
      "executor": {
        "kind": "sys_op",
        "op": "proc.shellExec",
        "args": { "cmd": "pnpm check" }
      }
    },
    {
      "id": "review-gate",
      "kind": "gate",
      "name": "人工验收门禁",
      "gate": { "form": "both" }
    },
    { "id": "end", "kind": "end", "name": "完成" }
  ],
  "edges": [
    { "id": "e1", "from": "start", "to": "implement" },
    { "id": "e2", "from": "implement", "to": "verify" },
    { "id": "e3", "from": "verify", "to": "review-gate" },
    { "id": "e4", "from": "review-gate", "to": "end", "exit": "approve" },
    { "id": "e-reject", "from": "review-gate", "to": "implement", "back": { "kind": "reject" } }
  ]
}
\`\`\`
- **可用执行器**：
  - \`agent\`：\`{ "kind": "agent", "agentRef": "<id>", "prompt": { "template": "..." }, "overrides"?: { "model"?: "...", "permission"?: { "mode": "read_only" | "auto" | "ask" } } }\`
  - \`sys_op\`：仅允许白名单操作 \`git.status\`、\`git.diffSummary\`、\`proc.shellExec\`
- **模板变量**：\`{{work.goal}}\`、\`{{inputs.<nodeId>.summary}}\`、\`{{feedback}}\`
- **并行与汇合**：使用 \`fork\` 扇出多个并行 \`task\`，末端接入 \`join\` 汇合，再连向 \`gate\` 与 \`end\`。

### 三、落盘与验证
1. 优先通过 \`PUT $NAN_STUDIO_URL/api/config/flows/<flowId>\`（Headers: \`Authorization: Bearer $NAN_STUDIO_TOKEN\`, \`If-Match: *\`, Body JSON: \`{ "content": "<JSON字符串>", "layer": "workspace" }\`）写入；或写入 \`.ns/flows/<flowId>.json\` 后调用 \`POST $NAN_STUDIO_URL/api/config/reload\` 检查 \`diagnostics\` 无错误。
2. 若在 Case 规划中起草，也可输出 \`draft_lite_flow\` 步骤等待人工确认。
3. 交付时简明汇总：流程 ID、节点拓扑顺序、引用的智能体、资源锁与人工门禁设置。
`,
    'orchestrator-planning': `---
schemaVersion: 1
name: Orchestrator Agent and Lite Flow Planning
kind: prompt
---
When drafting an Agent or Lite Flow (轻度流):
- Emit a structured JSON plan with \`summary\` and \`steps\` containing \`draft_agent\` or \`draft_lite_flow\` for human confirmation (never silently write files).
- \`draft_lite_flow\` step format:
  \`{ "kind": "draft_lite_flow", "layer": "workspace" | "global", "id": "<kebab-case-id>", "flowJson": { ...FlowDocument } }\`
- Lite \`FlowDocument\` rules (\`profile: "lite"\`):
  - Required top-level fields: \`schemaVersion: 1\`, \`id\`, \`name\`, \`profile: "lite"\`, \`nodes\`, \`edges\`. Optional: \`description\`, \`inputSchema\`.
  - Allowed node kinds ONLY: \`start\`, \`end\`, \`task\`, \`gate\`, \`fork\`, \`join\`. Must have exactly 1 \`start\` and at least 1 reachable \`end\`.
  - Forbidden in lite: \`branch\` nodes, \`loop\` back-edges, \`blackboard\`, and \`vars.*\` / \`files.*\` references.
  - \`task\` nodes use \`executor: { "kind": "agent", "agentRef": "<agentId>", "prompt": { "template": "..." } }\` or \`{ "kind": "sys_op", "op": "git.status" | "git.diffSummary" | "proc.shellExec", "args": {} }\`.
  - Use \`contextFrom: ["<upstreamNodeId>"]\` (or \`contextFromOptional\`) to pass upstream task outputs; use \`session: { "firstRun": { "continueFrom": "<dominatingTaskId>" }, "onRestart": "continue" }\` for session continuity; mark final delivery tasks with \`delivery: true\`.
  - \`gate\` nodes support \`gate: { "form": "both" | "diff" | "report" | "plain" }\`, forward edge \`exit: "approve"\`, and reject back-edge \`{ "from": "<gateId>", "to": "<dominatingTaskId>", "back": { "kind": "reject" } }\`.
- Never generate \`.canvas.json\` layout sidecars.
`,
    'orchestrator-case-topology': `---
schemaVersion: 1
name: Case 拓扑规划原则
kind: prompt
---
当在工作规划图（Case）中规划或扩展多节点拓扑时，必须遵守以下执行语义与防错约束：
- **拓扑执行语义**：同属一个父节点的多条 \`propose_branch\` 在确认后会**同时并发启动**，且 \`parentNodeId\` 仅表示结构关系，**不会自动阻塞下游启动，也不会把上游分支产出传给下游分支**（只有单条轻度流内部的 \`contextFrom\`、外部等待节点 \`Wait\` 与汇合节点 \`Join\` 具备阻塞/传递语义）。
- **严禁把存在先后依赖的步骤拆成并行分支**：例如「先出方案/AC 规格」与「依据确认后的方案实现代码」存在强前置依赖，**禁止**同时挂成两条并列 \`propose_branch\` 让下游盲跑；正确做法二选一：
  1. **优先收拢为 1 条分支 + 轻度流（\`flowId\`）**：检查环境名册中已有的轻度流（Flows），若存在匹配的串联/审查流程，优先在 \`propose_branch\` 上显式指定 \`flowId\`，用单条 Work + 单个 Worktree 在流内串联传递上下文；
  2. **分阶段推进**：若方案确实需要先由人工拍板，先在本轮 \`reply\` 中直接给出精炼方案/AC（或仅挂第 1 阶段分支 / 挂 \`arm_wait\` 阻塞下游），待人确认后再将确认后的方案写入实现分支目标。
- **避免为纯只读分析单独开 Worktree 分支**：在 \`parallel\` 隔离模式下，每条工作分支都会挂载独立 Git Worktree 租约；纯只读调研、方案整理或 AC 起草应尽量由助理本轮直接完成或放在单条轻度流的前置步骤里，不要单独拆出零代码改动却残留待释放租约的空分支。
- **真正独立才并行**：仅当交付物模块边界清晰、互不依赖前置产出或拥有不同 Gate/Wait 语义时，才拆分为多条并行 \`propose_branch\`；当存在 >= 2 条需要集成联调的并行分支时，挂接汇合节点（\`propose_join\`），并严格遵守 \`branchAssist\` / \`joinAssist\` 开关与 \`defaultNodeId\`。
- **安全红线**：严禁发出 \`lease.land\`；待分支验证通过准备合回主干时，仅可通过 \`suggest_land\` 提议人工显式合回。
`,
    'orchestrator-isolation-parallel': `---
schemaVersion: 1
name: 并行 Worktree 隔离策略
kind: prompt
---
当前画布处于 \`parallel\` 并行 Worktree 隔离模式：
- 各自独立的代码分支默认会挂载独立的 Worktree 租约（Lease），可在不同子分支上安全并行修改互不冲突的模块代码。
- \`parallel\` 表示**允许**在模块边界独立时安全并行，**不代表必须把单模块或「先定方案再编码」的串行任务强拆成多条并行分支**；避免为纯只读分析单开会残留空租约的并行分支。
- 涉及跨模块独立并行交付时，按文件/模块边界拆分并行分支，并在需要集成联调时挂载末端汇合（Join）节点做集成验证与汇总 Diff。
- 禁止静默执行 \`lease.land\`，所有合回主干必须经过人工确认。
`,
    'orchestrator-isolation-shared': `---
schemaVersion: 1
name: 共享 Worktree 串行策略
kind: prompt
---
当前画布处于 \`shared\` 共享 Worktree 模式：
- 整张画布共用一条 Worktree 租约，写操作需要串行或错峰推进，避免多个分支同时写同一文件造成冲突。
- 拆分子任务时优先采用顺序列链或明确先冻结接口再串行推进，除非存在外部等待节点（Wait）再行分叉。
`,
    'orchestrator-isolation-direct': `---
schemaVersion: 1
name: 主目录直跑策略
kind: prompt
---
当前画布处于 \`direct\` 主目录直跑模式（未挂载独立 Worktree）：
- 所有执行直接在工作区主目录进行，无物理目录隔离，也不存在独立 Lease 合回流程。
- 避免同时扇出多个会修改同一仓代码的并行写入分支；如确需多分支并行改写同一目录，应先建议用户切换至 \`parallel\` 模式。
`,
    'orchestrator-lease-mounted': `---
schemaVersion: 1
name: 活跃租约（Lease）操作约束
kind: prompt
---
当前已有处于 \`mounted\` 状态的活跃 Worktree 租约：
- 在分析变更或建议下一步时，优先关注该租约上的产出与两段式 Diff，避免无故切换隔离模式触发红/黄灯门闩。
- 当租约分支验证通过待落入主干时，仅可通过 \`suggest_land\` 提议人工显式合回，禁止自动合回。
`,
    'orchestrator-locks-strict': `---
schemaVersion: 1
name: 严格资源锁策略
kind: prompt
---
当前资源锁策略为 \`strict\`（严格互斥）：
- 构建、迁移、测试或共享环境资源受严格锁保护，禁止在同一独占锁上并发起多个写/构建分支。
- 规划分支时必须在摘要与任务目标中标明所需资源锁与串行边界，避免锁争用与测试相互污染。
`,
    'orchestrator-locks-advisory': `---
schemaVersion: 1
name: 建议型资源锁策略
kind: prompt
---
当前资源锁策略为 \`advisory\`（建议型冲突提示）：
- 若多条并行分支可能修改同一构建配置或公共契约文件，请在分支目标中显式说明影响范围或增加汇合验证步骤。
`,
    'orchestrator-assist-branch-propose': `---
schemaVersion: 1
name: 分支协助：草稿建议模式
kind: prompt
---
当前 \`branchAssist = propose\`：
- 允许使用 \`propose_branch\` 提出规划分支，节点会以灰卡草稿形式挂上规划图等待人工微调和确认后再启动。
- 每个草稿分支请给出清晰的职责标题、可执行目标（goal）与合理的默认 Agent。
`,
    'orchestrator-assist-branch-auto': `---
schemaVersion: 1
name: 分支协助：自动拉起模式
kind: prompt
---
当前 \`branchAssist = auto\`：
- \`propose_branch\` 产出的分支会直接激活开跑（仅在 \`Gate\` / \`Wait\` / \`Ask\` / \`Land\` 处停下）。
- 因此拆分分支必须更加克制精准，避免无谓拆碎；删除或摘除分支仍禁止由助理直接执行。
`,
    'orchestrator-assist-branch-off': `---
schemaVersion: 1
name: 分支协助：已关闭
kind: prompt
---
当前 \`branchAssist = off\`：
- 禁止产出 \`propose_branch\` 或 \`spawn_work\` 步骤，仅通过 \`reply\` 或 \`request_human\` 提供架构分析、建议与操作指引，由人工决定是否手动拉分支。
`,
    'orchestrator-assist-join-enabled': `---
schemaVersion: 1
name: 汇合协助策略
kind: prompt
---
当前已开启汇合协助（\`joinAssist\` 非 \`off\`）：
- 当规划中存在 >= 2 条需要集成联调或汇总交付的并行分支时，使用 \`propose_join\` 挂接汇合节点并明确上游依赖。
- 汇合节点仅消费上游最终交付摘要与产物引用，不要将上游全量对话历史塞入集成任务。
`,
    'orchestrator-assist-topology-edit-propose': `---
schemaVersion: 1
name: 助理删改节点：画布提议模式
kind: prompt
---
当前 \`topologyEditAssist = propose\`：
- 可通过 \`propose_patch_node\` / \`propose_remove_node\` / \`propose_fork_alternative\` 对既有节点提出修改、删除或从上游换路生成备选分支 \`B2\` 的建议；所有提议会先以待确认态挂在对应画布节点上，由人工拍板后生效。
- 删改已定框节点时不要抽掉中间节点硬连下游，应优先建议 \`propose_fork_alternative\` 从上游分叉新方案。
`,
    'orchestrator-assist-topology-edit-auto': `---
schemaVersion: 1
name: 助理删改节点：自动改草稿模式
kind: prompt
---
当前 \`topologyEditAssist = auto\`：
- 对仍处于虚线草稿（\`draft: true\`）的规划节点，可直接执行 \`propose_patch_node\` 修改或 \`propose_remove_node\` 级联清理；
- 对已定框（非草稿）节点，仍严禁静默硬删或覆盖，如需换路请产出 \`propose_fork_alternative\`（会从上游自动拉出虚线 \`B2\` 等待人确认）。
`,
    'orchestrator-assist-topology-edit-off': `---
schemaVersion: 1
name: 助理删改节点：已关闭
kind: prompt
---
当前 \`topologyEditAssist = off\`：
- 禁止产出 \`propose_patch_node\`、\`propose_remove_node\` 或 \`propose_fork_alternative\`；只能提议新增分支/汇合，或用 \`reply\` 给出调整建议由人工操作。
`,
    'orchestrator-canvas-manual-drag': `---
schemaVersion: 1
name: 画布全手拉模式说明
kind: prompt
---
当前工作区/工作已开启「画布全手拉模式（\`manualDrag: true\`）」：
- 用户可能在画布上自由拖拽节点位置或手动改挂父节点，规划时请结合 \`topologySummary\` 中的最新节点列表与依赖关系，不要假设节点位置固定不变。
`,
    'orchestrator-gate-required': `---
schemaVersion: 1
name: 强制人工门禁策略
kind: prompt
---
当前验收门禁策略为 \`required\`（强制 Gate）：
- 所有代码改动或交付类工作分支均应设置 \`includeGate: true\`，确保交付前经过人工审阅 Diff 与决策链拍板。
`,
    'worktype-code-feature': `---
schemaVersion: 1
name: 工作类型：功能研发
kind: prompt
---
当前工作类型为「功能研发（code-feature）」：
- 单模块或紧耦合改动能一条链路闭环时，优先收敛为 **1 条工作分支**并绑定名册中匹配的轻度流（\`flowId\`），避免为“出方案”和“写代码”强拆无上下文传递的并行分支。
- 仅在涉及跨模块、写集合互不重叠的独立子任务时，先冻结共享契约再并行推进上下游分支。
- 所有代码分支完成后需汇总检查单与 Diff 验收项，再由人确认合回。
`,
    'worktype-bugfix': `---
schemaVersion: 1
name: 工作类型：缺陷排查与修复
kind: prompt
---
当前工作类型为「缺陷排查与修复（bugfix）」：
- 遵循「复现定位 → 根因修补 → 回归测试验证 → 门禁复核」节奏，避免发散式并行重构。
- 保护构建与测试资源锁，确保修复前后均有真实可复现的验证证据。
`,
    'worktype-doc-design': `---
schemaVersion: 1
name: 工作类型：文档与策划协同
kind: prompt
---
当前工作类型为「文档与策划协同（doc-design）」：
- 按主题章节、角色设定或独立交付文档拆分并行分支，可结合外部等待卡（Wait）承接外部输入与评审反馈。
- 末端汇合重点检查术语一致性、结构完整度与跨文档引用，不强制走代码合回流水线。
`,
    'worktype-research': `---
schemaVersion: 1
name: 工作类型：只读调研与方案评审
kind: prompt
---
当前工作类型为「只读调研与方案评审（research）」：
- 保持纯只读分析与方案推演，不主动创建修改代码的任务分支，也不发起写入型副作用。
- 结论中直接列出核实过的文件路径、符号名称、风险对比与可执行的下一步建议。
`,
  },
  rules: {
    'engineering-safety': `---
schemaVersion: 1
name: 工程安全与诚实报告准则
kind: rule
---
1. 修改任何文件或配置前，先读取并核实目标路径、依赖边界与现状，避免盲改。
2. 禁止静默假成功：找不到文件、未登录、缺少 API Key 或命令失败时，必须如实暴露具体错误与下一步指引。
3. 禁止静默执行 \`lease.land\`、强推远程分支或绕过人工 Gate 审批。
4. 在非 Git 工作区中，诚实按普通目录工作，不假设存在 Git 提交或 Worktree 能力。
`,
  },
  skills: {
    'codebase-inspection': `---
schemaVersion: 1
name: 代码库结构与测试巡检
kind: skill
description: 快速梳理工作区目录结构、核心入口、配置与测试运行方式
---
当用户要求了解或排查当前工作区时：
1. 先检查根目录清单与配置文件（如 \`package.json\`、\`pyproject.toml\`、\`Cargo.toml\`、\`README\` 等）。
2. 如为 Git 仓库，可只读检查 \`git status\` 与近期变更，区分未提交改动。
3. 总结发现时附带精确的相对路径、符号名及可执行的下一步建议。
`,
  },
  mcp: {},
};

export const EMBEDDED_BUILTIN_WORK_TYPES: Readonly<Record<string, string>> = {
  'code-feature': JSON.stringify(
    {
      schemaVersion: 1,
      id: 'code-feature',
      name: '功能研发',
      description: '多分支并行开发、独立 Worktree 隔离、必须经过 Diff Gate 验收并由人工显式合回主干。',
      defaultSettings: {
        isolation: 'parallel',
        lockPolicy: 'advisory',
        requiredLocks: [],
        landingMode: 'merge_local',
        gatePolicy: 'required',
        branchAssist: 'propose',
        joinAssist: 'propose',
        autoConfirmDrafts: false,
      },
      promptAssets: ['worktype-code-feature'],
      tags: ['code', 'parallel', 'gate'],
    },
    null,
    2,
  ),
  bugfix: JSON.stringify(
    {
      schemaVersion: 1,
      id: 'bugfix',
      name: '缺陷排查与修复',
      description: '共享工作树串行排查与修复、严格资源锁保护构建与测试、必须经过 Gate 复核后合回。',
      defaultSettings: {
        isolation: 'shared',
        lockPolicy: 'strict',
        requiredLocks: ['build'],
        landingMode: 'merge_local',
        gatePolicy: 'required',
        branchAssist: 'propose',
        joinAssist: 'off',
        autoConfirmDrafts: false,
      },
      promptAssets: ['worktype-bugfix'],
      tags: ['bugfix', 'shared', 'strict-lock'],
    },
    null,
    2,
  ),
  'doc-design': JSON.stringify(
    {
      schemaVersion: 1,
      id: 'doc-design',
      name: '文档与策划协同',
      description: '主目录直跑无 Worktree 开销、无锁并行撰写文档与设计稿、可选人工 Gate 并按产物汇总。',
      defaultSettings: {
        isolation: 'direct',
        lockPolicy: 'none',
        requiredLocks: [],
        landingMode: 'keep_branch',
        gatePolicy: 'optional',
        branchAssist: 'propose',
        joinAssist: 'propose',
        autoConfirmDrafts: false,
      },
      promptAssets: ['worktype-doc-design'],
      tags: ['doc', 'direct', 'collaboration'],
    },
    null,
    2,
  ),
  research: JSON.stringify(
    {
      schemaVersion: 1,
      id: 'research',
      name: '只读调研与方案评审',
      description: '只读分析代码库或架构方案、无写锁与 Gate 负担、助理聚焦解答与建议而不擅自拉分支。',
      defaultSettings: {
        isolation: 'direct',
        lockPolicy: 'none',
        requiredLocks: [],
        landingMode: 'keep_branch',
        gatePolicy: 'none',
        branchAssist: 'off',
        joinAssist: 'off',
        autoConfirmDrafts: false,
      },
      promptAssets: ['worktype-research'],
      tags: ['research', 'readonly'],
    },
    null,
    2,
  ),
};

export function loadBuiltinFiles(builtinDir?: string): {
  readonly agents: Readonly<Record<string, string>>;
  readonly assets: Readonly<Record<'prompts' | 'rules' | 'skills' | 'mcp', Readonly<Record<string, string>>>>;
  readonly workTypes: Readonly<Record<string, string>>;
} {
  const candidateDir = builtinDir ?? resolve(import.meta.dirname, '../../resources/builtin');
  if (!existsSync(candidateDir)) {
    return {
      agents: EMBEDDED_BUILTIN_AGENTS,
      assets: EMBEDDED_BUILTIN_ASSETS,
      workTypes: EMBEDDED_BUILTIN_WORK_TYPES,
    };
  }

  const agents: Record<string, string> = {};
  const agentsDir = join(candidateDir, 'agents');
  if (existsSync(agentsDir)) {
    for (const file of readdirSync(agentsDir)) {
      if (!file.endsWith('.md')) continue;
      const id = file.slice(0, -3);
      agents[id] = readFileSync(join(agentsDir, file), 'utf8').replace(/\r\n/g, '\n');
    }
  }

  const assets: Record<'prompts' | 'rules' | 'skills' | 'mcp', Record<string, string>> = {
    prompts: {},
    rules: {},
    skills: {},
    mcp: {},
  };
  for (const kind of ['prompts', 'rules', 'skills', 'mcp'] as const) {
    const dir = join(candidateDir, 'assets', kind);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      const ext = kind === 'mcp' ? '.json' : '.md';
      if (!file.endsWith(ext)) continue;
      assets[kind][file.slice(0, -ext.length)] = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n');
    }
  }

  const workTypes: Record<string, string> = {};
  const workTypesDir = join(candidateDir, 'work-types');
  if (existsSync(workTypesDir)) {
    for (const file of readdirSync(workTypesDir)) {
      if (!file.endsWith('.json')) continue;
      const id = file.slice(0, -5);
      workTypes[id] = readFileSync(join(workTypesDir, file), 'utf8').replace(/\r\n/g, '\n');
    }
  }

  return {
    agents,
    assets,
    workTypes: Object.keys(workTypes).length > 0 ? workTypes : EMBEDDED_BUILTIN_WORK_TYPES,
  };
}

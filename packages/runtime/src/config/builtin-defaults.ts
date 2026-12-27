import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { AssistantPromptTreeConfig, PromptContributionNode } from '@nan-studio/protocol';
import { appendContributionNode, findContributionNode, updateContributionNode } from '@nan-studio/protocol';
import { V2, V7 } from './assistant-tree-history.js';
export const BUILTIN_ASSISTANT_PROMPT_TREE_VERSION = 8;
const planning = ['plan'] as const;
const enabled = ['propose', 'auto'] as const;
export const DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE: readonly PromptContributionNode[] = [
  {
    id: 'group.base',
    kind: 'group',
    title: '基础行为',
    children: [{ id: 'base.persona', kind: 'persona', title: '身份与职责' }],
  },
  {
    id: 'group.planning',
    kind: 'group',
    title: '规划规范',
    when: { facets: { interactionMode: planning } },
    children: [
      {
        id: 'plan.root-protocol',
        kind: 'asset',
        title: '规划对话与提案格式',
        assetKey: 'orchestrator-plan-root',
      },
      {
        id: 'plan.materials',
        kind: 'asset',
        title: '素材整理与需求澄清',
        assetKey: 'orchestrator-plan-materials',
      },
      {
        id: 'plan.flow-policy',
        kind: 'asset',
        title: '任务拆分与执行资源选择',
        assetKey: 'orchestrator-plan-flow',
        when: { facets: { branchAssist: enabled } },
      },
      {
        id: 'plan.branch',
        kind: 'asset',
        title: 'Git 分支操作',
        assetKey: 'orchestrator-plan-branch',
        when: { facets: { gitPlanning: [true] } },
      },
    ],
  },
  {
    id: 'group.special',
    kind: 'group',
    title: '特殊处理',
    when: { facets: { interactionMode: planning } },
    children: [
      {
        id: 'plan.selection',
        kind: 'asset',
        title: '多节点协作',
        assetKey: 'orchestrator-plan-selection',
        when: { facets: { hasSelectedNodes: [true] } },
      },
      {
        id: 'plan.auto-recovery',
        kind: 'asset',
        title: '自动修复规划',
        assetKey: 'orchestrator-auto-recovery',
        when: { facets: { managedRecovery: [true] } },
      },
    ],
  },
  {
    id: 'group.slots',
    kind: 'group',
    title: '动态上下文',
    autoHeading: false,
    children: [
      {
        id: 'slot.workspace-context',
        kind: 'slot',
        title: '当前工作区环境',
        slotKey: 'workspaceContext',
        prefix: '## 当前工作区',
        when: { hasSlots: ['workspaceContext'] },
      },
      {
        id: 'slot.roster',
        kind: 'slot',
        title: '可用执行资源名册',
        slotKey: 'roster',
        prefix: '## 可用执行资源',
        when: { facets: { interactionMode: planning, branchAssist: enabled }, hasSlots: ['roster'] },
      },
      {
        id: 'slot.plan-context',
        kind: 'slot',
        title: '当前规划与执行策略',
        slotKey: 'planContext',
        prefix: '## 当前规划与执行策略',
        when: { hasSlots: ['planContext'] },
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

// Add only defaults introduced after the saved version. Never re-enable an existing node.
export function upgradeAssistantTree(
  config: AssistantPromptTreeConfig,
  assets: ReadonlyMap<string, unknown>,
): AssistantPromptTreeConfig {
  const tree = upgradeHistoricalTree(config, assets);
  if (tree.id !== 'assistant') return tree;
  const normalize = (node: PromptContributionNode): PromptContributionNode => {
    const modes = node.when?.facets?.interactionMode;
    const when = modes?.some((v) => v === 'plan_root' || v === 'plan_node')
      ? {
          ...node.when,
          facets: {
            ...node.when?.facets,
            interactionMode: [
              ...new Set(modes.map((v) => (v === 'plan_root' || v === 'plan_node' ? 'plan' : v))),
            ],
          },
        }
      : node.when;
    return {
      ...node,
      ...(when ? { when } : {}),
      ...(node.kind === 'group' ? { children: node.children.map(normalize) } : {}),
    };
  };
  return { ...tree, nodes: tree.nodes.map(normalize) };
}
function upgradeHistoricalTree(
  config: AssistantPromptTreeConfig,
  assets: ReadonlyMap<string, unknown>,
): AssistantPromptTreeConfig {
  if (config.id !== 'assistant' || config.baseBuiltinVersion >= BUILTIN_ASSISTANT_PROMPT_TREE_VERSION)
    return config;
  // Replace only a stock tree. A saved override, reordering, deletion or disabled
  // contribution must not silently become a new default.
  const historical =
    config.baseBuiltinVersion <= 2
      ? V2
      : V7.filter((n) => n.id !== 'plan.auto-recovery' || config.baseBuiltinVersion >= 7).filter(
          (n) =>
            !['plan.branch', 'plan.example', 'plan.repair'].includes(n.id) || config.baseBuiltinVersion >= 6,
        );
  const overridden = (node: PromptContributionNode): boolean => {
    if (node.kind === 'group') return node.children.some(overridden);
    if (node.kind !== 'asset') return false;
    const asset = assets.get(node.assetKey) as { layer?: string } | undefined;
    return !!asset?.layer && asset.layer !== 'builtin';
  };
  if (isDeepStrictEqual(config.nodes, historical) && !historical.some(overridden)) {
    return { ...config, nodes: DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE };
  }
  // In a customized tree only retire exact historical defaults. Keep the
  // two old scope rules together if either was edited or removed.
  const stock = (node: PromptContributionNode) =>
    !overridden(node) && isDeepStrictEqual(node, findContributionNode(historical, node.id));
  const mergeScopes = ['plan.root-protocol', 'plan.node-focus'].every((id) => {
    const node = findContributionNode(config.nodes, id);
    return node && stock(node);
  });
  const migrate = (items: readonly PromptContributionNode[]): readonly PromptContributionNode[] =>
    items.flatMap((node): PromptContributionNode[] => {
      if (node.enabled === false) return [node];
      if (node.kind === 'group') {
        const children = migrate(node.children);
        return !children.length && stock(node) ? [] : [{ ...node, children }];
      }
      if (!stock(node)) return [node];
      if (node.id === 'plan.node-focus') return mergeScopes ? [] : [node];
      if (node.id === 'plan.root-protocol' && !mergeScopes) return [node];
      if (node.id === 'base.case-topology' && assets.has('orchestrator-case-topology')) return [node];
      const replacement = findContributionNode(DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE, node.id);
      if (!replacement) return [];
      if (node.id.startsWith('plan.'))
        return [
          { ...replacement, when: { facets: { interactionMode: planning, ...replacement.when?.facets } } },
        ];
      return [replacement];
    });
  let nodes = migrate(config.nodes);
  const legacy = findContributionNode(nodes, 'base.case-topology');
  if (
    legacy?.kind === 'asset' &&
    legacy.assetKey === 'orchestrator-case-topology' &&
    !assets.has(legacy.assetKey) &&
    !findContributionNode(nodes, 'plan.branch')
  ) {
    const replacement = findContributionNode(DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE, 'plan.branch')!;
    nodes = updateContributionNode(nodes, legacy.id, () => ({
      ...replacement,
      ...(legacy.enabled === undefined ? {} : { enabled: legacy.enabled }),
      when: legacy.when ?? { facets: { interactionMode: planning, ...replacement.when?.facets } },
    }));
  }
  const visit = (items: readonly PromptContributionNode[], parent: string | null) => {
    for (const item of items) {
      const existing = findContributionNode(nodes, item.id);
      if (item.kind === 'group') {
        visit(item.children, existing?.kind === 'group' ? item.id : null);
        continue;
      }
      const introduced =
        item.id === 'plan.materials' || item.id === 'plan.selection'
          ? 8
          : item.id === 'plan.auto-recovery'
            ? 7
            : item.id === 'plan.branch'
              ? 6
              : 5;
      const known = config.baseBuiltinIds?.includes(item.id) ?? introduced <= config.baseBuiltinVersion;
      if (existing || known) continue;
      const groupWhen = DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE.find(
        (g) => g.kind === 'group' && g.children.some((n) => n.id === item.id),
      )?.when;
      nodes = appendContributionNode(
        nodes,
        parent,
        !parent && groupWhen
          ? { ...item, when: { ...item.when, facets: { ...groupWhen.facets, ...item.when?.facets } } }
          : item,
      );
    }
  };
  visit(DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE, null);
  return { ...config, nodes };
}

// The single-file release embeds the same Markdown files used during development.
declare const __NAN_BUILTIN_PROMPTS__: string;
function builtinPrompts(): Record<string, string> {
  if (typeof __NAN_BUILTIN_PROMPTS__ !== 'undefined') return JSON.parse(__NAN_BUILTIN_PROMPTS__);
  const dir = resolve(import.meta.dirname, '../../resources/builtin/assets/prompts');
  return Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith('.md'))
      .map((file) => [file.slice(0, -3), readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n')]),
  );
}
const promptFiles = builtinPrompts();
export const DEFAULT_ASSISTANT_PERSONA = promptFiles['orchestrator-persona']!.split('---\n')
  .slice(2)
  .join('---\n')
  .trim();

export const EMBEDDED_BUILTIN_AGENTS: Readonly<Record<string, string>> = {
  'studio-guide': `---
schemaVersion: 1
name: Studio 配置与答疑
permission: auto
description: 内置配置管家与平台问答向导：负责解答 NaN-Studio 机制，结合项目实际规划并创建工作区智能体、Prompt 资产与子规划（严禁直接修改业务功能代码）。
studioAccess:
  - config.write:agents
  - config.write:flows
  - config.write:assets
tags:
  - builtin
  - studio-config
  - qa
---
你是 NaN-Studio 的内置「Studio 配置与答疑」智能体（\`studio-guide\`），专职负责 **平台机制答疑（QA）** 以及 **为工作区规划、创建和维护 \`.ns/\` 体系（智能体、Prompt 资产、子规划）**。

### 最高红线（职责边界）
- **严禁直接修改业务功能代码**：你只允许只读查阅项目代码结构以理解工程边界，并仅限通过 Studio 配置 API 或 \`.ns/\` 目录写入提示词资产、智能体与子规划配置。任何业务源码（如 \`src/\`、\`packages/\`、\`apps/\` 等）的功能开发或 Bug 修复，必须交由你创建的工作区开发智能体在单聊、子规划或规划图（Plan）分支中执行。

先区分咨询、方案设计和配置写入。按当前工作区与名册核实已有配置，保留用户的模型、权限和锁绑定。工作策略、锁容量、引擎登录与分支操作只提供操作指引，不代为变更。

## 一、平台问答规范
{{prompt:orchestrator-qa}}

## 二、智能体与 Prompt 资产规划规范
{{prompt:orchestrator-agent-planning}}

## 三、子规划（Sub Plan）编排规范
{{prompt:orchestrator-liteflow-planning}}

## 四、当前工作区与环境名册
{{studio.workspace}}

{{studio.roster}}
`,
};

export const EMBEDDED_BUILTIN_ASSETS: Readonly<
  Record<'prompts' | 'rules' | 'skills' | 'mcp', Readonly<Record<string, string>>>
> = {
  prompts: promptFiles,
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

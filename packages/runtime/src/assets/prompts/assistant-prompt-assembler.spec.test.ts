import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asWorkspaceId, STUDIO_GUIDE_AGENT_ID } from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { correctionFlowContext } from '../../assistant/planner.js';
import { V2, V7 } from '../../config/assistant-tree-history.js';
import { getDefaultAssistantPromptTreeConfig, upgradeAssistantTree } from '../../config/builtin-defaults.js';
import { loadConfigSnapshot } from '../../config/loader.js';
import {
  assembleAssistantPrompt,
  buildAssistantFacetSnapshot,
  buildAssistantRuntimeSlots,
  readWorkspaceGitSummary,
} from './assistant-prompt-assembler.js';

const temps: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nan-prompt-assembler-'));
  temps.push(dir);
  mkdirSync(join(dir, 'config'), { recursive: true });
  return dir;
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('Assistant Prompt Assembler v3 (Mode Isolation + Lean Slots + Code-Safe Expansion)', () => {
  it('[WS-A01] supplies only the selected template during derivation correction', () => {
    const templates = {
      one: { nodes: [{ id: 'a', name: '开发' }], edges: [{ from: 'a', to: 'b' }] },
      two: { nodes: [{ id: 'other', name: '秘密' }], edges: [] },
    } as unknown as Parameters<typeof correctionFlowContext>[1];
    const step = { kind: 'propose_branch', deriveFlow: { base: 'one' } };
    const detail = correctionFlowContext(JSON.stringify({ steps: [step, step] }), templates);
    expect(detail).toContain('a→b');
    expect(detail.match(/开发/g)).toHaveLength(1);
    expect(detail).not.toContain('秘密');
    expect(correctionFlowContext('普通讨论', templates)).toBe('');
  });
  it('[WS-R06] supplies a default global recovery lock and honors override, disable and explicit deletion', () => {
    const homeDir = makeTempHome();
    const read = () =>
      loadConfigSnapshot({ homeDir, channel: 'dev', generation: 1, nowMs: 1000 }).settings
        .globalResourceLocks;
    expect(read()).toMatchObject([{ id: 'auto-recovery', capacity: 1, enabled: true }]);
    writeFileSync(
      join(homeDir, 'config', 'settings.json'),
      JSON.stringify({ schemaVersion: 1, globalResourceLocks: [{ id: 'existing', capacity: 2 }] }),
    );
    expect(read()?.map((r) => r.id)).toEqual(['existing', 'auto-recovery']);
    for (const rules of [[{ id: 'auto-recovery', capacity: 2, enabled: false }], []]) {
      writeFileSync(
        join(homeDir, 'config', 'settings.json'),
        JSON.stringify({ schemaVersion: 1, recoveryLockInitialized: true, globalResourceLocks: rules }),
      );
      expect(read()).toMatchObject(rules);
    }
  });
  it('[WS-A01] respects the planning policy asset, workspace overrides and disabled blocks', () => {
    const homeDir = makeTempHome();
    const ws = mkdtempSync(join(tmpdir(), 'nan-policy-'));
    temps.push(ws);
    writeFileSync(
      join(homeDir, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'w',
        workspaces: [{ id: 'w', title: 'test', rootPath: ws, configMode: 'repo', isolation: 'worktree' }],
      }),
    );
    const dir = join(ws, '.ns', 'assets', 'prompts');
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(ws, '.ns', 'agents'), { recursive: true });
    writeFileSync(
      join(ws, '.ns', 'agents', 'dev.md'),
      '---\nschemaVersion: 1\nname: 开发\nengine: native\nmodel: fake\npermission: ask\n---\n开发',
    );
    const snapshot = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'w' },
      interactionMode: 'plan',
      workTypeId: 'code-feature',
      settings: { branchAssist: 'propose' },
    });
    const load = () => loadConfigSnapshot({ homeDir, channel: 'dev', generation: 1, nowMs: 1000 });
    const opts = { workTypeId: 'code-feature', snapshot, configSnapshot: load() };
    const ordinary = assembleAssistantPrompt(opts);
    expect(ordinary.systemPrompt).not.toContain('自动修复规划');
    expect(ordinary.trace.find((t) => t.id === 'plan.branch')?.status).toBe('skip');
    const git = assembleAssistantPrompt({
      ...opts,
      snapshot: buildAssistantFacetSnapshot({
        scope: { kind: 'workspace', workspaceId: 'w' },
        interactionMode: 'plan',
        worktree: true,
      }),
    });
    expect(git.trace.find((t) => t.id === 'plan.branch')?.status).toBe('hit');
    const recovery = {
      ...opts,
      snapshot: buildAssistantFacetSnapshot({
        scope: { kind: 'workspace', workspaceId: 'w' },
        interactionMode: 'plan',
        managedRecovery: true,
        worktree: true,
      }),
    };
    const initial = assembleAssistantPrompt(recovery);
    expect(initial.systemPrompt).not.toContain('四引擎与界面联调');
    expect(initial.systemPrompt).toContain('自动修复规划');
    const global = join(homeDir, 'config', 'assets', 'prompts');
    mkdirSync(global, { recursive: true });
    const filename = 'orchestrator-auto-recovery.md';
    const header = '---\nschemaVersion: 1\nname: 自动修复规划\nkind: prompt\n---\n';
    writeFileSync(join(global, filename), `${header}全局修复正文`);
    const assembled = () => assembleAssistantPrompt({ ...recovery, configSnapshot: load() });
    expect(assembled().systemPrompt).toContain('全局修复正文');
    writeFileSync(join(dir, filename), `${header}项目修复正文`);
    expect(assembled().systemPrompt).toContain('项目修复正文');
    expect(assembled().systemPrompt).not.toContain('全局修复正文');
    const tree = getDefaultAssistantPromptTreeConfig();
    for (const modes of [['plan_root'], ['plan_node'], ['plan_root', 'plan_node']]) {
      const oldRule = { ...tree.nodes[0]!, when: { facets: { interactionMode: modes } }, enabled: false };
      const updated = upgradeAssistantTree({ ...tree, nodes: [oldRule] }, new Map());
      expect(updated.nodes[0]).toEqual({ ...oldRule, when: { facets: { interactionMode: ['plan'] } } });
      expect(oldRule.when.facets.interactionMode).toEqual(modes);
    }
    for (const [version, nodes] of [
      [2, V2],
      [7, V7],
    ] as const) {
      const old = { ...tree, baseBuiltinVersion: version, nodes };
      expect(upgradeAssistantTree(old, new Map()).nodes).toEqual(tree.nodes);
      const changed = {
        ...old,
        nodes: nodes.map((n) => (n.id === 'group.base' ? { ...n, enabled: false } : n)),
      };
      expect(upgradeAssistantTree(changed, new Map()).nodes[0]?.enabled).toBe(false);
      const custom = { kind: 'inline' as const, id: 'extra', title: '自定义', text: '保留' };
      const migrated = upgradeAssistantTree({ ...old, nodes: [...nodes, custom] }, new Map());
      expect(migrated.nodes).toContainEqual(custom);
      expect(JSON.stringify(migrated.nodes)).not.toContain('orchestrator-qa');
      expect(JSON.stringify(migrated.nodes)).not.toContain('plan.node-focus');
      expect(upgradeAssistantTree(migrated, new Map())).toEqual(migrated);
    }
    const disabledRepair = assembleAssistantPrompt({
      ...recovery,
      configSnapshot: load(),
      treeOverride: tree.nodes.map((n) => (n.id === 'group.special' ? { ...n, enabled: false } : n)),
    });
    expect(disabledRepair.systemPrompt).not.toContain('项目修复正文');
    rmSync(join(dir, filename));
    rmSync(join(global, filename));
    expect(assembled().systemPrompt).toContain('自动修复规划');
    expect(initial.trace.find((t) => t.id === 'plan.flow-policy')?.status).toBe('hit');
    writeFileSync(
      join(dir, 'orchestrator-plan-flow.md'),
      '---\nschemaVersion: 1\nname: 规划粒度\nkind: prompt\n---\n自定义交付规则',
    );
    const updated = { ...opts, configSnapshot: load() };
    const applied = assembleAssistantPrompt(updated);
    expect(applied.systemPrompt).toContain('自定义交付规则');
    expect(applied.systemPrompt).not.toContain('四引擎与界面联调');
    const disabled = assembleAssistantPrompt({
      ...updated,
      treeOverride: [
        {
          id: 'plan.flow-policy',
          kind: 'asset',
          assetKey: 'orchestrator-plan-flow',
          title: '规划',
          enabled: false,
        },
      ],
    });
    expect(disabled.systemPrompt).not.toContain('自定义交付规则');
    expect(disabled.systemPrompt).not.toContain('deriveFlow');
  });
  it('unifies planning with and without an anchor and isolates chat with lean budgets and branchAssist=off pruning', () => {
    const home = makeTempHome();
    const wsRoot = mkdtempSync(join(tmpdir(), 'nan-prompt-v3-ws-'));
    temps.push(wsRoot);
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws-1',
        workspaces: [
          { id: 'ws-1', title: 'Main WS', rootPath: wsRoot, configMode: 'repo', isolation: 'worktree' },
          {
            id: 'ws-other',
            title: 'Unrelated WS',
            rootPath: '/other',
            configMode: 'repo',
            isolation: 'direct',
          },
        ],
      }),
    );

    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    expect(snap.agents.map((a) => a.id)).toEqual([STUDIO_GUIDE_AGENT_ID]);

    // 1. plan_root mode (N0)
    const rootSlots = buildAssistantRuntimeSlots(
      snap,
      { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      undefined,
      { interactionMode: 'plan', branchAssist: 'propose' },
    );
    const rootFacet = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
      interactionMode: 'plan',
      workTypeId: 'code-feature',
      settings: {
        isolation: 'parallel',
        lockPolicy: 'advisory',
        requiredLocks: [],
        landingMode: 'merge_local',
        gatePolicy: 'required',
        branchAssist: 'propose',
        joinAssist: 'propose',
        autoConfirmDrafts: false,
        autoMergeToParentBranch: true,
      },
      brief: { title: 'Feature X', goal: 'Polish 10 UI areas', revision: 1 },
      extraSlots: {
        workspaceContext: rootSlots.workspaceContext,
        roster: rootSlots.roster,
      },
    });
    const parallelWt = snap.workTypesById.get('code-feature')?.config;
    const rootRes = assembleAssistantPrompt({
      planId: 'c1',
      workTypeId: 'code-feature',
      ...(parallelWt ? { workType: parallelWt } : {}),
      snapshot: rootFacet,
      configSnapshot: snap,
    });

    const rootHits = new Set(rootRes.trace.filter((t) => t.status === 'hit').map((t) => t.id));
    expect(rootHits.has('base.persona')).toBe(true);
    expect(rootHits.has('plan.root-protocol')).toBe(true);
    expect(rootHits.has('worktype.worktype-code-feature')).toBe(true);
    expect(rootHits.has('slot.plan-context')).toBe(true);
    expect(rootHits.has('chat.qa-and-ns-spec')).toBe(false);
    expect(rootHits.has('plan.node-focus')).toBe(false);
    expect(rootRes.systemPrompt).toContain('propose_branch');
    expect(rootRes.systemPrompt).toContain('tempId');
    expect(rootRes.systemPrompt).toContain('当前配置的工具权限');
    expect(rootRes.systemPrompt).toContain('define_subagent');
    expect(rootRes.systemPrompt).toContain('invoke_subagent');
    expect(rootRes.systemPrompt).toContain('尚未配置业务执行智能体');
    expect(rootRes.systemPrompt).toContain('Feature X');
    expect(rootRes.systemPrompt).not.toContain('Unrelated WS');
    expect(rootRes.systemPrompt).toContain('执行策略');
    expect(rootRes.systemPrompt).toContain('引用线不决定继承');
    expect(rootRes.systemPrompt).toContain('合回主干须人工明确确认');
    expect(rootRes.systemPrompt).not.toContain('前往「对话」');
    expect(rootRes.totalChars).toBeLessThan(2800);

    // 2. plan_root with branchAssist=off (research) drops JSON split protocol & roster
    const researchSlots = buildAssistantRuntimeSlots(
      snap,
      { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      undefined,
      { interactionMode: 'plan', branchAssist: 'off' },
    );
    const researchFacet = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
      interactionMode: 'plan',
      workTypeId: 'research',
      settings: {
        isolation: 'direct',
        lockPolicy: 'none',
        requiredLocks: ['build'],
        landingMode: 'keep_branch',
        gatePolicy: 'none',
        branchAssist: 'off',
        joinAssist: 'off',
        autoConfirmDrafts: false,
      },
      extraSlots: {
        workspaceContext: researchSlots.workspaceContext,
        roster: researchSlots.roster,
      },
    });
    const researchWt = snap.workTypesById.get('research')?.config;
    const researchRes = assembleAssistantPrompt({
      planId: 'c1',
      workTypeId: 'research',
      ...(researchWt ? { workType: researchWt } : {}),
      snapshot: researchFacet,
      configSnapshot: snap,
    });
    const researchHits = new Set(researchRes.trace.filter((t) => t.status === 'hit').map((t) => t.id));
    expect(researchHits.has('plan.root-protocol')).toBe(true);
    expect(researchHits.has('slot.roster')).toBe(false);
    expect(researchHits.has('worktype.worktype-research')).toBe(true);
    expect(researchRes.systemPrompt).toContain('build');
    expect(researchRes.systemPrompt).not.toContain('propose_branch');

    // 3. plan_node mode (scoped child work node session with merge conflict + roster + anchor constraint)
    const nodeSlots = buildAssistantRuntimeSlots(
      snap,
      { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      undefined,
      { interactionMode: 'plan', branchAssist: 'propose', cwd: `${wsRoot}/.worktrees/node_4` },
    );
    const nodeFacet = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
      workTypeId: 'code-feature',
      settings: {
        isolation: 'parallel',
        lockPolicy: 'advisory',
        requiredLocks: [],
        landingMode: 'merge_local',
        gatePolicy: 'required',
        branchAssist: 'propose',
        joinAssist: 'propose',
        topologyEditAssist: 'auto',
        autoConfirmDrafts: false,
      },
      brief: { title: 'Feature X', goal: 'Polish 10 UI areas', revision: 1 },
      anchorNode: {
        id: 'plan_node_4',
        kind: 'work',
        title: '卡片密度收敛',
        status: 'completed',
        draft: false,
        goal: '仅修改 PlanTopologyCanvas.tsx 卡片内边距',
        stepProgress: '2/2',
        mergeStatus: 'conflict',
        mergeConflictFiles: ['apps/web/src/styles.css'],
      },
      extraSlots: {
        workspaceContext: nodeSlots.workspaceContext,
        roster: nodeSlots.roster,
      },
    });
    expect(nodeFacet.facets['interactionMode']).toBe('plan');
    expect(nodeFacet.facets['topologyEditAssist']).toBe('auto');
    const nodeRes = assembleAssistantPrompt({
      planId: 'c1',
      workTypeId: 'code-feature',
      ...(parallelWt ? { workType: parallelWt } : {}),
      snapshot: nodeFacet,
      configSnapshot: snap,
    });
    const nodeHits = new Set(nodeRes.trace.filter((t) => t.status === 'hit').map((t) => t.id));
    expect(nodeHits.has('plan.node-focus')).toBe(false);
    expect(nodeHits.has('slot.plan-context')).toBe(true);
    expect(nodeHits.has('slot.roster')).toBe(true);
    expect(nodeHits.has('plan.root-protocol')).toBe(true);
    expect(nodeHits.has('chat.qa-and-ns-spec')).toBe(false);
    expect(nodeHits.has('worktype.worktype-code-feature')).toBe(true);
    expect(nodeRes.systemPrompt).toContain('卡片密度收敛');
    expect(nodeRes.systemPrompt).toContain('当前配置的工具权限');
    expect(nodeRes.systemPrompt).toContain('define_subagent');
    expect(nodeRes.systemPrompt).toContain('invoke_subagent');
    expect(nodeRes.systemPrompt).toContain('branchAssist=propose');
    expect(nodeRes.systemPrompt).toContain('锚点向下追加约束');
    expect(nodeRes.systemPrompt).toContain('plan_node_4');
    expect(nodeRes.systemPrompt).toContain('apps/web/src/styles.css');
    expect(nodeRes.totalChars).toBeLessThan(2300);

    // 3b. plan_node with branchAssist=off prunes roster and blocks proposing branches
    const nodeOffSlots = buildAssistantRuntimeSlots(
      snap,
      { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      undefined,
      { interactionMode: 'plan', branchAssist: 'off', cwd: `${wsRoot}/.worktrees/node_4` },
    );
    const nodeOffFacet = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
      workTypeId: 'code-feature',
      settings: {
        isolation: 'parallel',
        lockPolicy: 'advisory',
        requiredLocks: [],
        landingMode: 'merge_local',
        gatePolicy: 'required',
        branchAssist: 'off',
        joinAssist: 'off',
        autoConfirmDrafts: false,
      },
      anchorNode: {
        id: 'plan_node_4',
        kind: 'work',
        title: '卡片密度收敛',
        status: 'completed',
        draft: false,
      },
      extraSlots: {
        workspaceContext: nodeOffSlots.workspaceContext,
        roster: nodeOffSlots.roster,
      },
    });
    const nodeOffRes = assembleAssistantPrompt({
      planId: 'c1',
      workTypeId: 'code-feature',
      snapshot: nodeOffFacet,
      configSnapshot: snap,
    });
    const nodeOffHits = new Set(nodeOffRes.trace.filter((t) => t.status === 'hit').map((t) => t.id));
    expect(nodeOffHits.has('slot.roster')).toBe(false);
    expect(nodeOffRes.systemPrompt).toContain('branchAssist=off');

    // 4. chat mode (workbench single-chat: zero canvas pollution + real engine status)
    const chatSlots = buildAssistantRuntimeSlots(
      snap,
      { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      [
        {
          id: 'codex',
          available: true,
          models: ['gpt-5-codex'],
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        },
      ],
      { interactionMode: 'chat' },
    );
    const chatFacet = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
      interactionMode: 'chat',
      extraSlots: {
        workspaceContext: chatSlots.workspaceContext,
        roster: chatSlots.roster,
      },
    });
    const chatRes = assembleAssistantPrompt({
      workTypeId: 'code-feature',
      ...(parallelWt ? { workType: parallelWt } : {}),
      snapshot: chatFacet,
      configSnapshot: snap,
      ...(chatSlots.workspacePath ? { workspacePath: chatSlots.workspacePath } : {}),
    });
    const chatHits = new Set(chatRes.trace.filter((t) => t.status === 'hit').map((t) => t.id));
    expect(chatHits.has('chat.qa-and-ns-spec')).toBe(false);
    expect(chatHits.has('slot.roster')).toBe(false);
    expect(chatHits.has('plan.root-protocol')).toBe(false);
    expect(chatHits.has('slot.plan-context')).toBe(false);
    expect(chatHits.has('worktype.worktype-code-feature')).toBe(false);
    expect(chatRes.systemPrompt).toContain('studio-guide');
    expect(chatRes.systemPrompt).not.toContain('`codex`：可用');
    expect(chatSlots.roster).toContain('`codex`：可用');
    expect(chatRes.systemPrompt).not.toContain('propose_branch');
  });

  it('supports workspace asset override, custom frontmatter `when`, and skips Markdown code spans during expansion', () => {
    const home = makeTempHome();
    const wsRoot = mkdtempSync(join(tmpdir(), 'nan-prompt-ws-'));
    temps.push(wsRoot);
    mkdirSync(join(wsRoot, '.ns', 'assets', 'prompts'), { recursive: true });

    // Override builtin orchestrator-plan-root
    writeFileSync(
      join(wsRoot, '.ns', 'assets', 'prompts', 'orchestrator-plan-root.md'),
      `---\nschemaVersion: 1\nname: Workspace Plan Root Override\nkind: prompt\n---\nCUSTOM PLAN ROOT RULE\n`,
      'utf8',
    );
    // Add a real prompt asset to test dynamic ref expansion
    writeFileSync(
      join(wsRoot, '.ns', 'assets', 'prompts', 'team-rule.md'),
      `---\nschemaVersion: 1\nname: 团队规范\nkind: prompt\n---\nEXPANDED_TEAM_RULE_BODY\n`,
      'utf8',
    );
    // Add a custom facet-driven prompt asset carrying both code-span doc syntax and a real ref
    writeFileSync(
      join(wsRoot, '.ns', 'assets', 'prompts', 'canary-deploy.md'),
      [
        '---',
        'schemaVersion: 1',
        'name: 金丝雀发布护栏',
        'kind: prompt',
        'when:',
        '  facets:',
        '    deployMode:',
        '      - canary',
        '---',
        '教学示例：`{{prompt:<id>}}` 与 `{{workspace.path}}` 在行内代码里不应被替换。',
        '真实引用：{{prompt:team-rule}} | 真实路径：{{workspace.path}}',
      ].join('\n'),
      'utf8',
    );

    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws-ov',
        workspaces: [
          {
            id: asWorkspaceId('ws-ov'),
            title: 'Override WS',
            rootPath: wsRoot,
            configMode: 'repo',
            isolation: 'worktree',
          },
        ],
      }),
      'utf8',
    );

    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const facetSnap = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-ov' },
      interactionMode: 'plan',
      workTypeId: 'code-feature',
      settings: {
        isolation: 'parallel',
        extraFacets: { deployMode: 'canary' },
      },
    });

    const codeWt = snap.workTypesById.get('code-feature')?.config;
    const res = assembleAssistantPrompt({
      planId: 'c-ov',
      workTypeId: 'code-feature',
      ...(codeWt ? { workType: codeWt } : {}),
      snapshot: facetSnap,
      configSnapshot: snap,
      workspacePath: wsRoot,
    });

    const planRootTrace = res.trace.find((t) => t.id === 'plan.root-protocol');
    expect(planRootTrace?.status).toBe('hit');
    expect(planRootTrace?.layer).toBe('workspace');
    expect(res.systemPrompt).toContain('CUSTOM PLAN ROOT RULE');

    // Code spans stay untouched, real ref & workspace.path outside code spans expand cleanly!
    expect(res.systemPrompt).toContain('`{{prompt:<id>}}`');
    expect(res.systemPrompt).toContain('`{{workspace.path}}`');
    expect(res.systemPrompt).toContain('EXPANDED_TEAM_RULE_BODY');
    expect(res.systemPrompt).toContain(`真实路径：${wsRoot}`);

    // Broken prompt ref outside code span surfaces `broken_prompt_ref` warning instead of silent swallow
    const overrideRes = assembleAssistantPrompt({
      workTypeId: 'code-feature',
      snapshot: facetSnap,
      configSnapshot: snap,
      workspacePath: wsRoot,
      treeOverride: [
        {
          id: 'custom.inline',
          kind: 'inline',
          title: 'Broken Ref Block',
          text: '坏引用 {{prompt:does-not-exist}} 但路径仍展开 {{workspace.path}}',
        },
      ],
    });
    const mixed = assembleAssistantPrompt({
      workTypeId: 'code-feature',
      snapshot: { ...facetSnap, slots: { planBrief: '目标 {{workspace.path}}' } },
      configSnapshot: snap,
      workspacePath: wsRoot,
      treeOverride: [
        {
          id: 'mixed',
          title: '混排',
          kind: 'inline',
          text: '摘要 {{context.planBrief}} 与 `{{context.planBrief}}`',
        },
        { id: 'empty', title: '空', kind: 'inline', text: '{{context.roster}}', autoHeading: true },
      ],
    });
    expect(mixed.systemPrompt).toContain('摘要 目标 {{workspace.path}} 与 `{{context.planBrief}}`');
    expect(mixed.trace.find((t) => t.id === 'empty')?.status).toBe('skip');
    expect(overrideRes.systemPrompt).toContain(`但路径仍展开 ${wsRoot}`);
    expect(overrideRes.warnings?.some((w) => w.code === 'broken_prompt_ref')).toBe(true);
    expect(overrideRes.warnings?.some((w) => w.code === 'missing_persona')).toBe(true);

    // 5. gitContext injection in plan_node & plan_root
    const gitFacet = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-ov' },
      interactionMode: 'plan',
      brief: { title: 'v0.1.6 优化', goal: '合并发布', revision: 1 },
      anchorNode: {
        id: 'cn_rel',
        kind: 'work',
        title: '自动发版',
        status: 'pending',
        draft: false,
      },
      gitContext: {
        currentBranch: 'main',
        planBranch: 'plan/mxsigvng',
        targetBranch: 'main',
        executionMode: 'target_direct',
        ahead: 2,
        behind: 0,
        mergedNodes: [{ id: 'cn_1', title: '修复弹窗遮挡' }],
      },
    });
    const gitNodeRes = assembleAssistantPrompt({
      planId: 'c-ov',
      workTypeId: 'code-feature',
      ...(codeWt ? { workType: codeWt } : {}),
      snapshot: gitFacet,
      configSnapshot: snap,
      workspacePath: wsRoot,
    });
    expect(gitNodeRes.systemPrompt).toContain('plan/mxsigvng');
    expect(gitNodeRes.systemPrompt).toContain('target_direct');
    expect(gitNodeRes.systemPrompt).toContain('修复弹窗遮挡');

    // 6. planner task node injects planner-specific guidance and full schema contract
    const plannerFacet = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-ov' },
      interactionMode: 'plan',
      anchorNode: {
        id: 'planner_1',
        kind: 'planner',
        title: '规划任务',
        status: 'running',
        draft: false,
        goal: '拆解核心与前端子任务',
      },
    });
    const plannerNodeRes = assembleAssistantPrompt({
      planId: 'c-ov',
      workTypeId: 'code-feature',
      snapshot: plannerFacet,
      configSnapshot: snap,
    });
    expect(plannerNodeRes.systemPrompt).toContain('规划任务节点');
    expect(plannerNodeRes.systemPrompt).toContain('planner_1');
  });

  it('formats lightweight read-only git summary and injects it into plan_root workspaceContext', () => {
    const fakeRepo = mkdtempSync(join(tmpdir(), 'nan-prompt-git-'));
    temps.push(fakeRepo);
    expect(readWorkspaceGitSummary(fakeRepo)).toBeNull();

    mkdirSync(join(fakeRepo, '.git'), { recursive: true });
    const cleanSummary = readWorkspaceGitSummary(fakeRepo, (args) => {
      if (args[0] === 'status') return '## main...origin/main\n';
      if (args[0] === 'describe') return 'v0.1.6\n';
      return '';
    });
    expect(cleanSummary).toBe('- 仓库状态：分支 `main`，工作区干净，最新 tag `v0.1.6`');

    const dirtySummary = readWorkspaceGitSummary(fakeRepo, (args) => {
      if (args[0] === 'status') return '## feat/demo...origin/feat/demo\n M a.ts\n?? b.ts\n';
      throw new Error('no tags');
    });
    expect(dirtySummary).toBe('- 仓库状态：分支 `feat/demo`，有 2 项未提交变更');

    // Also verify real git repo integration via current workspace root
    const home = makeTempHome();
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws-git',
        workspaces: [
          {
            id: 'ws-git',
            title: 'Repo WS',
            rootPath: process.cwd(),
            configMode: 'repo',
            isolation: 'worktree',
          },
        ],
      }),
    );
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const slots = buildAssistantRuntimeSlots(
      snap,
      { kind: 'workspace', workspaceId: asWorkspaceId('ws-git') },
      undefined,
      { interactionMode: 'plan', branchAssist: 'propose' },
    );
    expect(slots.workspaceContext).toContain('- 仓库状态：分支 `');
  });

  it('[WS-A01] preserves fixed assembly baseline for full text, section order, and skip trace', () => {
    const home = makeTempHome();
    const ws = mkdtempSync(join(tmpdir(), 'nan-prompt-baseline-'));
    temps.push(ws);
    mkdirSync(join(ws, '.ns', 'assets', 'prompts'), { recursive: true });
    mkdirSync(join(ws, '.ns', 'agents'), { recursive: true });
    writeFileSync(
      join(ws, '.ns', 'agents', 'dev.md'),
      '---\nschemaVersion: 1\nname: 开发\nengine: native\nmodel: fake\npermission: ask\n---\n开发',
    );
    writeFileSync(
      join(ws, '.ns', 'assets', 'prompts', 'fixed-rule.md'),
      '---\nschemaVersion: 1\nname: 固定规则\nkind: prompt\n---\n固定规则正文',
    );
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws-base',
        workspaces: [
          {
            id: 'ws-base',
            title: 'Baseline WS',
            rootPath: ws,
            configMode: 'repo',
            isolation: 'worktree',
          },
        ],
      }),
    );

    const configSnapshot = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const snapshot = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-base' },
      interactionMode: 'plan',
      workTypeId: 'code-feature',
      settings: { branchAssist: 'propose' },
      extraSlots: {
        workspaceContext: '工作区固定内容',
        roster: '',
      },
    });

    const fixedTree = [
      {
        id: 'group.base',
        kind: 'group' as const,
        title: '角色与规则',
        autoHeading: true,
        headingLevel: 2 as const,
        children: [
          { id: 'base.persona', kind: 'persona' as const, title: '助理人设' },
          {
            id: 'rule.fixed',
            kind: 'asset' as const,
            title: '固定规则',
            assetKey: 'fixed-rule',
          },
          {
            id: 'rule.disabled',
            kind: 'inline' as const,
            title: '已禁用规则',
            text: '不应出现',
            enabled: false,
          },
          {
            id: 'rule.mode-skip',
            kind: 'inline' as const,
            title: '仅节点规则',
            text: '仅节点可见',
            when: { facets: { interactionMode: ['chat'] } },
          },
          {
            id: 'rule.missing-asset',
            kind: 'asset' as const,
            title: '缺失资产',
            assetKey: 'missing-rule',
          },
          {
            id: 'inline.empty',
            kind: 'inline' as const,
            title: '空规则',
            text: '   ',
          },
        ],
      },
      {
        id: 'group.slots',
        kind: 'group' as const,
        title: '上下文槽位',
        autoHeading: false,
        children: [
          {
            id: 'slot.workspace',
            kind: 'slot' as const,
            title: '工作区槽位',
            slotKey: 'workspaceContext',
            prefix: '## 工作区',
          },
          {
            id: 'slot.roster',
            kind: 'slot' as const,
            title: '空名册槽位',
            slotKey: 'roster',
            prefix: '## 名册',
          },
        ],
      },
      {
        id: 'group.pruned',
        kind: 'group' as const,
        title: '空分组',
        children: [
          {
            id: 'pruned.inline',
            kind: 'inline' as const,
            title: '被条件跳过',
            text: 'hidden',
            when: { facets: { branchAssist: ['off'] } },
          },
        ],
      },
      {
        id: 'inline.tail',
        kind: 'inline' as const,
        title: '末尾规则',
        text: '末尾固定内容',
      },
    ];

    const res = assembleAssistantPrompt({
      workTypeId: 'code-feature',
      snapshot,
      configSnapshot,
      assistantPersona: '固定人设正文',
      workspacePath: ws,
      treeOverride: fixedTree,
    });

    const expectedPrompt = [
      '## 角色与规则\n\n固定人设正文\n\n固定规则正文',
      '## 工作区\n工作区固定内容',
      '末尾固定内容',
    ].join('\n\n');

    expect(res.systemPrompt).toBe(expectedPrompt);
    expect(res.totalChars).toBe(expectedPrompt.length);
    expect(res.estimatedTokens).toBe(Math.ceil(expectedPrompt.length / 3.5));
    expect(res.sections).toBeDefined();
    if (!res.sections) {
      throw new Error('expected res.sections to be defined');
    }
    expect(res.sections.map((s) => ({ nodeId: s.nodeId, kind: s.kind, groupTitle: s.groupTitle }))).toEqual([
      { nodeId: 'base.persona', kind: 'persona', groupTitle: '角色与规则' },
      { nodeId: 'rule.fixed', kind: 'asset', groupTitle: '角色与规则' },
      { nodeId: 'slot.workspace', kind: 'slot', groupTitle: '上下文槽位' },
      { nodeId: 'inline.tail', kind: 'inline', groupTitle: undefined },
    ]);
    expect(
      res.trace.map((t) => ({
        id: t.id,
        status: t.status,
        reason: t.reason,
      })),
    ).toEqual([
      { id: 'base.persona', status: 'hit', reason: undefined },
      { id: 'rule.fixed', status: 'hit', reason: undefined },
      { id: 'rule.disabled', status: 'skip', reason: 'enabled=false' },
      { id: 'rule.mode-skip', status: 'skip', reason: 'facet.interactionMode=plan 不在 [chat]' },
      { id: 'rule.missing-asset', status: 'skip', reason: '未找到提示词资产 "missing-rule"' },
      { id: 'inline.empty', status: 'skip', reason: '内容为空' },
      { id: 'group.base', status: 'hit', reason: undefined },
      { id: 'slot.workspace', status: 'hit', reason: undefined },
      { id: 'slot.roster', status: 'skip', reason: 'slot.roster 为空' },
      { id: 'group.slots', status: 'hit', reason: undefined },
      { id: 'pruned.inline', status: 'skip', reason: 'facet.branchAssist=propose 不在 [off]' },
      { id: 'group.pruned', status: 'skip', reason: '组内无命中子节点（已剪枝）' },
      { id: 'inline.tail', status: 'hit', reason: undefined },
    ]);

    // Default tree baseline under fixed plan_node scenario stays strictly ordered & deterministic
    const nodeSnapshot = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-base' },
      interactionMode: 'plan',
      workTypeId: 'code-feature',
      settings: { branchAssist: 'propose' },
      extraSlots: {
        workspaceContext: '工作区固定内容',
        roster: '名册固定内容',
        planContext: '规划固定内容',
      },
    });
    const runA = assembleAssistantPrompt({
      workTypeId: 'code-feature',
      snapshot: nodeSnapshot,
      configSnapshot,
      assistantPersona: '固定人设正文',
      workspacePath: ws,
    });
    const runB = assembleAssistantPrompt({
      workTypeId: 'code-feature',
      snapshot: nodeSnapshot,
      configSnapshot,
      assistantPersona: '固定人设正文',
      workspacePath: ws,
    });
    expect(runA).toEqual(runB);
    expect(runA.sections).toBeDefined();
    if (!runA.sections) {
      throw new Error('expected runA.sections to be defined');
    }
    expect(runA.sections.map((s) => s.nodeId)).toEqual([
      'base.persona',
      'plan.root-protocol',
      'plan.materials',
      'plan.flow-policy',
      'slot.workspace-context',
      'slot.roster',
      'slot.plan-context',
    ]);
    expect(runA.trace.filter((t) => t.status === 'skip').map((t) => t.id)).toEqual([
      'plan.branch',
      'plan.selection',
      'plan.auto-recovery',
      'group.special',
    ]);
  });
});

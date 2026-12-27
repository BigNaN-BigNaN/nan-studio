import type { ConfigSnapshotPublic, PromptContributionNode, ResolvedAssetItem } from '@nan-studio/protocol';
import { asWorkspaceId, CONFIG_IF_MATCH_ABSENT, moveContributionNode } from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AssistantPromptNodeEditor } from './AssistantPromptNodeEditor.js';
import { AssistantPromptOutline } from './AssistantPromptOutline.js';
import { AssistantPromptPreviewPane, PreviewText } from './AssistantPromptPreviewPane.js';
import {
  assetDraftKeyFor,
  beginPreviewRequest,
  canCopyPreview,
  clearAssetDraftIfRevisionMatches,
  clearLayerTreeDraftIfRevisionMatches,
  clearSettingsDraftMeta,
  collectMovableGroupTargets,
  computeCombinedSavePlan,
  computeDropTargetMove,
  createInitialLayerTreeDraftState,
  createInitialPreviewRequestState,
  createInitialSettingsDraftMeta,
  describePromptBody,
  forceClearLayerTreeDraft,
  formatAssistantConflictBanner,
  formatWhenSummary,
  getSiblingPosition,
  hasPersonaNode,
  invalidatePreviewRequest,
  markSettingsDraftDirty,
  nextMenuFocusIndex,
  nextTrapFocusIndex,
  rebaseLayerTreeDraftForOverwrite,
  rebaseSettingsDraftForOverwrite,
  resolveLayerBaseEtag,
  resolveLayerBaseNodes,
  resolvePreviewFailure,
  resolvePreviewSuccess,
  resolvePromptAssetForLayer,
  resolveSettingsSaveEtag,
  resolveTreeSaveEtag,
  runAssistantCombinedSave,
  runAssistantConflictReload,
  runAssistantLayerReset,
  scopePreview,
  setLayerTreeConflict,
  setLayerTreeDraft,
  setSettingsDraftConflict,
} from './assistantPromptOutlineModel.js';

const mockStudio = vi.hoisted(() => ({
  client: {
    previewAssistantPrompt: vi.fn(),
    putConfig: vi.fn(),
    deleteConfig: vi.fn(),
  },
  config: {
    assetLayers: {
      builtin: [],
      global: [],
      workspace: [],
    },
    assets: [],
    workspaces: [{ id: 'ws-1', title: '主工作区', rootPath: 'D:/repo', isolation: 'direct' }],
    workTypes: [],
  } as unknown as ConfigSnapshotPublic,
}));

vi.mock('../../studio/StudioContext.js', () => ({ useStudio: () => mockStudio }));
vi.mock('../../interaction/InteractionContext.js', () => ({
  useInteraction: () => ({ copyToClipboard: vi.fn(), showToast: vi.fn() }),
}));

const sampleTree: readonly PromptContributionNode[] = [
  {
    id: 'group.base',
    kind: 'group',
    title: '角色与场景',
    children: [
      { id: 'base.persona', kind: 'persona', title: '助理基础人设' },
      {
        id: 'plan.auto-recovery',
        kind: 'asset',
        title: '自动修复规划',
        assetKey: 'orchestrator-auto-recovery',
        when: {
          facets: { interactionMode: ['plan'], branchAssist: ['propose', 'auto'] },
        },
      },
      {
        id: 'group.nested',
        kind: 'group',
        title: '嵌套子组',
        children: [{ id: 'inline.tip', kind: 'inline', title: '内联说明', text: '测试内容' }],
      },
    ],
  },
  {
    id: 'group.slots',
    kind: 'group',
    title: '按需上下文',
    children: [
      {
        id: 'slot.roster',
        kind: 'slot',
        title: '环境名册',
        slotKey: 'roster',
        when: { hasSlots: ['roster'] },
      },
    ],
  },
];

const sampleAsset: ResolvedAssetItem = {
  kind: 'prompts',
  id: 'orchestrator-auto-recovery',
  layer: 'builtin',
  sha256: 'abc',
  etag: 'etag-1',
  content: '自动修复规则正文',
  meta: { name: '自动修复规划' },
};

describe('助理提示词功能工作台', () => {
  it('[WS-A01] formats condition summaries in Chinese and detects persona presence', () => {
    expect(formatWhenSummary(undefined)).toBe('始终生效');
    expect(
      formatWhenSummary({
        facets: { interactionMode: ['plan'], branchAssist: ['propose', 'auto'] },
        hasSlots: ['roster'],
      }),
    ).toBe('交互模式为规划对话；分支协助为建议、自动；需有「环境名册」');
    expect(formatWhenSummary({ facets: { customKey: ['v1'] } })).toBe('customKey为v1');
    expect(hasPersonaNode(sampleTree)).toBe(true);
    expect(hasPersonaNode([{ id: 'x', kind: 'inline', title: 't', text: '' }])).toBe(false);
  });

  it('[WS-A01] computes valid cross-group targets and exact drop indices for moveContributionNode', () => {
    const targets = collectMovableGroupTargets(sampleTree, 'group.base');
    expect(targets.map((t) => t.parentId)).toEqual([null, 'group.slots']);

    expect(getSiblingPosition(sampleTree, 'plan.auto-recovery')).toEqual({
      parentId: 'group.base',
      index: 1,
      total: 3,
    });

    const moveDown = computeDropTargetMove(sampleTree, 'base.persona', 'group.nested', 'after');
    expect(moveDown).toEqual({ targetParentId: 'group.base', targetIndex: 2 });
    const reordered = moveContributionNode(sampleTree, {
      nodeId: 'base.persona',
      ...moveDown!,
    });
    expect(reordered[0]?.kind === 'group' && reordered[0].children.map((c) => c.id)).toEqual([
      'plan.auto-recovery',
      'group.nested',
      'base.persona',
    ]);

    const crossGroup = computeDropTargetMove(sampleTree, 'plan.auto-recovery', 'group.slots', 'inside');
    expect(crossGroup).toEqual({ targetParentId: 'group.slots', targetIndex: 1 });
    const moved = moveContributionNode(sampleTree, {
      nodeId: 'plan.auto-recovery',
      ...crossGroup!,
    });
    expect(moved[1]?.kind === 'group' && moved[1].children.map((c) => c.id)).toEqual([
      'slot.roster',
      'plan.auto-recovery',
    ]);

    // Illegal self/descendant drop is rejected cleanly
    expect(computeDropTargetMove(sampleTree, 'group.base', 'inline.tip', 'inside')).toBeNull();
    expect(computeDropTargetMove(sampleTree, 'base.persona', 'plan.auto-recovery', 'before')).toBeNull();
  });

  it('[WS-A01] plans combined save boundary independently for settings, tree, and upgrades', () => {
    expect(
      computeCombinedSavePlan({ settingsDirty: false, treeDirty: false, hasTreeUpgrade: false }),
    ).toEqual({ saveSettings: false, saveTree: false });
    expect(computeCombinedSavePlan({ settingsDirty: true, treeDirty: false, hasTreeUpgrade: false })).toEqual(
      { saveSettings: true, saveTree: false },
    );
    expect(computeCombinedSavePlan({ settingsDirty: false, treeDirty: false, hasTreeUpgrade: true })).toEqual(
      { saveSettings: false, saveTree: true },
    );
    expect(computeCombinedSavePlan({ settingsDirty: true, treeDirty: true, hasTreeUpgrade: false })).toEqual({
      saveSettings: true,
      saveTree: true,
    });
  });

  it('[WS-A01] renders outline with toggle and more menu without inline row management buttons', () => {
    const html = renderToStaticMarkup(
      createElement(AssistantPromptOutline, {
        nodes: sampleTree,
        selectedNodeId: 'plan.auto-recovery',
        onSelectNode: vi.fn(),
        onMutateNodes: vi.fn(),
        onAddNode: vi.fn(),
        onDeleteNode: vi.fn(),
        onToggleEnabled: vi.fn(),
      }),
    );
    expect(html).toContain('功能大纲');
    expect(html).toContain('assistant-tree-toggle-plan.auto-recovery');
    expect(html).toContain('assistant-tree-more-plan.auto-recovery');
    expect(html).toContain('条件');
    expect(html).not.toContain('title="上移"');
    expect(html).not.toContain('title="下移"');
    expect(html).not.toContain('title="删除积木"');

    const emptyHtml = renderToStaticMarkup(
      createElement(AssistantPromptOutline, {
        nodes: [],
        selectedNodeId: null,
        onSelectNode: vi.fn(),
        onMutateNodes: vi.fn(),
        onAddNode: vi.fn(),
        onDeleteNode: vi.fn(),
        onToggleEnabled: vi.fn(),
      }),
    );
    expect(emptyHtml).toContain('暂无功能规则');
    expect(emptyHtml).toContain('新增第一条规则');
  });

  it('[WS-A01] renders direct persona editor and collapsible condition/advanced sections', () => {
    const personaNode = { id: 'base.persona', kind: 'persona' as const, title: '助理基础人设' };
    const personaHtml = renderToStaticMarkup(
      createElement(AssistantPromptNodeEditor, {
        node: personaNode,
        promptAssets: [sampleAsset],
        promptOptions: [],
        editLayer: 'global',
        hasActiveWorkspace: true,
        persona: '自定义人设文本',
        onChangePersona: vi.fn(),
        onChangeNode: vi.fn(),
        onAddChild: vi.fn(),
        onAssetSaved: vi.fn(async () => {}),
      }),
    );
    expect(personaHtml).toContain('assistant-persona-editor');
    expect(personaHtml).toContain('助理人设正文');
    expect(personaHtml).not.toContain('前往编辑助理人设');
    expect(personaHtml).toContain('生效条件');
    expect(personaHtml).toContain('始终生效');
    expect(personaHtml).not.toContain('高级设置');
    expect(personaHtml.indexOf('生效条件')).toBeLessThan(personaHtml.indexOf('助理人设正文'));

    const assetNode = {
      id: 'plan.auto-recovery',
      kind: 'asset' as const,
      title: '自动修复规划',
      assetKey: 'orchestrator-auto-recovery',
      when: { facets: { interactionMode: ['plan'] } },
    };
    const assetHtml = renderToStaticMarkup(
      createElement(AssistantPromptNodeEditor, {
        node: assetNode,
        promptAssets: [sampleAsset],
        promptOptions: [],
        editLayer: 'workspace',
        hasActiveWorkspace: true,
        persona: '',
        onChangePersona: vi.fn(),
        builtinNode: assetNode,
        builtinAssets: [sampleAsset],
        onChangeNode: vi.fn(),
        onAddChild: vi.fn(),
        onRestoreBuiltinNode: vi.fn(),
        onAssetSaved: vi.fn(async () => {}),
      }),
    );
    expect(assetHtml).toContain('规划对话');
    expect(assetHtml).not.toContain('assistant-rule-summary');
    expect(assetHtml).not.toContain('快速设置');
    expect(assetHtml).toContain('编辑交互模式');
    expect(assetHtml).toContain('与内置版本对比');
    expect(assetHtml).toContain('采用内置规则设置');
    expect(assetHtml).toContain('保存正文到工作区层');

    // Missing/broken asset reference surfaces guidance immediately
    const brokenHtml = renderToStaticMarkup(
      createElement(AssistantPromptNodeEditor, {
        node: { ...assetNode, assetKey: 'deleted-prompt' },
        promptAssets: [sampleAsset],
        promptOptions: [],
        editLayer: 'global',
        hasActiveWorkspace: true,
        persona: '',
        onChangePersona: vi.fn(),
        onChangeNode: vi.fn(),
        onAddChild: vi.fn(),
        onAssetSaved: vi.fn(async () => {}),
      }),
    );
    expect(brokenHtml).toContain('引用的提示词「deleted-prompt」不存在');
    expect(brokenHtml).toContain('请点击胶囊更换');
    expect(assetHtml).not.toContain('assistant-node-assetkey-select');
    expect(assetHtml).toContain('assistant-node-inline-editor');
    expect(assetHtml).toContain('插入动态上下文');
    expect(assetHtml.indexOf('生效条件')).toBeLessThan(assetHtml.indexOf('assistant-node-inline-editor'));
  });

  it('[WS-A01] preserves per-layer tree drafts and ignores stale clear revisions', () => {
    const init = createInitialLayerTreeDraftState();
    const globalEdit = [{ id: 'g.1', kind: 'inline' as const, title: '全局修改', text: 'G' }];
    const wsEdit = [{ id: 'w.1', kind: 'inline' as const, title: '工作区修改', text: 'W' }];

    const afterGlobal = setLayerTreeDraft(init, 'global', globalEdit);
    const afterWs = setLayerTreeDraft(afterGlobal, 'workspace', wsEdit);
    // Switching layers keeps both drafts untouched
    expect(afterWs.drafts.global).toEqual(globalEdit);
    expect(afterWs.drafts.workspace).toEqual(wsEdit);

    // Concurrent edit increments revision -> old save completion must NOT clear newer draft
    const staleRev = afterWs.revisions.global;
    const afterNewerGlobal = setLayerTreeDraft(afterWs, 'global', [
      { id: 'g.2', kind: 'inline', title: '全局再修改', text: 'G2' },
    ]);
    expect(clearLayerTreeDraftIfRevisionMatches(afterNewerGlobal, 'global', staleRev).drafts.global).toEqual([
      { id: 'g.2', kind: 'inline', title: '全局再修改', text: 'G2' },
    ]);

    // Matching revision clears only target layer
    const cleared = clearLayerTreeDraftIfRevisionMatches(
      afterNewerGlobal,
      'global',
      afterNewerGlobal.revisions.global,
    );
    expect(cleared.drafts.global).toBeUndefined();
    expect(cleared.drafts.workspace).toEqual(wsEdit);
  });

  it('[WS-A02] resolves layer base nodes and prompt assets without leaking workspace overrides to global', () => {
    const builtinAsset: ResolvedAssetItem = { ...sampleAsset, layer: 'builtin', content: '内置正文' };
    const globalAsset: ResolvedAssetItem = { ...sampleAsset, layer: 'global', content: '全局正文' };
    const wsAsset: ResolvedAssetItem = { ...sampleAsset, layer: 'workspace', content: '工作区正文' };

    const layers = {
      builtin: [builtinAsset],
      global: [globalAsset],
      workspace: [wsAsset],
    };

    // Editing global reads global asset, never workspace override
    expect(
      resolvePromptAssetForLayer({
        editLayer: 'global',
        assetKey: 'orchestrator-auto-recovery',
        assetLayers: layers,
      })?.content,
    ).toBe('全局正文');
    expect(
      resolvePromptAssetForLayer({
        editLayer: 'global',
        assetKey: 'orchestrator-auto-recovery',
        assetLayers: { builtin: [builtinAsset], global: [], workspace: [wsAsset] },
      })?.content,
    ).toBe('内置正文');

    // Deleting workspace override falls back to global; deleting global falls back to builtin
    expect(
      resolvePromptAssetForLayer({
        editLayer: 'workspace',
        assetKey: 'orchestrator-auto-recovery',
        assetLayers: { builtin: [builtinAsset], global: [globalAsset], workspace: [] },
      })?.layer,
    ).toBe('global');
    expect(
      resolvePromptAssetForLayer({
        editLayer: 'workspace',
        assetKey: 'orchestrator-auto-recovery',
        assetLayers: { builtin: [builtinAsset], global: [], workspace: [] },
      })?.layer,
    ).toBe('builtin');

    // Tree nodes follow the same layer isolation rule
    const builtinNodes: PromptContributionNode[] = [{ id: 'b', kind: 'inline', title: 'B', text: 'b' }];
    const globalNodes: PromptContributionNode[] = [{ id: 'g', kind: 'inline', title: 'G', text: 'g' }];
    const wsNodes: PromptContributionNode[] = [{ id: 'w', kind: 'inline', title: 'W', text: 'w' }];
    expect(
      resolveLayerBaseNodes({
        editLayer: 'global',
        layerOverrideNodes: undefined,
        globalNodes: undefined,
        builtinNodes,
        effectiveNodes: wsNodes,
      }),
    ).toEqual(builtinNodes);
    expect(
      resolveLayerBaseNodes({
        editLayer: 'workspace',
        layerOverrideNodes: undefined,
        globalNodes,
        builtinNodes,
        effectiveNodes: globalNodes,
      }),
    ).toEqual(globalNodes);

    // Asset draft keys isolate edits per layer and protect concurrent edits
    const gKey = assetDraftKeyFor('global', 'orchestrator-auto-recovery');
    const wKey = assetDraftKeyFor('workspace', 'orchestrator-auto-recovery');
    expect(gKey).not.toBe(wKey);
    const drafts = {
      [gKey]: { name: 'n', desc: '', content: '新全局', dirty: true, revision: 2 },
      [wKey]: { name: 'n', desc: '', content: '新工作区', dirty: true, revision: 1 },
    };
    expect(clearAssetDraftIfRevisionMatches(drafts, gKey, 1)[gKey]?.content).toBe('新全局');
    expect(clearAssetDraftIfRevisionMatches(drafts, gKey, 2)[gKey]).toBeUndefined();
    expect(clearAssetDraftIfRevisionMatches(drafts, gKey, 2)[wKey]?.content).toBe('新工作区');
  });

  it('[WS-A01] pins base etags (including absent sentinel) on first edit, blocks blind overwrite after partial CONFIG_CONFLICT, and formats Chinese banner copy', async () => {
    let serverSettingsEtag = 's-v1';
    let serverWsTreeEtag: string | undefined = 'w-v1';
    const submittedSettingsEtags: string[] = [];
    const submittedTreeEtags: string[] = [];
    const reload = vi.fn(async () => {
      // Simulate concurrent remote change on workspace tree after settings saved
      serverSettingsEtag = 's-v2';
      serverWsTreeEtag = 'w-v2';
      return { ok: true as const };
    });

    // Absent layer MUST bind CONFIG_IF_MATCH_ABSENT, never wildcard '*'
    expect(resolveLayerBaseEtag(undefined)).toBe(CONFIG_IF_MATCH_ABSENT);
    expect(resolveLayerBaseEtag('w-v1')).toBe('w-v1');
    let absentDraft = setLayerTreeDraft(
      createInitialLayerTreeDraftState(),
      'workspace',
      [{ id: 'w.create', kind: 'inline', title: '首次覆写', text: 'new' }],
      resolveLayerBaseEtag(undefined),
    );
    expect(absentDraft.baseEtags.workspace).toBe(CONFIG_IF_MATCH_ABSENT);
    // Remote client creates workspace override concurrently -> save with absent sentinel conflicts
    const createConflict = await runAssistantCombinedSave({
      saveSettings: false,
      saveTree: true,
      layerLabel: '工作区',
      treeTargetEtag: resolveTreeSaveEtag({
        state: absentDraft,
        layer: 'workspace',
        currentServerEtag: resolveLayerBaseEtag('w-remote-created'),
      }),
      saveSettingsCall: async () => ({ ok: true }),
      saveTreeCall: async () => {
        const etag = resolveTreeSaveEtag({
          state: absentDraft,
          layer: 'workspace',
          currentServerEtag: resolveLayerBaseEtag('w-remote-created'),
        });
        expect(etag).toBe(CONFIG_IF_MATCH_ABSENT);
        return {
          ok: false,
          error: {
            code: 'CONFIG_CONFLICT',
            message: 'If-Match mismatch: expected __absent__ got w-remote-created',
          },
        };
      },
      reloadConfig: async () => ({ ok: true }),
      isSettingsRevisionCurrent: () => true,
      isTreeRevisionCurrent: () => true,
    });
    expect(createConflict.treeConflict?.action).toBe('save');
    expect(createConflict.treeConflict?.targetEtag).toBe(CONFIG_IF_MATCH_ABSENT);
    expect(createConflict.errorMessage).toBe(
      '规则树已被其他人修改，你的草稿已保留。请选择重新加载或确认覆盖。',
    );
    expect(createConflict.errorMessage).not.toContain('CONFIG_CONFLICT');
    expect(createConflict.errorMessage).not.toContain('If-Match');
    expect(createConflict.errorMessage).not.toContain('w-remote-created');
    expect(createConflict.technicalDetail).toContain('CONFIG_CONFLICT');
    expect(createConflict.technicalDetail).toContain('w-remote-created');
    absentDraft = setLayerTreeConflict(absentDraft, 'workspace', createConflict.treeConflict!);
    expect(
      resolveTreeSaveEtag({
        state: absentDraft,
        layer: 'workspace',
        currentServerEtag: resolveLayerBaseEtag('w-remote-created'),
      }),
    ).toBe(CONFIG_IF_MATCH_ABSENT);

    // First edits pin baseline etags s-v1 and w-v1
    let settingsMeta = markSettingsDraftDirty(createInitialSettingsDraftMeta(), serverSettingsEtag);
    settingsMeta = markSettingsDraftDirty(settingsMeta, 's-stale-refresh');
    expect(settingsMeta.baseEtag).toBe('s-v1');

    let treeState = setLayerTreeDraft(
      createInitialLayerTreeDraftState(),
      'workspace',
      [{ id: 'w.1', kind: 'inline', title: '本地修改', text: 'local' }],
      resolveLayerBaseEtag(serverWsTreeEtag),
    );
    // Keep global draft isolated on another layer
    treeState = setLayerTreeDraft(
      treeState,
      'global',
      [{ id: 'g.1', kind: 'inline', title: '全局草稿', text: 'global' }],
      'g-v1',
    );
    // Subsequent local edit on workspace must NOT rebind baseEtag to refreshed server version
    treeState = setLayerTreeDraft(
      treeState,
      'workspace',
      [{ id: 'w.2', kind: 'inline', title: '本地再次修改', text: 'local-2' }],
      'w-refreshed-should-ignore',
    );
    expect(treeState.baseEtags.workspace).toBe('w-v1');

    const capturedTreeRev = treeState.revisions.workspace;
    // Partial save: settings succeeds, workspace tree fails with CONFIG_CONFLICT
    const partial = await runAssistantCombinedSave({
      saveSettings: true,
      saveTree: true,
      layerLabel: '工作区',
      settingsTargetEtag: settingsMeta.baseEtag!,
      treeTargetEtag: treeState.baseEtags.workspace!,
      saveSettingsCall: async () => {
        submittedSettingsEtags.push(
          resolveSettingsSaveEtag({ meta: settingsMeta, currentServerEtag: serverSettingsEtag }),
        );
        return { ok: true };
      },
      saveTreeCall: async () => {
        submittedTreeEtags.push(
          resolveTreeSaveEtag({
            state: treeState,
            layer: 'workspace',
            currentServerEtag: resolveLayerBaseEtag(serverWsTreeEtag),
          }),
        );
        return {
          ok: false,
          error: { code: 'CONFIG_CONFLICT', message: 'If-Match mismatch: expected w-v1 got w-v2' },
        };
      },
      reloadConfig: reload,
      isSettingsRevisionCurrent: () => true,
      isTreeRevisionCurrent: () => treeState.revisions.workspace === capturedTreeRev,
    });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(serverWsTreeEtag).toBe('w-v2');
    expect(submittedSettingsEtags).toEqual(['s-v1']);
    expect(submittedTreeEtags).toEqual(['w-v1']);
    expect(partial.settingsCleared).toBe(true);
    expect(partial.treeCleared).toBe(false);
    expect(partial.settingsConflict).toBeNull();
    expect(partial.treeConflict?.code).toBe('CONFIG_CONFLICT');
    expect(partial.treeConflict?.action).toBe('save');
    expect(partial.errorMessage).toBe(
      '基础配置已保存。规则树已被其他人修改，你的草稿已保留。请选择重新加载或确认覆盖。',
    );
    expect(partial.errorMessage).not.toContain('CONFIG_CONFLICT');
    expect(partial.errorMessage).not.toContain('w-v1');
    expect(partial.technicalDetail).toContain('If-Match mismatch: expected w-v1 got w-v2');
    expect(partial.toastMessage).toBeNull();

    settingsMeta = clearSettingsDraftMeta();
    treeState = setLayerTreeConflict(treeState, 'workspace', partial.treeConflict!);

    // Even after reload updated serverWsTreeEtag to w-v2, retry MUST still send pinned w-v1
    const retryEtag = resolveTreeSaveEtag({
      state: treeState,
      layer: 'workspace',
      currentServerEtag: resolveLayerBaseEtag(serverWsTreeEtag),
    });
    expect(retryEtag).toBe('w-v1');
    expect(treeState.drafts.workspace?.[0]?.id).toBe('w.2');
    expect(treeState.conflicts.workspace).toBeTruthy();
    expect(treeState.conflicts.global).toBeUndefined();

    // Explicit overwrite rebases to latest server etag w-v2 and clears conflict
    const rebased = rebaseLayerTreeDraftForOverwrite(treeState, 'workspace', serverWsTreeEtag!);
    expect(rebased.conflicts.workspace).toBeUndefined();
    expect(
      resolveTreeSaveEtag({
        state: rebased,
        layer: 'workspace',
        currentServerEtag: resolveLayerBaseEtag(serverWsTreeEtag),
      }),
    ).toBe('w-v2');

    // Explicit reload discards only conflicted workspace draft, leaving global draft intact
    const reloaded = forceClearLayerTreeDraft(treeState, 'workspace');
    expect(reloaded.drafts.workspace).toBeUndefined();
    expect(reloaded.baseEtags.workspace).toBeUndefined();
    expect(reloaded.conflicts.workspace).toBeUndefined();
    expect(reloaded.drafts.global?.[0]?.id).toBe('g.1');
    expect(reloaded.baseEtags.global).toBe('g-v1');

    // Reload failure MUST keep drafts and conflict state intact
    const failedReload = await runAssistantConflictReload({
      hasSettingsConflict: true,
      hasTreeConflict: true,
      reloadConfig: async () => ({
        ok: false,
        error: { code: 'NETWORK_ERROR', message: 'connection reset' },
      }),
    });
    expect(failedReload.reloaded).toBe(false);
    expect(failedReload.clearedSettings).toBe(false);
    expect(failedReload.clearedTree).toBe(false);
    expect(failedReload.toastMessage).toBeNull();
    expect(failedReload.errorMessage).toContain('重新加载最新配置失败');
    expect(failedReload.technicalDetail).toContain('NETWORK_ERROR');

    // Reload failure after save reports warning instead of silent success
    const saveReloadFail = await runAssistantCombinedSave({
      saveSettings: true,
      saveTree: false,
      layerLabel: '全局',
      saveSettingsCall: async () => ({ ok: true }),
      saveTreeCall: async () => ({ ok: true }),
      reloadConfig: async () => ({
        ok: false,
        error: { code: 'SERVER_ERROR', message: 'reload failed' },
      }),
      isSettingsRevisionCurrent: () => true,
      isTreeRevisionCurrent: () => true,
    });
    expect(saveReloadFail.reloadFailed).toBe(true);
    expect(saveReloadFail.toastMessage).toBeNull();
    expect(saveReloadFail.errorMessage).toContain('重新加载最新配置失败');
    expect(saveReloadFail.technicalDetail).toContain('SERVER_ERROR');

    // Symmetric settings conflict: tree succeeds, settings conflicts -> reload runs & baseEtag stays s-v1
    let remoteSettings = 's-v10';
    let sMeta = markSettingsDraftDirty(createInitialSettingsDraftMeta(), remoteSettings);
    const settingsConflictOutcome = await runAssistantCombinedSave({
      saveSettings: true,
      saveTree: true,
      layerLabel: '全局',
      settingsTargetEtag: remoteSettings,
      saveSettingsCall: async () => ({
        ok: false,
        error: { code: 'CONFIG_CONFLICT', message: '设置版本过期' },
      }),
      saveTreeCall: async () => ({ ok: true }),
      reloadConfig: async () => {
        remoteSettings = 's-v11';
        return { ok: true };
      },
      isSettingsRevisionCurrent: () => true,
      isTreeRevisionCurrent: () => true,
    });
    expect(settingsConflictOutcome.settingsCleared).toBe(false);
    expect(settingsConflictOutcome.treeCleared).toBe(true);
    expect(settingsConflictOutcome.settingsConflict?.code).toBe('CONFIG_CONFLICT');
    expect(settingsConflictOutcome.errorMessage).toBe(
      '规则树已保存。基础配置已被其他人修改，你的草稿已保留。请选择重新加载或确认覆盖。',
    );
    sMeta = setSettingsDraftConflict(sMeta, settingsConflictOutcome.settingsConflict!);
    expect(resolveSettingsSaveEtag({ meta: sMeta, currentServerEtag: remoteSettings })).toBe('s-v10');
    const rebasedSettings = rebaseSettingsDraftForOverwrite(sMeta, remoteSettings);
    expect(rebasedSettings.conflict).toBeNull();
    expect(resolveSettingsSaveEtag({ meta: rebasedSettings, currentServerEtag: remoteSettings })).toBe(
      's-v11',
    );

    // Concurrent edit during save keeps newer local draft
    const concurrent = await runAssistantCombinedSave({
      saveSettings: true,
      saveTree: true,
      layerLabel: '全局',
      saveSettingsCall: async () => ({ ok: true }),
      saveTreeCall: async () => ({ ok: true }),
      reloadConfig: async () => ({ ok: true }),
      isSettingsRevisionCurrent: () => false,
      isTreeRevisionCurrent: () => false,
    });
    expect(concurrent.settingsCleared).toBe(false);
    expect(concurrent.treeCleared).toBe(false);
    expect(concurrent.toastMessage).toBe('已保存基础配置与全局层规则');
  });

  it('[WS-A02] executes layer reset delete request, guards no-draft reset conflicts, reloads, and restores lower layer content', async () => {
    const builtinNodes: PromptContributionNode[] = [{ id: 'b', kind: 'inline', title: 'B', text: '内置' }];
    const globalNodes: PromptContributionNode[] = [{ id: 'g', kind: 'inline', title: 'G', text: '全局' }];
    const wsNodes: PromptContributionNode[] = [{ id: 'w', kind: 'inline', title: 'W', text: '工作区' }];

    const serverLayers: Partial<
      Record<'builtin' | 'global' | 'workspace', { etag: string; nodes: readonly PromptContributionNode[] }>
    > = {
      builtin: { etag: 'b-1', nodes: builtinNodes },
      global: { etag: 'g-1', nodes: globalNodes },
      workspace: { etag: 'w-1', nodes: wsNodes },
    };
    let snapshot = { ...serverLayers };
    const deleteCalls: { kind: string; id: string; etag: string; layer: string }[] = [];
    const reloadConfig = vi.fn(async () => {
      snapshot = { ...serverLayers };
      return { ok: true as const };
    });

    // 0. No-draft reset conflict records action='reset', blocks raw codes from copy, keeps targetEtag pinned
    serverLayers.workspace = { etag: 'w-2', nodes: [{ id: 'w2', kind: 'inline', title: 'W2', text: '新' }] };
    const noDraftState = createInitialLayerTreeDraftState();
    const noDraftConflict = await runAssistantLayerReset({
      layerLabel: '工作区',
      targetEtag: snapshot.workspace!.etag,
      hasTreeDraft: false,
      deleteCall: async (etag) => {
        deleteCalls.push({ kind: 'prompt-trees', id: 'assistant', etag, layer: 'workspace' });
        if (serverLayers.workspace?.etag !== etag) {
          return {
            ok: false,
            error: { code: 'CONFIG_CONFLICT', message: 'If-Match mismatch: expected w-1 got w-2' },
          };
        }
        delete serverLayers.workspace;
        return { ok: true };
      },
      reloadConfig,
      isTreeRevisionCurrent: () => true,
    });
    expect(noDraftConflict.resetSucceeded).toBe(false);
    expect(noDraftConflict.conflict?.action).toBe('reset');
    expect(noDraftConflict.conflict?.targetEtag).toBe('w-1');
    expect(noDraftConflict.errorMessage).toContain('已禁止直接重试');
    expect(noDraftConflict.errorMessage).not.toContain('CONFIG_CONFLICT');
    expect(noDraftConflict.errorMessage).not.toContain('w-2');
    expect(noDraftConflict.technicalDetail).toContain('CONFIG_CONFLICT');
    const conflictedNoDraft = setLayerTreeConflict(noDraftState, 'workspace', noDraftConflict.conflict!);
    expect(
      resolveTreeSaveEtag({
        state: conflictedNoDraft,
        layer: 'workspace',
        currentServerEtag: snapshot.workspace!.etag,
      }),
    ).toBe('w-1');
    const resetBanner = formatAssistantConflictBanner({
      activeSettingsConflict: null,
      activeTreeConflict: conflictedNoDraft.conflicts.workspace ?? null,
      hasTreeDraft: false,
    });
    expect(resetBanner.message).toContain('确认继续重置');
    expect(resetBanner.detail).toContain('If-Match mismatch');

    // Reset reload failure preserves draft and reports error instead of toast success
    const resetReloadFail = await runAssistantLayerReset({
      layerLabel: '工作区',
      targetEtag: 'w-2',
      deleteCall: async () => ({ ok: true }),
      reloadConfig: async () => ({ ok: false, error: { code: 'TIMEOUT', message: 'reload timeout' } }),
      isTreeRevisionCurrent: () => true,
    });
    expect(resetReloadFail.resetSucceeded).toBe(true);
    expect(resetReloadFail.draftCleared).toBe(false);
    expect(resetReloadFail.reloadFailed).toBe(true);
    expect(resetReloadFail.toastMessage).toBeNull();
    expect(resetReloadFail.technicalDetail).toContain('TIMEOUT');

    // Reset workspace back to w-1 for draft-based reset checks
    deleteCalls.length = 0;
    serverLayers.workspace = { etag: 'w-1', nodes: wsNodes };
    snapshot = { ...serverLayers };

    let drafts = setLayerTreeDraft(
      setLayerTreeDraft(createInitialLayerTreeDraftState(), 'global', globalNodes, 'g-1'),
      'workspace',
      [{ id: 'w.draft', kind: 'inline', title: 'W草稿', text: 'draft' }],
      'w-1',
    );
    const wsRev = drafts.revisions.workspace;

    // 1. Conflict during reset must NOT delete remote override, must reload, and must preserve draft
    serverLayers.workspace = { etag: 'w-2', nodes: [{ id: 'w2', kind: 'inline', title: 'W2', text: '新' }] };
    const conflictReset = await runAssistantLayerReset({
      layerLabel: '工作区',
      targetEtag: resolveTreeSaveEtag({
        state: drafts,
        layer: 'workspace',
        currentServerEtag: snapshot.workspace!.etag,
      }),
      hasTreeDraft: true,
      deleteCall: async (etag) => {
        deleteCalls.push({ kind: 'prompt-trees', id: 'assistant', etag, layer: 'workspace' });
        if (serverLayers.workspace?.etag !== etag) {
          return { ok: false, error: { code: 'CONFIG_CONFLICT', message: '覆写已被他人修改' } };
        }
        delete serverLayers.workspace;
        return { ok: true };
      },
      reloadConfig,
      isTreeRevisionCurrent: () => drafts.revisions.workspace === wsRev,
    });
    expect(conflictReset.resetSucceeded).toBe(false);
    expect(conflictReset.draftCleared).toBe(false);
    expect(conflictReset.conflict?.action).toBe('reset');
    expect(conflictReset.conflict?.code).toBe('CONFIG_CONFLICT');
    expect(serverLayers.workspace?.etag).toBe('w-2');
    expect(snapshot.workspace?.etag).toBe('w-2');
    expect(deleteCalls).toEqual([{ kind: 'prompt-trees', id: 'assistant', etag: 'w-1', layer: 'workspace' }]);

    // 2. Confirming reset with refreshed etag deletes only workspace and restores global
    const wsReset = await runAssistantLayerReset({
      layerLabel: '工作区',
      targetEtag: snapshot.workspace!.etag,
      deleteCall: async (etag) => {
        deleteCalls.push({ kind: 'prompt-trees', id: 'assistant', etag, layer: 'workspace' });
        if (serverLayers.workspace?.etag !== etag) {
          return { ok: false, error: { code: 'CONFIG_CONFLICT', message: '冲突' } };
        }
        delete serverLayers.workspace;
        return { ok: true };
      },
      reloadConfig,
      isTreeRevisionCurrent: () => drafts.revisions.workspace === wsRev,
    });
    expect(wsReset.resetSucceeded).toBe(true);
    expect(wsReset.draftCleared).toBe(true);
    expect(wsReset.toastMessage).toBe('已移除「工作区」层覆写');
    drafts = clearLayerTreeDraftIfRevisionMatches(drafts, 'workspace', wsRev);
    expect(drafts.drafts.workspace).toBeUndefined();
    expect(drafts.drafts.global).toEqual(globalNodes);
    expect(serverLayers.global?.etag).toBe('g-1');
    expect(
      resolveLayerBaseNodes({
        editLayer: 'workspace',
        layerOverrideNodes: snapshot.workspace?.nodes,
        globalNodes: snapshot.global?.nodes,
        builtinNodes: snapshot.builtin?.nodes,
        effectiveNodes: snapshot.global?.nodes,
      }),
    ).toEqual(globalNodes);

    // 3. Concurrent edit during reset preserves newer local draft even when server delete succeeds
    const gRev = drafts.revisions.global;
    const globalReset = await runAssistantLayerReset({
      layerLabel: '全局',
      targetEtag: snapshot.global!.etag,
      deleteCall: async (etag) => {
        deleteCalls.push({ kind: 'prompt-trees', id: 'assistant', etag, layer: 'global' });
        delete serverLayers.global;
        // User edits global draft while delete is in flight
        drafts = setLayerTreeDraft(
          drafts,
          'global',
          [{ id: 'g.new', kind: 'inline', title: '新草稿', text: 'new' }],
          'g-1',
        );
        return { ok: true };
      },
      reloadConfig,
      isTreeRevisionCurrent: () => drafts.revisions.global === gRev,
    });
    expect(globalReset.resetSucceeded).toBe(true);
    expect(globalReset.draftCleared).toBe(false);
    expect(drafts.drafts.global?.[0]?.id).toBe('g.new');
    expect(
      resolveLayerBaseNodes({
        editLayer: 'workspace',
        layerOverrideNodes: snapshot.workspace?.nodes,
        globalNodes: snapshot.global?.nodes,
        builtinNodes: snapshot.builtin?.nodes,
        effectiveNodes: snapshot.builtin?.nodes,
      }),
    ).toEqual(builtinNodes);
  });

  it('[WS-A01] guards preview responses against races and disables copy for stale or failed previews', () => {
    const mkPreview = (text: string) => ({
      workTypeId: 'default',
      snapshot: { facets: {}, slots: {} },
      systemPrompt: text,
      totalChars: text.length,
      trace: [],
      sections: [],
      warnings: [],
    });

    const item = { id: 't', title: '本项', kind: 'inline' as const, text: '内容' };
    const group = { id: 'g', title: '分组', kind: 'group' as const, children: [item], autoHeading: true };
    expect(describePromptBody({ ...item, text: '目标 {{context.planBrief}}' }, [], '')).toBe(
      '目标 【工作摘要（Brief）】',
    );
    const section = { nodeId: 't', title: '本项', kind: 'inline' as const, text: '内容', chars: 2 };
    const all = {
      ...mkPreview('完整内容'),
      sections: [section, { ...section, nodeId: 'peer', text: '其他项' }],
    };
    expect(scopePreview(all, [group], item).systemPrompt).toBe('内容');
    expect(scopePreview(all, [group], group).systemPrompt).toBe('## 分组\n\n内容');
    const blocked = scopePreview(
      {
        ...mkPreview('其他项'),
        trace: [{ kind: 'group', id: 'g', title: '分组', status: 'skip', reason: '已关闭', chars: 0 }],
      },
      [group],
      item,
    );
    expect(blocked.systemPrompt).toBe('');
    expect(blocked.trace[0]?.reason).toBe('已关闭');
    const req1 = beginPreviewRequest(createInitialPreviewRequestState());
    const req2 = beginPreviewRequest(req1);
    // Out-of-order response from req1 must be ignored
    const afterStale = resolvePreviewSuccess(req2, req1.seq, mkPreview('旧结果'));
    expect(afterStale.preview).toBeNull();
    expect(canCopyPreview(afterStale)).toBe(false);

    const afterLatest = resolvePreviewSuccess(afterStale, req2.seq, mkPreview('新结果'));
    expect(afterLatest.preview?.systemPrompt).toBe('新结果');
    expect(canCopyPreview(afterLatest)).toBe(true);

    // Debounce invalidation marks preview stale and blocks copying old text
    const invalidated = invalidatePreviewRequest(afterLatest);
    expect(invalidated.stale).toBe(true);
    expect(canCopyPreview(invalidated)).toBe(false);

    // Failure clears stale preview and keeps copy disabled
    const failed = resolvePreviewFailure(invalidated, invalidated.seq, 'ERR: failed');
    expect(failed.preview).toBeNull();
    expect(failed.error).toBe('ERR: failed');
    expect(canCopyPreview(failed)).toBe(false);
  });

  it('[WS-A01] computes wrapped keyboard navigation indices for menus and modal focus trap', () => {
    expect(nextMenuFocusIndex(-1, 4, 'ArrowDown')).toBe(0);
    expect(nextMenuFocusIndex(-1, 4, 'ArrowUp')).toBe(3);
    expect(nextMenuFocusIndex(3, 4, 'ArrowDown')).toBe(0);
    expect(nextMenuFocusIndex(0, 4, 'ArrowUp')).toBe(3);
    expect(nextMenuFocusIndex(2, 4, 'Home')).toBe(0);
    expect(nextMenuFocusIndex(1, 4, 'End')).toBe(3);

    expect(nextTrapFocusIndex(0, 5, true)).toBe(4);
    expect(nextTrapFocusIndex(4, 5, false)).toBe(0);
    expect(nextTrapFocusIndex(2, 5, false)).toBe(-1);
    expect(nextTrapFocusIndex(-1, 5, false)).toBe(0);
    expect(nextTrapFocusIndex(-1, 5, true)).toBe(4);
  });

  it('[WS-A01] renders global asset baseline without mislabeling workspace override content', () => {
    const builtinAsset: ResolvedAssetItem = { ...sampleAsset, layer: 'builtin', content: '内置正文' };
    const wsAsset: ResolvedAssetItem = { ...sampleAsset, layer: 'workspace', content: '工作区正文' };
    const prevLayers = mockStudio.config.assetLayers;
    mockStudio.config = {
      ...mockStudio.config,
      assetLayers: { builtin: [builtinAsset], global: [], workspace: [wsAsset] },
    } as unknown as ConfigSnapshotPublic;
    try {
      const html = renderToStaticMarkup(
        createElement(AssistantPromptNodeEditor, {
          node: {
            id: 'plan.auto-recovery',
            kind: 'asset',
            title: '自动修复规划',
            assetKey: 'orchestrator-auto-recovery',
          },
          promptAssets: [wsAsset],
          promptOptions: [],
          editLayer: 'global',
          hasActiveWorkspace: true,
          persona: '',
          onChangePersona: vi.fn(),
          builtinAssets: [builtinAsset],
          onChangeNode: vi.fn(),
          onAddChild: vi.fn(),
          onAssetSaved: vi.fn(async () => {}),
        }),
      );
      expect(html).toContain('内置正文');
      expect(html).not.toContain('工作区正文');
      expect(html).toContain('当前生效：工作区');
      expect(html).toContain('全局层基线：内置');
    } finally {
      mockStudio.config = {
        ...mockStudio.config,
        assetLayers: prevLayers,
      } as unknown as ConfigSnapshotPublic;
    }
  });

  it('[WS-A01] mounts preview drawer only when opened and warns on unsaved persona edits', () => {
    const closed = renderToStaticMarkup(
      createElement(AssistantPromptPreviewPane, {
        open: false,
        onClose: vi.fn(),
        treeNodes: sampleTree,
        config: mockStudio.config,
        activeWorkspaceId: asWorkspaceId('ws-1'),
      }),
    );
    expect(closed).toBe('');

    const opened = renderToStaticMarkup(
      createElement(AssistantPromptPreviewPane, {
        open: true,
        onClose: vi.fn(),
        treeNodes: sampleTree,
        config: mockStudio.config,
        activeWorkspaceId: asWorkspaceId('ws-1'),
        personaDirty: true,
      }),
    );
    expect(opened).toContain('role="dialog"');
    expect(opened).toContain('完整提示词预览');
    expect(opened).toContain('>规划对话</option>');
    expect(opened).toContain('分段视图');
    expect(opened).toContain('全文原文');
    expect(opened).toContain('复制全文');
    expect(opened).toContain('助理人设有未保存修改，当前预览使用已保存的人设。');
  });
});

it('[WS-A01] 资源名册逐项阅读，正文中的竖线保留', () => {
  const html = renderToStaticMarkup(
    createElement(PreviewText, { text: '- 可派活智能体（Agents）：`a` (甲 | 乙) | `b` (丙)' }),
  );
  expect(html).toContain('<dt>a</dt><dd>甲 | 乙</dd>');
  expect(html).toContain('<dt>b</dt><dd>丙</dd>');
});

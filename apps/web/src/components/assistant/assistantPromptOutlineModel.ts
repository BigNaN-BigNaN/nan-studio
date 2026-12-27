import type {
  AssistantPromptPreview,
  ConfigLayer,
  FacetKey,
  FacetValue,
  PromptContributionNode,
  PromptWhen,
  ResolvedAssetItem,
} from '@nan-studio/protocol';
import {
  ASSISTANT_SLOT_META,
  CONFIG_IF_MATCH_ABSENT,
  findContributionNode,
  tokenizeAgentPrompt,
} from '@nan-studio/protocol';

export type EditableLayer = Exclude<ConfigLayer, 'builtin'>;

export const NODE_KIND_LABELS: Readonly<Record<PromptContributionNode['kind'], string>> = {
  group: '分组',
  persona: '人设',
  asset: '资产',
  slot: '槽位',
  inline: '内联',
};

export const FACET_PRESETS: readonly {
  readonly key: FacetKey;
  readonly label: string;
  readonly values: readonly FacetValue[];
}[] = [
  { key: 'interactionMode', label: '交互模式', values: ['chat', 'plan'] },
  { key: 'gitPlanning', label: '允许 Git 分支操作', values: [true, false] },
  { key: 'managedRecovery', label: '系统自动修复中', values: [true, false] },
  { key: 'hasSelectedNodes', label: '已选中来源节点', values: [true, false] },
  { key: 'isolation', label: '隔离模式', values: ['parallel', 'shared', 'direct'] },
  { key: 'autoMergeToParentBranch', label: '自动合入父分支', values: [true, false] },
  { key: 'lockPolicy', label: '资源锁策略', values: ['strict', 'advisory', 'none'] },
  { key: 'gatePolicy', label: '门禁策略', values: ['required', 'optional', 'none'] },
  { key: 'branchAssist', label: '分支协助', values: ['propose', 'auto', 'off'] },
  { key: 'joinAssist', label: '汇合协助', values: ['propose', 'auto', 'off'] },
  { key: 'topologyEditAssist', label: '节点删改协助', values: ['propose', 'auto', 'off'] },
  { key: 'leaseMounted', label: '活跃工作分支', values: [true, false] },
  { key: 'hasRequiredLocks', label: '已声明资源锁', values: [true, false] },
  { key: 'hasDraftNodes', label: '存在草稿预览', values: [true, false] },
  { key: 'hasWaitNodes', label: '存在等待节点', values: [true, false] },
  { key: 'hasBrief', label: '存在工作摘要', values: [true, false] },
  { key: 'workType', label: '工作类型', values: [] },
  { key: 'engineId', label: '执行引擎', values: [] },
];

const FACET_KEY_LABEL_MAP = new Map<string, string>(FACET_PRESETS.map((p) => [p.key, p.label]));
const SLOT_LABEL_MAP = new Map<string, string>(ASSISTANT_SLOT_META.map((s) => [s.key, s.label]));

const FACET_VALUE_LABELS: Readonly<Record<string, string>> = {
  chat: '普通对话',
  plan: '规划对话',
  parallel: '并行隔离',
  shared: '共享工作区',
  direct: '直接执行',
  strict: '严格',
  advisory: '建议',
  required: '必需',
  optional: '可选',
  none: '无',
  propose: '建议',
  auto: '自动',
  off: '关闭',
  true: '是',
  false: '否',
  null: '空',
};

export function getFacetKeyLabel(key: string): string {
  return FACET_KEY_LABEL_MAP.get(key) ?? key;
}

export function getFacetValueLabel(val: FacetValue): string {
  return FACET_VALUE_LABELS[String(val)] ?? String(val);
}

export function getSlotLabel(slotKey: string): string {
  return SLOT_LABEL_MAP.get(slotKey) ?? slotKey;
}

export function formatWhenSummary(when: PromptWhen | undefined): string {
  const parts: string[] = [];
  if (when?.facets) {
    for (const [key, vals] of Object.entries(when.facets)) {
      if (!vals || vals.length === 0) continue;
      const valueText = vals.map(getFacetValueLabel).join('、');
      parts.push(`${getFacetKeyLabel(key)}为${valueText}`);
    }
  }
  if (when?.hasSlots && when.hasSlots.length > 0) {
    const slotText = when.hasSlots.map(getSlotLabel).join('、');
    parts.push(`需有「${slotText}」`);
  }
  return parts.length > 0 ? parts.join('；') : '始终生效';
}

export interface SiblingPosition {
  readonly parentId: string | null;
  readonly index: number;
  readonly total: number;
}

export function getSiblingPosition(
  nodes: readonly PromptContributionNode[],
  nodeId: string,
  parentId: string | null = null,
): SiblingPosition | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    if (node.id === nodeId) {
      return { parentId, index: i, total: nodes.length };
    }
    if (node.kind === 'group') {
      const hit = getSiblingPosition(node.children, nodeId, node.id);
      if (hit) return hit;
    }
  }
  return null;
}

export interface GroupTargetOption {
  readonly parentId: string | null;
  readonly label: string;
  readonly depth: number;
  readonly childCount: number;
  readonly isCurrentParent: boolean;
}

function containsNodeId(node: PromptContributionNode, targetId: string): boolean {
  if (node.id === targetId) return true;
  if (node.kind !== 'group') return false;
  return node.children.some((c) => containsNodeId(c, targetId));
}

export function collectMovableGroupTargets(
  nodes: readonly PromptContributionNode[],
  nodeId: string,
): readonly GroupTargetOption[] {
  const sourcePos = getSiblingPosition(nodes, nodeId);
  if (!sourcePos) return [];

  const targets: GroupTargetOption[] = [
    {
      parentId: null,
      label: '根层级',
      depth: 0,
      childCount: nodes.length,
      isCurrentParent: sourcePos.parentId === null,
    },
  ];

  const walk = (list: readonly PromptContributionNode[], depth: number) => {
    for (const node of list) {
      if (node.kind !== 'group') continue;
      if (node.id === nodeId || containsNodeId(node, nodeId)) continue;
      targets.push({
        parentId: node.id,
        label: node.title,
        depth,
        childCount: node.children.length,
        isCurrentParent: sourcePos.parentId === node.id,
      });
      walk(node.children, depth + 1);
    }
  };

  walk(nodes, 1);
  return targets;
}

export type DropPosition = 'before' | 'after' | 'inside';

export function computeDropTargetMove(
  nodes: readonly PromptContributionNode[],
  dragId: string,
  targetId: string,
  position: DropPosition,
): { readonly targetParentId: string | null; readonly targetIndex: number } | null {
  if (dragId === targetId) return null;
  const source = getSiblingPosition(nodes, dragId);
  const target = getSiblingPosition(nodes, targetId);
  const sourceNode = findContributionNode(nodes, dragId);
  if (!source || !target || !sourceNode) return null;
  if (containsNodeId(sourceNode, targetId)) return null;

  if (position === 'inside') {
    const targetNode = findContributionNode(nodes, targetId);
    if (targetNode?.kind !== 'group') return null;
    const targetIndex =
      source.parentId === targetId ? Math.max(0, targetNode.children.length - 1) : targetNode.children.length;
    if (source.parentId === targetId && source.index === targetIndex) return null;
    return { targetParentId: targetId, targetIndex };
  }

  let desiredIndex = position === 'before' ? target.index : target.index + 1;
  if (source.parentId === target.parentId && source.index < desiredIndex) {
    desiredIndex -= 1;
  }
  if (source.parentId === target.parentId && source.index === desiredIndex) return null;
  return { targetParentId: target.parentId, targetIndex: desiredIndex };
}

export function hasPersonaNode(nodes: readonly PromptContributionNode[]): boolean {
  for (const node of nodes) {
    if (node.kind === 'persona') return true;
    if (node.kind === 'group' && hasPersonaNode(node.children)) return true;
  }
  return false;
}

export function countTotalNodes(nodes: readonly PromptContributionNode[]): number {
  let count = 0;
  for (const node of nodes) {
    count += 1;
    if (node.kind === 'group') {
      count += countTotalNodes(node.children);
    }
  }
  return count;
}

export function findNodeTitle(nodes: readonly PromptContributionNode[], nodeId: string | null): string {
  if (!nodeId) return '';
  for (const node of nodes) {
    if (node.id === nodeId) return node.title;
    if (node.kind === 'group') {
      const hit = findNodeTitle(node.children, nodeId);
      if (hit) return hit;
    }
  }
  return '';
}

export function createDefaultContributionNode(
  kind: PromptContributionNode['kind'],
  defaultAssetKey: string,
  uniqueSuffix: string,
): PromptContributionNode {
  const id = `custom.${kind}.${uniqueSuffix}`;
  switch (kind) {
    case 'group':
      return { id, kind: 'group', title: '自定义分组', autoHeading: true, headingLevel: 2, children: [] };
    case 'persona':
      return { id, kind: 'persona', title: '助理人设' };
    case 'slot':
      return { id, kind: 'slot', title: '环境名册', slotKey: 'roster' };
    case 'asset':
      return {
        id,
        kind: 'asset',
        title: defaultAssetKey ? `资产：${defaultAssetKey}` : '提示词资产',
        assetKey: defaultAssetKey,
      };
    case 'inline':
      return { id, kind: 'inline', title: '新提示词', text: '' };
  }
}

export function computeCombinedSavePlan(opts: {
  readonly settingsDirty: boolean;
  readonly treeDirty: boolean;
  readonly hasTreeUpgrade: boolean;
}): { readonly saveSettings: boolean; readonly saveTree: boolean } {
  return {
    saveSettings: opts.settingsDirty,
    saveTree: opts.treeDirty || opts.hasTreeUpgrade,
  };
}

export function isConfigConflictError(code: string): boolean {
  return code === 'CONFIG_CONFLICT';
}

export function resolveLayerBaseEtag(overrideEtag: string | undefined): string {
  return overrideEtag ?? CONFIG_IF_MATCH_ABSENT;
}

export interface SettingsConflict {
  readonly code: string;
  readonly detail: string;
  readonly targetEtag: string;
}

export type TreeConflictAction = 'save' | 'reset';

export interface LayerTreeConflict {
  readonly action: TreeConflictAction;
  readonly code: string;
  readonly detail: string;
  readonly targetEtag: string;
}

export interface SettingsDraftMeta {
  readonly dirty: boolean;
  readonly baseEtag: string | null;
  readonly conflict: SettingsConflict | null;
}

export function createInitialSettingsDraftMeta(): SettingsDraftMeta {
  return { dirty: false, baseEtag: null, conflict: null };
}

export function markSettingsDraftDirty(
  meta: SettingsDraftMeta,
  currentServerEtag: string,
): SettingsDraftMeta {
  if (meta.dirty && meta.baseEtag !== null) return meta;
  return { ...meta, dirty: true, baseEtag: meta.baseEtag ?? currentServerEtag };
}

export function clearSettingsDraftMeta(): SettingsDraftMeta {
  return createInitialSettingsDraftMeta();
}

export function setSettingsDraftConflict(
  meta: SettingsDraftMeta,
  conflict: SettingsConflict,
): SettingsDraftMeta {
  return { ...meta, conflict };
}

export function rebaseSettingsDraftForOverwrite(
  meta: SettingsDraftMeta,
  latestEtag: string,
): SettingsDraftMeta {
  return { ...meta, baseEtag: latestEtag, conflict: null };
}

export function resolveSettingsSaveEtag(opts: {
  readonly meta: SettingsDraftMeta;
  readonly currentServerEtag: string;
  readonly overrideEtag?: string | undefined;
}): string {
  if (opts.overrideEtag !== undefined) return opts.overrideEtag;
  return opts.meta.baseEtag ?? opts.currentServerEtag;
}

export interface LayerTreeDraftState {
  readonly drafts: Readonly<Partial<Record<EditableLayer, readonly PromptContributionNode[]>>>;
  readonly baseEtags: Readonly<Partial<Record<EditableLayer, string>>>;
  readonly revisions: Readonly<Record<EditableLayer, number>>;
  readonly conflicts: Readonly<Partial<Record<EditableLayer, LayerTreeConflict>>>;
}

export function createInitialLayerTreeDraftState(): LayerTreeDraftState {
  return { drafts: {}, baseEtags: {}, revisions: { global: 0, workspace: 0 }, conflicts: {} };
}

export function setLayerTreeDraft(
  state: LayerTreeDraftState,
  layer: EditableLayer,
  nodes: readonly PromptContributionNode[],
  baseEtag?: string,
): LayerTreeDraftState {
  const hasBoundBase = layer in state.baseEtags;
  return {
    drafts: { ...state.drafts, [layer]: nodes },
    baseEtags:
      !hasBoundBase && baseEtag !== undefined ? { ...state.baseEtags, [layer]: baseEtag } : state.baseEtags,
    revisions: { ...state.revisions, [layer]: state.revisions[layer] + 1 },
    conflicts: state.conflicts,
  };
}

export function clearLayerTreeDraftIfRevisionMatches(
  state: LayerTreeDraftState,
  layer: EditableLayer,
  expectedRevision: number,
): LayerTreeDraftState {
  if (state.revisions[layer] !== expectedRevision) return state;
  const hasDraft = layer in state.drafts;
  const hasBase = layer in state.baseEtags;
  const hasConflict = layer in state.conflicts;
  if (!hasDraft && !hasBase && !hasConflict) return state;
  const nextDrafts = { ...state.drafts };
  const nextBaseEtags = { ...state.baseEtags };
  const nextConflicts = { ...state.conflicts };
  delete nextDrafts[layer];
  delete nextBaseEtags[layer];
  delete nextConflicts[layer];
  return { ...state, drafts: nextDrafts, baseEtags: nextBaseEtags, conflicts: nextConflicts };
}

export function forceClearLayerTreeDraft(
  state: LayerTreeDraftState,
  layer: EditableLayer,
): LayerTreeDraftState {
  const hasDraft = layer in state.drafts;
  const hasBase = layer in state.baseEtags;
  const hasConflict = layer in state.conflicts;
  if (!hasDraft && !hasBase && !hasConflict) return state;
  const nextDrafts = { ...state.drafts };
  const nextBaseEtags = { ...state.baseEtags };
  const nextConflicts = { ...state.conflicts };
  delete nextDrafts[layer];
  delete nextBaseEtags[layer];
  delete nextConflicts[layer];
  return {
    drafts: nextDrafts,
    baseEtags: nextBaseEtags,
    revisions: { ...state.revisions, [layer]: state.revisions[layer] + 1 },
    conflicts: nextConflicts,
  };
}

export function setLayerTreeConflict(
  state: LayerTreeDraftState,
  layer: EditableLayer,
  conflict: LayerTreeConflict,
): LayerTreeDraftState {
  return { ...state, conflicts: { ...state.conflicts, [layer]: conflict } };
}

export function rebaseLayerTreeDraftForOverwrite(
  state: LayerTreeDraftState,
  layer: EditableLayer,
  latestEtag: string,
): LayerTreeDraftState {
  const nextConflicts = { ...state.conflicts };
  delete nextConflicts[layer];
  return {
    ...state,
    baseEtags: { ...state.baseEtags, [layer]: latestEtag },
    conflicts: nextConflicts,
  };
}

export function resolveTreeSaveEtag(opts: {
  readonly state: LayerTreeDraftState;
  readonly layer: EditableLayer;
  readonly currentServerEtag: string;
  readonly overrideEtag?: string | undefined;
}): string {
  if (opts.overrideEtag !== undefined) return opts.overrideEtag;
  return (
    opts.state.baseEtags[opts.layer] ?? opts.state.conflicts[opts.layer]?.targetEtag ?? opts.currentServerEtag
  );
}

export function resolveLayerBaseNodes(opts: {
  readonly editLayer: EditableLayer;
  readonly layerOverrideNodes: readonly PromptContributionNode[] | undefined;
  readonly globalNodes: readonly PromptContributionNode[] | undefined;
  readonly builtinNodes: readonly PromptContributionNode[] | undefined;
  readonly effectiveNodes: readonly PromptContributionNode[] | undefined;
}): readonly PromptContributionNode[] {
  if (opts.layerOverrideNodes) return opts.layerOverrideNodes;
  if (opts.editLayer === 'workspace' && opts.globalNodes) return opts.globalNodes;
  return opts.builtinNodes ?? opts.effectiveNodes ?? [];
}

export interface AssetDraftEntry {
  readonly name: string;
  readonly desc: string;
  readonly content: string;
  readonly dirty: boolean;
  readonly revision: number;
}

export function assetDraftKeyFor(layer: EditableLayer, assetKey: string): string {
  return `${layer}:${assetKey}`;
}

export function resolvePromptAssetForLayer(opts: {
  readonly editLayer: EditableLayer;
  readonly assetKey: string;
  readonly assetLayers: Readonly<Record<ConfigLayer, readonly ResolvedAssetItem[]>> | undefined;
  readonly builtinAssets?: readonly ResolvedAssetItem[] | undefined;
}): ResolvedAssetItem | null {
  const findIn = (items: readonly ResolvedAssetItem[] | undefined) =>
    items?.find((a) => a.kind === 'prompts' && a.id === opts.assetKey) ?? null;
  if (opts.editLayer === 'workspace') {
    return (
      findIn(opts.assetLayers?.workspace) ??
      findIn(opts.assetLayers?.global) ??
      findIn(opts.builtinAssets ?? opts.assetLayers?.builtin)
    );
  }
  return findIn(opts.assetLayers?.global) ?? findIn(opts.builtinAssets ?? opts.assetLayers?.builtin);
}

export function clearAssetDraftIfRevisionMatches(
  drafts: Readonly<Record<string, AssetDraftEntry>>,
  key: string,
  expectedRevision: number,
): Readonly<Record<string, AssetDraftEntry>> {
  const current = drafts[key];
  if (!current || current.revision !== expectedRevision) return drafts;
  const next = { ...drafts };
  delete next[key];
  return next;
}

export type SaveCallResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export type ReloadCallResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export interface StatusNotice {
  readonly message: string;
  readonly detail: string | null;
}

export function formatAssistantConflictBanner(opts: {
  readonly activeSettingsConflict: SettingsConflict | null;
  readonly activeTreeConflict: LayerTreeConflict | null;
  readonly hasTreeDraft: boolean;
  readonly savedSettings?: boolean;
  readonly savedTree?: boolean;
}): StatusNotice {
  const details: string[] = [];
  if (opts.activeSettingsConflict) {
    details.push(`基础配置（${opts.activeSettingsConflict.code}）：${opts.activeSettingsConflict.detail}`);
  }
  if (opts.activeTreeConflict) {
    const label = opts.activeTreeConflict.action === 'reset' ? '规则覆写重置' : '规则树保存';
    details.push(`${label}（${opts.activeTreeConflict.code}）：${opts.activeTreeConflict.detail}`);
  }
  const detail = details.length > 0 ? details.join('\n') : null;

  if (opts.activeTreeConflict?.action === 'reset') {
    const message = opts.hasTreeDraft
      ? '该层规则覆写已被其他人修改，你的草稿已保留。为避免误删他人改动，已禁止直接重试。请选择重新加载或确认继续重置。'
      : '该层规则覆写已被其他人修改。为避免误删他人改动，已禁止直接重试。请选择重新加载或确认继续重置。';
    return { message, detail };
  }

  const savedPrefix = opts.savedSettings ? '基础配置已保存。' : opts.savedTree ? '规则树已保存。' : '';
  let subject = '配置';
  if (opts.activeSettingsConflict && opts.activeTreeConflict) {
    subject = '基础配置和规则树均';
  } else if (opts.activeSettingsConflict) {
    subject = '基础配置';
  } else if (opts.activeTreeConflict) {
    subject = '规则树';
  }
  return {
    message: `${savedPrefix}${subject}已被其他人修改，你的草稿已保留。请选择重新加载或确认覆盖。`,
    detail,
  };
}

export interface AssistantSaveOutcome {
  readonly settingsCleared: boolean;
  readonly treeCleared: boolean;
  readonly settingsConflict: SettingsConflict | null;
  readonly treeConflict: LayerTreeConflict | null;
  readonly savedParts: readonly string[];
  readonly errorMessage: string | null;
  readonly technicalDetail: string | null;
  readonly toastMessage: string | null;
  readonly reloadFailed: boolean;
}

export async function runAssistantCombinedSave(opts: {
  readonly saveSettings: boolean;
  readonly saveTree: boolean;
  readonly layerLabel: string;
  readonly settingsTargetEtag?: string;
  readonly treeTargetEtag?: string;
  readonly saveSettingsCall: () => Promise<SaveCallResult>;
  readonly saveTreeCall: () => Promise<SaveCallResult>;
  readonly reloadConfig: () => Promise<ReloadCallResult>;
  readonly isSettingsRevisionCurrent: () => boolean;
  readonly isTreeRevisionCurrent: () => boolean;
}): Promise<AssistantSaveOutcome> {
  const savedParts: string[] = [];
  const technicalDetails: string[] = [];
  const failedLabels: string[] = [];
  let settingsSaved = false;
  let treeSaved = false;
  let settingsCleared = false;
  let treeCleared = false;
  let settingsConflict: SettingsConflict | null = null;
  let treeConflict: LayerTreeConflict | null = null;

  if (opts.saveSettings) {
    const res = await opts.saveSettingsCall();
    if (!res.ok) {
      failedLabels.push('基础配置');
      technicalDetails.push(`基础配置（${res.error.code}）：${res.error.message}`);
      if (isConfigConflictError(res.error.code)) {
        settingsConflict = {
          code: res.error.code,
          detail: res.error.message,
          targetEtag: opts.settingsTargetEtag ?? '',
        };
      }
    } else {
      settingsSaved = true;
      settingsCleared = opts.isSettingsRevisionCurrent();
      savedParts.push('基础配置');
    }
  }

  if (opts.saveTree) {
    const res = await opts.saveTreeCall();
    if (!res.ok) {
      failedLabels.push('规则树');
      technicalDetails.push(`规则树保存（${res.error.code}）：${res.error.message}`);
      if (isConfigConflictError(res.error.code)) {
        treeConflict = {
          action: 'save',
          code: res.error.code,
          detail: res.error.message,
          targetEtag: opts.treeTargetEtag ?? '',
        };
      }
    } else {
      treeSaved = true;
      treeCleared = opts.isTreeRevisionCurrent();
      savedParts.push(`${opts.layerLabel}层规则`);
    }
  }

  const hasConflict = settingsConflict !== null || treeConflict !== null;
  let reloadFailed = false;
  if (savedParts.length > 0 || hasConflict) {
    const reloadRes = await opts.reloadConfig();
    if (!reloadRes.ok) {
      reloadFailed = true;
      technicalDetails.push(`重新加载配置（${reloadRes.error.code}）：${reloadRes.error.message}`);
    }
  }

  if (hasConflict) {
    const banner = formatAssistantConflictBanner({
      activeSettingsConflict: settingsConflict,
      activeTreeConflict: treeConflict,
      hasTreeDraft: opts.saveTree,
      savedSettings: settingsSaved,
      savedTree: treeSaved,
    });
    const message = reloadFailed
      ? `${banner.message} 最新版本暂未刷新成功，请重试重新加载。`
      : banner.message;
    return {
      settingsCleared,
      treeCleared,
      settingsConflict,
      treeConflict,
      savedParts,
      errorMessage: message,
      technicalDetail: technicalDetails.length > 0 ? technicalDetails.join('\n') : banner.detail,
      toastMessage: null,
      reloadFailed,
    };
  }

  if (failedLabels.length > 0) {
    const savedPrefix = savedParts.length > 0 ? `${savedParts.join('、')}已保存。` : '';
    const reloadSuffix = reloadFailed ? ' 最新配置暂未刷新成功。' : '';
    return {
      settingsCleared,
      treeCleared,
      settingsConflict: null,
      treeConflict: null,
      savedParts,
      errorMessage: `${savedPrefix}${failedLabels.join('、')}保存失败，未保存草稿已保留，请重试。${reloadSuffix}`,
      technicalDetail: technicalDetails.join('\n'),
      toastMessage: null,
      reloadFailed,
    };
  }

  if (reloadFailed) {
    return {
      settingsCleared,
      treeCleared,
      settingsConflict: null,
      treeConflict: null,
      savedParts,
      errorMessage: `已保存${savedParts.join('与')}，但重新加载最新配置失败，请刷新后再继续编辑。`,
      technicalDetail: technicalDetails.join('\n'),
      toastMessage: null,
      reloadFailed: true,
    };
  }

  return {
    settingsCleared,
    treeCleared,
    settingsConflict: null,
    treeConflict: null,
    savedParts,
    errorMessage: null,
    technicalDetail: null,
    toastMessage: savedParts.length > 0 ? `已保存${savedParts.join('与')}` : null,
    reloadFailed: false,
  };
}

export interface AssistantLayerResetOutcome {
  readonly resetSucceeded: boolean;
  readonly draftCleared: boolean;
  readonly conflict: LayerTreeConflict | null;
  readonly errorMessage: string | null;
  readonly technicalDetail: string | null;
  readonly toastMessage: string | null;
  readonly reloadFailed: boolean;
}

export async function runAssistantLayerReset(opts: {
  readonly layerLabel: string;
  readonly targetEtag: string;
  readonly hasTreeDraft?: boolean;
  readonly deleteCall: (etag: string) => Promise<SaveCallResult>;
  readonly reloadConfig: () => Promise<ReloadCallResult>;
  readonly isTreeRevisionCurrent: () => boolean;
}): Promise<AssistantLayerResetOutcome> {
  const res = await opts.deleteCall(opts.targetEtag);
  if (!res.ok) {
    const isConflict = isConfigConflictError(res.error.code);
    const technicalDetails = [`规则覆写重置（${res.error.code}）：${res.error.message}`];
    let reloadFailed = false;
    if (isConflict) {
      const reloadRes = await opts.reloadConfig();
      if (!reloadRes.ok) {
        reloadFailed = true;
        technicalDetails.push(`重新加载配置（${reloadRes.error.code}）：${reloadRes.error.message}`);
      }
      const conflict: LayerTreeConflict = {
        action: 'reset',
        code: res.error.code,
        detail: res.error.message,
        targetEtag: opts.targetEtag,
      };
      const banner = formatAssistantConflictBanner({
        activeSettingsConflict: null,
        activeTreeConflict: conflict,
        hasTreeDraft: Boolean(opts.hasTreeDraft),
      });
      return {
        resetSucceeded: false,
        draftCleared: false,
        conflict,
        errorMessage: reloadFailed
          ? `${banner.message} 最新版本暂未刷新成功，请重试重新加载。`
          : banner.message,
        technicalDetail: technicalDetails.join('\n'),
        toastMessage: null,
        reloadFailed,
      };
    }
    return {
      resetSucceeded: false,
      draftCleared: false,
      conflict: null,
      errorMessage: '重置规则覆写失败，请重试。',
      technicalDetail: technicalDetails.join('\n'),
      toastMessage: null,
      reloadFailed: false,
    };
  }
  const reloadRes = await opts.reloadConfig();
  if (!reloadRes.ok) {
    return {
      resetSucceeded: true,
      draftCleared: false,
      conflict: null,
      errorMessage: `已移除「${opts.layerLabel}」层覆写，但重新加载最新配置失败，请重试加载。`,
      technicalDetail: `重新加载配置（${reloadRes.error.code}）：${reloadRes.error.message}`,
      toastMessage: null,
      reloadFailed: true,
    };
  }
  const draftCleared = opts.isTreeRevisionCurrent();
  return {
    resetSucceeded: true,
    draftCleared,
    conflict: null,
    errorMessage: null,
    technicalDetail: null,
    toastMessage: `已移除「${opts.layerLabel}」层覆写`,
    reloadFailed: false,
  };
}

export interface AssistantConflictReloadOutcome {
  readonly reloaded: boolean;
  readonly clearedSettings: boolean;
  readonly clearedTree: boolean;
  readonly errorMessage: string | null;
  readonly technicalDetail: string | null;
  readonly toastMessage: string | null;
}

export async function runAssistantConflictReload(opts: {
  readonly hasSettingsConflict: boolean;
  readonly hasTreeConflict: boolean;
  readonly reloadConfig: () => Promise<ReloadCallResult>;
}): Promise<AssistantConflictReloadOutcome> {
  const res = await opts.reloadConfig();
  if (!res.ok) {
    return {
      reloaded: false,
      clearedSettings: false,
      clearedTree: false,
      errorMessage: '重新加载最新配置失败，当前草稿与冲突状态已保留。请检查连接后重试。',
      technicalDetail: `重新加载配置（${res.error.code}）：${res.error.message}`,
      toastMessage: null,
    };
  }
  return {
    reloaded: true,
    clearedSettings: opts.hasSettingsConflict,
    clearedTree: opts.hasTreeConflict,
    errorMessage: null,
    technicalDetail: null,
    toastMessage: '已重新加载最新配置',
  };
}

export interface PreviewRequestState {
  readonly seq: number;
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly preview: AssistantPromptPreview | null;
  readonly error: string | null;
  readonly stale: boolean;
}

export function createInitialPreviewRequestState(): PreviewRequestState {
  return { seq: 0, status: 'idle', preview: null, error: null, stale: false };
}

export function beginPreviewRequest(state: PreviewRequestState): PreviewRequestState {
  return {
    ...state,
    seq: state.seq + 1,
    status: 'loading',
    error: null,
    stale: state.preview !== null,
  };
}

export function invalidatePreviewRequest(state: PreviewRequestState): PreviewRequestState {
  return {
    ...state,
    seq: state.seq + 1,
    status: 'loading',
    error: null,
    stale: state.preview !== null,
  };
}

export function resolvePreviewSuccess(
  state: PreviewRequestState,
  seq: number,
  preview: AssistantPromptPreview,
): PreviewRequestState {
  if (seq !== state.seq) return state;
  return { seq, status: 'ready', preview, error: null, stale: false };
}

export function resolvePreviewFailure(
  state: PreviewRequestState,
  seq: number,
  error: string,
): PreviewRequestState {
  if (seq !== state.seq) return state;
  return { seq, status: 'error', preview: null, error, stale: true };
}

export function canCopyPreview(state: PreviewRequestState): boolean {
  return state.status === 'ready' && !state.stale && !state.error && Boolean(state.preview?.systemPrompt);
}

export function nextMenuFocusIndex(
  currentIndex: number,
  count: number,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
): number {
  if (count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (currentIndex < 0 || currentIndex >= count) {
    return key === 'ArrowDown' ? 0 : count - 1;
  }
  return key === 'ArrowDown' ? (currentIndex + 1) % count : (currentIndex - 1 + count) % count;
}

export function nextTrapFocusIndex(currentIndex: number, count: number, shiftKey: boolean): number {
  if (count <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= count) {
    return shiftKey ? count - 1 : 0;
  }
  if (shiftKey && currentIndex === 0) return count - 1;
  if (!shiftKey && currentIndex === count - 1) return 0;
  return -1;
}

export function promptParents(
  nodes: readonly PromptContributionNode[],
  id: string,
): PromptContributionNode[] {
  for (const n of nodes) {
    if (n.kind !== 'group') continue;
    if (n.children.some((c) => c.id === id)) return [n];
    const nested = promptParents(n.children, id);
    if (nested.length) return [n, ...nested];
  }
  return [];
}

export function scopePreview(
  preview: AssistantPromptPreview,
  nodes: readonly PromptContributionNode[],
  target: PromptContributionNode,
) {
  const parents = promptParents(nodes, target.id);
  const ids = new Set<string>();
  function collect(n: PromptContributionNode) {
    ids.add(n.id);
    if (n.kind === 'group') n.children.forEach(collect);
  }
  collect(target);
  const sections = (preview.sections ?? []).filter((s) => ids.has(s.nodeId));
  const trace = preview.trace.filter(
    (t) => ids.has(t.id) || parents.some((p) => p.id === t.id && t.status === 'skip'),
  );
  function render(n: PromptContributionNode, depth: number): string {
    if (n.kind !== 'group') return sections.find((s) => s.nodeId === n.id)?.text ?? '';
    const body = n.children
      .map((c) => render(c, depth + 1))
      .filter(Boolean)
      .join('\n\n');
    return body && n.autoHeading
      ? `${'#'.repeat(n.headingLevel ?? Math.min(4, depth + 2))} ${n.title}\n\n${body}`
      : body;
  }
  const systemPrompt = render(target, parents.length);
  return {
    ...preview,
    trace,
    sections,
    systemPrompt,
    totalChars: systemPrompt.length,
    estimatedTokens: Math.ceil(systemPrompt.length / 3.5),
    warnings: (preview.warnings ?? []).filter((w) => w.nodeId && ids.has(w.nodeId)),
  };
}

export function describePromptBody(
  node: PromptContributionNode,
  assets: readonly ResolvedAssetItem[],
  persona: string,
): string {
  const assetName = (id: string) =>
    String(assets.find((a) => a.kind === 'prompts' && a.id === id)?.meta?.['name'] ?? id);
  switch (node.kind) {
    case 'group':
      return node.children.map((c) => `${c.title}\n${describePromptBody(c, assets, persona)}`).join('\n\n');
    case 'slot':
      return [node.prefix, `【${getSlotLabel(node.slotKey)}】`].filter(Boolean).join('\n');
    case 'asset':
      return `【${assetName(node.assetKey)}】`;
    default:
      return tokenizeAgentPrompt(node.kind === 'inline' ? node.text : persona, 'assistant')
        .map((t) => {
          if (t.kind === 'text') return t.text;
          if (t.kind === 'var')
            return t.varKey.startsWith('context.') ? `【${getSlotLabel(t.varKey.slice(8))}】` : t.raw;
          return `【${[assetName(t.ref), ...t.args].join(' · ')}】`;
        })
        .join('');
  }
}

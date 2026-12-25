import type {
  ConfigLayer,
  FacetValue,
  PromptAssetLike,
  PromptContributionNode,
  PromptWhen,
  ResolvedAssetItem,
} from '@nan-studio/protocol';
import { ASSISTANT_SLOT_META } from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import {
  getAssetDescription,
  getAssetTitle,
  LAYER_SHORT,
  serializePromptMarkdown,
} from '../assets/assetFormatters.js';
import { PromptCapsuleEditor, type PromptCapsuleEditorHandle } from '../assets/PromptCapsuleEditor.js';
import { PromptInsertModal } from '../assets/PromptInsertModal.js';
import {
  type AssetDraftEntry,
  assetDraftKeyFor,
  clearAssetDraftIfRevisionMatches,
  FACET_PRESETS,
  formatWhenSummary,
  getFacetKeyLabel,
  NODE_KIND_LABELS,
  resolvePromptAssetForLayer,
} from './assistantPromptOutlineModel.js';

export interface AssistantPromptNodeEditorProps {
  readonly node: PromptContributionNode | null;
  readonly promptAssets: readonly ResolvedAssetItem[];
  readonly promptOptions: readonly PromptAssetLike[];
  readonly editLayer: Exclude<ConfigLayer, 'builtin'>;
  readonly hasActiveWorkspace: boolean;
  readonly workspaceTitle?: string;
  readonly persona: string;
  readonly onChangePersona: (nextPersona: string) => void;
  readonly builtinNode?: PromptContributionNode | null;
  readonly builtinAssets?: readonly ResolvedAssetItem[];
  readonly disabled?: boolean;
  readonly onChangeNode: (
    nodeId: string,
    updater: (cur: PromptContributionNode) => PromptContributionNode,
  ) => void;
  readonly onAddChild: (parentId: string, kind: PromptContributionNode['kind']) => void;
  readonly onRestoreBuiltinNode?: () => void;
  readonly onAssetSaved: () => Promise<void>;
}

function parseFacetValuesText(raw: string): readonly FacetValue[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((t): FacetValue => {
      if (t === 'true') return true;
      if (t === 'false') return false;
      if (t === 'null') return null;
      if (!Number.isNaN(Number(t))) return Number(t);
      return t;
    });
}

function formatFacetValuesText(vals: readonly FacetValue[]): string {
  return vals.map((v) => String(v)).join(', ');
}

export function AssistantPromptNodeEditor({
  node,
  promptAssets,
  promptOptions,
  editLayer,
  hasActiveWorkspace,
  workspaceTitle,
  persona,
  onChangePersona,
  builtinNode = null,
  builtinAssets,
  disabled = false,
  onChangeNode,
  onAddChild,
  onRestoreBuiltinNode,
  onAssetSaved,
}: AssistantPromptNodeEditorProps) {
  const { client, config } = useStudio();
  const inlineEditorRef = useRef<PromptCapsuleEditorHandle | null>(null);
  const personaEditorRef = useRef<PromptCapsuleEditorHandle | null>(null);

  const [newFacetKey, setNewFacetKey] = useState<string>('isolation');
  const [newFacetVals, setNewFacetVals] = useState<string>('parallel');
  const [insertTarget, setInsertTarget] = useState<'inline' | 'persona' | null>(null);

  const selectedAsset = useMemo(
    () => (node?.kind === 'asset' ? (promptAssets.find((a) => a.id === node.assetKey) ?? null) : null),
    [node, promptAssets],
  );
  const assetKey = node?.kind === 'asset' ? node.assetKey : '';
  const selectedAssetOverrideEntry = useMemo(() => {
    if (!assetKey) return null;
    const layerItems = config?.assetLayers?.[editLayer] ?? [];
    return layerItems.find((a) => a.kind === 'prompts' && a.id === assetKey) ?? null;
  }, [config?.assetLayers, editLayer, assetKey]);
  const layerBaseAsset = useMemo(() => {
    if (!assetKey) return null;
    return resolvePromptAssetForLayer({
      editLayer,
      assetKey,
      assetLayers: config?.assetLayers,
      builtinAssets,
    });
  }, [assetKey, builtinAssets, config?.assetLayers, editLayer]);

  const assetDraftKey = assetKey ? assetDraftKeyFor(editLayer, assetKey) : '';
  const [assetDrafts, setAssetDrafts] = useState<Readonly<Record<string, AssetDraftEntry>>>({});
  const assetDraftRevisionsRef = useRef<Record<string, number>>({});
  const [assetSaveState, setAssetSaveState] = useState<{
    readonly saving: boolean;
    readonly feedback: string | null;
    readonly error: string | null;
  }>({ saving: false, feedback: null, error: null });

  const baseAssetDraft = useMemo(
    () =>
      layerBaseAsset
        ? {
            name: getAssetTitle(layerBaseAsset),
            desc: getAssetDescription(layerBaseAsset),
            content: layerBaseAsset.content,
          }
        : { name: node?.kind === 'asset' ? node.title : '', desc: '', content: '' },
    [layerBaseAsset, node?.kind, node?.title],
  );
  const currentAssetDraftEntry = assetDraftKey ? assetDrafts[assetDraftKey] : undefined;
  const assetDraft = currentAssetDraftEntry ?? baseAssetDraft;
  const assetDirty = Boolean(currentAssetDraftEntry?.dirty);

  const updateAssetDraft = (patch: Partial<Pick<AssetDraftEntry, 'name' | 'desc' | 'content'>>) => {
    if (!assetDraftKey) return;
    const nextRev = (assetDraftRevisionsRef.current[assetDraftKey] ?? 0) + 1;
    assetDraftRevisionsRef.current[assetDraftKey] = nextRev;
    setAssetDrafts((prev) => {
      const seed = prev[assetDraftKey] ?? {
        name: baseAssetDraft.name,
        desc: baseAssetDraft.desc,
        content: baseAssetDraft.content,
        dirty: false,
        revision: 0,
      };
      return {
        ...prev,
        [assetDraftKey]: {
          ...seed,
          ...patch,
          dirty: true,
          revision: nextRev,
        },
      };
    });
  };

  useEffect(() => {
    void assetDraftKey;
    setAssetSaveState({ saving: false, feedback: null, error: null });
  }, [assetDraftKey]);

  if (!node) {
    return (
      <div className="assistant-detail-empty" data-testid="assistant-node-editor-empty">
        <strong>未选择功能项</strong>
        <p className="muted" style={{ margin: '6px 0 0', fontSize: 12.5 }}>
          从左侧功能大纲选择一项开始编辑，或点击「+ 新增」创建规则、分组与动态槽位。
        </p>
      </div>
    );
  }

  const updateCommon = (patch: {
    readonly title?: string;
    readonly enabled?: boolean;
    readonly autoHeading?: boolean;
    readonly headingLevel?: 1 | 2 | 3 | 4 | undefined;
    readonly when?: PromptWhen | undefined;
  }) => {
    onChangeNode(node.id, (cur) => {
      const nextBase = {
        ...cur,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.autoHeading !== undefined ? { autoHeading: patch.autoHeading } : {}),
      };
      const result = { ...nextBase } as Record<string, unknown>;
      if ('headingLevel' in patch) {
        if (patch.headingLevel === undefined) delete result['headingLevel'];
        else result['headingLevel'] = patch.headingLevel;
      }
      if ('when' in patch) {
        if (patch.when === undefined || (!patch.when.facets && !patch.when.hasSlots)) {
          delete result['when'];
        } else {
          result['when'] = patch.when;
        }
      }
      return result as unknown as PromptContributionNode;
    });
  };

  const facetEntries = Object.entries(node.when?.facets ?? {}) as [string, readonly FacetValue[]][];
  const activeHasSlots = node.when?.hasSlots ?? [];
  const whenSummary = formatWhenSummary(node.when);

  const updateWhenFacets = (nextFacets: Record<string, readonly FacetValue[]>) => {
    const cleaned = Object.fromEntries(Object.entries(nextFacets).filter(([, vals]) => vals.length > 0));
    const hasF = Object.keys(cleaned).length > 0;
    const hasS = activeHasSlots.length > 0;
    if (!hasF && !hasS) {
      updateCommon({ when: undefined });
      return;
    }
    updateCommon({
      when: {
        ...(hasF ? { facets: cleaned } : {}),
        ...(hasS ? { hasSlots: activeHasSlots } : {}),
      },
    });
  };

  const toggleHasSlot = (slotKey: string) => {
    const nextSlots = activeHasSlots.includes(slotKey)
      ? activeHasSlots.filter((s) => s !== slotKey)
      : [...activeHasSlots, slotKey];
    const hasF = facetEntries.length > 0;
    const hasS = nextSlots.length > 0;
    if (!hasF && !hasS) {
      updateCommon({ when: undefined });
      return;
    }
    updateCommon({
      when: {
        ...(hasF ? { facets: node.when?.facets ?? {} } : {}),
        ...(hasS ? { hasSlots: nextSlots } : {}),
      },
    });
  };

  const handleSaveAssetOverride = async () => {
    if (node.kind !== 'asset' || !node.assetKey.trim()) return;
    if (editLayer === 'workspace' && !hasActiveWorkspace) {
      setAssetSaveState({
        saving: false,
        feedback: null,
        error: '当前没有激活工作区，无法写入工作区层提示词资产',
      });
      return;
    }
    const targetLayer = editLayer;
    const targetKey = node.assetKey.trim();
    const targetDraftKey = assetDraftKeyFor(targetLayer, targetKey);
    const capturedRevision = assetDraftRevisionsRef.current[targetDraftKey] ?? 0;
    setAssetSaveState({ saving: true, feedback: null, error: null });
    try {
      const md = serializePromptMarkdown({
        name: assetDraft.name.trim() || targetKey,
        ...(assetDraft.desc.trim() ? { description: assetDraft.desc.trim() } : {}),
        content: assetDraft.content,
      });
      const res = await client.putConfig(
        'assets',
        `prompts/${targetKey}`,
        md,
        selectedAssetOverrideEntry?.etag ?? '*',
        targetLayer,
      );
      if (!res.ok) {
        setAssetSaveState({
          saving: false,
          feedback: null,
          error: `保存提示词资产失败：${res.error.message}`,
        });
        return;
      }
      setAssetDrafts((prev) => clearAssetDraftIfRevisionMatches(prev, targetDraftKey, capturedRevision));
      await onAssetSaved();
      setAssetSaveState({
        saving: false,
        feedback: `已保存到「${LAYER_SHORT[targetLayer]}」层`,
        error: null,
      });
    } catch (err) {
      setAssetSaveState({
        saving: false,
        feedback: null,
        error: `保存失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const handleResetAssetOverride = async () => {
    if (node.kind !== 'asset' || !selectedAssetOverrideEntry) return;
    const targetLayer = editLayer;
    const targetKey = node.assetKey;
    const targetDraftKey = assetDraftKeyFor(targetLayer, targetKey);
    const capturedRevision = assetDraftRevisionsRef.current[targetDraftKey] ?? 0;
    setAssetSaveState({ saving: true, feedback: null, error: null });
    try {
      const res = await client.deleteConfig(
        'assets',
        `prompts/${targetKey}`,
        selectedAssetOverrideEntry.etag ?? selectedAssetOverrideEntry.sha256,
        targetLayer,
      );
      if (!res.ok) {
        setAssetSaveState({
          saving: false,
          feedback: null,
          error: `恢复默认失败：${res.error.message}`,
        });
        return;
      }
      setAssetDrafts((prev) => clearAssetDraftIfRevisionMatches(prev, targetDraftKey, capturedRevision));
      await onAssetSaved();
      setAssetSaveState({
        saving: false,
        feedback: `已移除「${LAYER_SHORT[targetLayer]}」层覆写`,
        error: null,
      });
    } catch (err) {
      setAssetSaveState({
        saving: false,
        feedback: null,
        error: `恢复默认失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const renderAssetSelector = () =>
    node.kind === 'asset' ? (
      <label className="col" style={{ gap: 4 }}>
        <span className="muted" style={{ fontSize: 12 }}>
          引用提示词资产
        </span>
        <select
          data-testid="assistant-node-assetkey-select"
          value={node.assetKey}
          disabled={disabled}
          onChange={(e) => {
            const key = e.target.value;
            onChangeNode(node.id, (cur) => (cur.kind === 'asset' ? { ...cur, assetKey: key } : cur));
          }}
        >
          <option value="">（请选择提示词资产）</option>
          {promptAssets.map((a) => (
            <option key={a.id} value={a.id}>
              {getAssetTitle(a)}（{LAYER_SHORT[a.layer]} · {a.id}）
            </option>
          ))}
          {node.assetKey && !promptAssets.some((a) => a.id === node.assetKey) && (
            <option value={node.assetKey}>{node.assetKey}（已失效）</option>
          )}
        </select>
      </label>
    ) : null;

  const missingAssetRef = node.kind === 'asset' && (!node.assetKey || !selectedAsset);

  return (
    <section
      className="assistant-detail-panel"
      id="assistant-node-editor"
      tabIndex={-1}
      aria-label="功能详情"
      data-testid="assistant-node-editor"
    >
      {/* Title & Enable toggle */}
      <div className="assistant-detail-head">
        <label className="col" style={{ gap: 4, flex: 1, minWidth: 160 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            标题
          </span>
          <input
            data-testid="assistant-node-title-input"
            value={node.title}
            disabled={disabled}
            onChange={(e) => updateCommon({ title: e.target.value })}
          />
        </label>
        <label className="assistant-detail-toggle">
          <input
            type="checkbox"
            data-testid="assistant-node-enabled-checkbox"
            checked={node.enabled !== false}
            disabled={disabled}
            onChange={(e) => updateCommon({ enabled: e.target.checked })}
          />
          <span>{node.enabled !== false ? '已启用' : '已停用'}</span>
        </label>
      </div>

      {/* Primary body by kind */}
      {node.kind === 'group' && (
        <div className="assistant-detail-body col" style={{ gap: 10 }}>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            此分组包含 {node.children.length} 项。仅当分组内至少有一项生效时，才会参与拼装。
          </p>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button type="button" disabled={disabled} onClick={() => onAddChild(node.id, 'asset')}>
              + 规则资产
            </button>
            <button type="button" disabled={disabled} onClick={() => onAddChild(node.id, 'inline')}>
              + 内联提示词
            </button>
            <button type="button" disabled={disabled} onClick={() => onAddChild(node.id, 'slot')}>
              + 动态槽位
            </button>
            <button type="button" disabled={disabled} onClick={() => onAddChild(node.id, 'group')}>
              + 子分组
            </button>
          </div>
        </div>
      )}

      {node.kind === 'persona' && (
        <div className="assistant-detail-body col" style={{ gap: 8 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              助理人设正文（留空使用内置默认人设，随顶部「保存」写入基础配置）
            </span>
            <button type="button" disabled={disabled} onClick={() => setInsertTarget('persona')}>
              + 插入引用
            </button>
          </div>
          <div inert={disabled} style={disabled ? { opacity: 0.65 } : undefined}>
            <PromptCapsuleEditor
              ref={personaEditorRef}
              mode="agent"
              testId="assistant-persona-editor"
              value={persona}
              onChange={onChangePersona}
              promptOptions={promptOptions}
              {...(workspaceTitle ? { workspaceTitle } : {})}
              placeholder="留空即使用内置默认人设（负责工作规划图编排与分支指派）..."
              minHeight={220}
            />
          </div>
        </div>
      )}

      {node.kind === 'slot' && (
        <div className="assistant-detail-body col" style={{ gap: 10 }}>
          <label className="col" style={{ gap: 4 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              动态上下文内容
            </span>
            <select
              data-testid="assistant-node-slotkey-select"
              value={node.slotKey}
              disabled={disabled}
              onChange={(e) => {
                const nextKey = e.target.value;
                const meta = ASSISTANT_SLOT_META.find((m) => m.key === nextKey);
                onChangeNode(node.id, (cur) =>
                  cur.kind === 'slot'
                    ? {
                        ...cur,
                        slotKey: nextKey,
                        ...(meta?.defaultPrefix && !cur.prefix ? { prefix: meta.defaultPrefix } : {}),
                      }
                    : cur,
                );
              }}
            >
              {ASSISTANT_SLOT_META.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
              {!ASSISTANT_SLOT_META.some((m) => m.key === node.slotKey) && (
                <option value={node.slotKey}>{node.slotKey}</option>
              )}
            </select>
          </label>
          <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
            {ASSISTANT_SLOT_META.find((m) => m.key === node.slotKey)?.description ?? '自定义运行时上下文槽位'}
          </p>
          <label className="col" style={{ gap: 4 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              前置引导语（可选）
            </span>
            <input
              data-testid="assistant-node-slotprefix-input"
              placeholder="例如：## 当前环境名册"
              value={node.prefix ?? ''}
              disabled={disabled}
              onChange={(e) => {
                const val = e.target.value;
                onChangeNode(node.id, (cur) => {
                  if (cur.kind !== 'slot') return cur;
                  if (!val) {
                    const rest = { ...cur } as Record<string, unknown>;
                    delete rest['prefix'];
                    return rest as unknown as PromptContributionNode;
                  }
                  return { ...cur, prefix: val };
                });
              }}
            />
          </label>
        </div>
      )}

      {node.kind === 'inline' && (
        <div className="assistant-detail-body col" style={{ gap: 8 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              提示词正文（支持插入提示词引用）
            </span>
            <button type="button" disabled={disabled} onClick={() => setInsertTarget('inline')}>
              + 插入引用
            </button>
          </div>
          <div inert={disabled} style={disabled ? { opacity: 0.65 } : undefined}>
            <PromptCapsuleEditor
              ref={inlineEditorRef}
              mode="agent"
              testId="assistant-node-inline-editor"
              value={node.text}
              onChange={(nextText) =>
                onChangeNode(node.id, (cur) => (cur.kind === 'inline' ? { ...cur, text: nextText } : cur))
              }
              promptOptions={promptOptions}
              {...(workspaceTitle ? { workspaceTitle } : {})}
              placeholder="输入提示词正文或插入引用..."
              minHeight={220}
            />
          </div>
        </div>
      )}

      {node.kind === 'asset' && (
        <div className="assistant-detail-body col" style={{ gap: 10 }}>
          {missingAssetRef && (
            <div className="col" style={{ gap: 8 }}>
              <div className="notice-banner ask">
                {node.assetKey
                  ? `引用的提示词「${node.assetKey}」不存在，可更换引用或在下方填写正文保存到${LAYER_SHORT[editLayer]}层新建。`
                  : '尚未绑定提示词资产，请选择现有资产。'}
              </div>
              {renderAssetSelector()}
            </div>
          )}

          {node.assetKey && (
            <>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  提示词正文
                  {layerBaseAsset
                    ? `（${LAYER_SHORT[editLayer]}层基线：${LAYER_SHORT[layerBaseAsset.layer]}）`
                    : ''}
                  {selectedAsset && selectedAsset.layer !== layerBaseAsset?.layer
                    ? ` · 当前生效：${LAYER_SHORT[selectedAsset.layer]}`
                    : ''}
                </span>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {assetDirty ? '有未保存正文 · ' : ''}独立保存到{LAYER_SHORT[editLayer]}层资产
                </span>
              </div>
              <textarea
                rows={11}
                data-testid="assistant-node-asset-content"
                className="assistant-detail-textarea"
                value={assetDraft.content}
                disabled={disabled || assetSaveState.saving}
                onChange={(e) => updateAssetDraft({ content: e.target.value })}
              />
              {assetSaveState.error && <div className="notice-banner red">{assetSaveState.error}</div>}
              {assetSaveState.feedback && <div className="pill green">{assetSaveState.feedback}</div>}
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                {selectedAssetOverrideEntry ? (
                  <button
                    type="button"
                    disabled={disabled || assetSaveState.saving}
                    onClick={() => void handleResetAssetOverride()}
                  >
                    恢复下层默认
                  </button>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  disabled={
                    disabled || assetSaveState.saving || (editLayer === 'workspace' && !hasActiveWorkspace)
                  }
                  onClick={() => void handleSaveAssetOverride()}
                >
                  {assetSaveState.saving ? '保存中...' : `保存正文到${LAYER_SHORT[editLayer]}层`}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Collapsible: Effective Conditions */}
      <details className="assistant-detail-section" data-testid="assistant-when-details">
        <summary className="assistant-detail-summary">
          <span className="assistant-detail-summary-title">生效条件</span>
          <span className="assistant-detail-summary-text" title={whenSummary}>
            {whenSummary}
          </span>
        </summary>
        <div className="assistant-detail-section-body col" style={{ gap: 10 }}>
          {(facetEntries.length > 0 || activeHasSlots.length > 0) && (
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                style={{ fontSize: 12, padding: '3px 10px' }}
                disabled={disabled}
                onClick={() => updateCommon({ when: undefined })}
              >
                清空全部条件
              </button>
            </div>
          )}

          {facetEntries.length > 0 && (
            <div className="col" style={{ gap: 6 }}>
              {facetEntries.map(([key, vals]) => (
                <div key={key} className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <span className="pill">{getFacetKeyLabel(key)}</span>
                  <span className="muted">为</span>
                  <input
                    style={{ flex: 1, minWidth: 120 }}
                    value={formatFacetValuesText(vals)}
                    disabled={disabled}
                    onChange={(e) => {
                      const parsed = parseFacetValuesText(e.target.value);
                      updateWhenFacets({
                        ...(node.when?.facets ?? {}),
                        [key]: parsed,
                      });
                    }}
                  />
                  <button
                    type="button"
                    className="danger"
                    style={{ padding: '4px 10px', fontSize: 12 }}
                    disabled={disabled}
                    onClick={() => {
                      const next = { ...(node.when?.facets ?? {}) } as Record<string, readonly FacetValue[]>;
                      delete next[key];
                      updateWhenFacets(next);
                    }}
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <select value={newFacetKey} disabled={disabled} onChange={(e) => setNewFacetKey(e.target.value)}>
              {FACET_PRESETS.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </select>
            <input
              style={{ flex: 1, minWidth: 120 }}
              placeholder="允许值（逗号分隔）"
              value={newFacetVals}
              disabled={disabled}
              onChange={(e) => setNewFacetVals(e.target.value)}
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                const vals = parseFacetValuesText(newFacetVals);
                if (vals.length === 0) return;
                updateWhenFacets({
                  ...(node.when?.facets ?? {}),
                  [newFacetKey]: vals,
                });
              }}
            >
              + 添加条件
            </button>
          </div>

          <div className="col" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              仅当以下上下文存在时生效：
            </span>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {ASSISTANT_SLOT_META.map((s) => {
                const active = activeHasSlots.includes(s.key);
                return (
                  <button
                    key={s.key}
                    type="button"
                    className={active ? 'btn-amber-solid' : ''}
                    style={{ fontSize: 12, padding: '4px 10px' }}
                    title={s.description}
                    disabled={disabled}
                    onClick={() => toggleHasSlot(s.key)}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </details>

      {/* Collapsible: Advanced Settings */}
      <details className="assistant-detail-section" data-testid="assistant-advanced-details">
        <summary className="assistant-detail-summary">
          <span className="assistant-detail-summary-title">高级设置</span>
          <span className="assistant-detail-summary-text">
            {NODE_KIND_LABELS[node.kind]}
            {node.autoHeading
              ? ` · 自动输出标题 H${node.headingLevel ?? (node.kind === 'group' ? 2 : 3)}`
              : ''}
          </span>
        </summary>
        <div className="assistant-detail-section-body col" style={{ gap: 12 }}>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                data-testid="assistant-node-autoheading-checkbox"
                checked={Boolean(node.autoHeading)}
                disabled={disabled}
                onChange={(e) => updateCommon({ autoHeading: e.target.checked })}
              />
              <span>自动输出标题</span>
            </label>
            {node.autoHeading && (
              <label className="row" style={{ gap: 6 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  级别
                </span>
                <select
                  data-testid="assistant-node-headinglevel-select"
                  value={String(node.headingLevel ?? (node.kind === 'group' ? 2 : 3))}
                  disabled={disabled}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    updateCommon({
                      headingLevel: n === 1 || n === 2 || n === 3 || n === 4 ? n : undefined,
                    });
                  }}
                >
                  <option value="1">一级标题 (H1)</option>
                  <option value="2">二级标题 (H2)</option>
                  <option value="3">三级标题 (H3)</option>
                  <option value="4">四级标题 (H4)</option>
                </select>
              </label>
            )}
          </div>

          {node.kind === 'asset' && !missingAssetRef && renderAssetSelector()}

          {node.kind === 'asset' && node.assetKey && (
            <div className="assistant-detail-meta-grid">
              <label className="col" style={{ gap: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  资产名称
                </span>
                <input
                  placeholder="资产标题"
                  value={assetDraft.name}
                  disabled={disabled || assetSaveState.saving}
                  onChange={(e) => updateAssetDraft({ name: e.target.value })}
                />
              </label>
              <label className="col" style={{ gap: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  简介（可选）
                </span>
                <input
                  placeholder="简要说明用途"
                  value={assetDraft.desc}
                  disabled={disabled || assetSaveState.saving}
                  onChange={(e) => updateAssetDraft({ desc: e.target.value })}
                />
              </label>
            </div>
          )}

          <div className="assistant-detail-tech">
            <span className="muted" style={{ fontSize: 12 }}>
              类型：{NODE_KIND_LABELS[node.kind]}
            </span>
            <span className="muted" style={{ fontSize: 12 }}>
              标识：<code className="mono">{node.id}</code>
            </span>
          </div>

          {builtinNode && node.kind !== 'group' && (
            <div className="assistant-detail-compare" data-testid="assistant-builtin-compare">
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                <strong style={{ fontSize: 12.5 }}>与内置版本对比</strong>
                {onRestoreBuiltinNode && (
                  <button type="button" disabled={disabled} onClick={onRestoreBuiltinNode}>
                    采用内置规则设置
                  </button>
                )}
              </div>
              <div className="assistant-detail-compare-grid">
                {[
                  { title: '当前设置', item: node, assets: config?.assets },
                  {
                    title: '内置设置',
                    item: builtinNode,
                    assets: builtinAssets ?? config?.assetLayers?.builtin,
                  },
                ].map(({ title, item, assets }) => (
                  <div key={title} className="assistant-detail-compare-col">
                    <span className="muted" style={{ fontSize: 12 }}>
                      {title} · {item.title}（{item.enabled === false ? '停用' : '启用'}）
                    </span>
                    <pre className="prompt-preview-pre" style={{ maxHeight: 200, margin: 0 }}>
                      {item.kind === 'asset'
                        ? (assets?.find((a) => a.kind === 'prompts' && a.id === item.assetKey)?.content ??
                          '引用的提示词已失效')
                        : JSON.stringify(item, null, 2)}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </details>

      <PromptInsertModal
        open={insertTarget !== null}
        mode="insert"
        promptOptions={promptOptions}
        {...(workspaceTitle ? { workspaceTitle } : {})}
        onClose={() => setInsertTarget(null)}
        onConfirm={(serializedRef) => {
          const target = insertTarget;
          setInsertTarget(null);
          if (target === 'persona') {
            personaEditorRef.current?.insertToken(serializedRef);
          } else if (target === 'inline') {
            inlineEditorRef.current?.insertToken(serializedRef);
          }
        }}
      />
    </section>
  );
}

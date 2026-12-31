import type {
  ConfigLayer,
  PromptAssetLike,
  PromptContributionNode,
  PromptWhen,
  ResolvedAssetItem,
} from '@nan-studio/protocol';
import {
  ASSISTANT_SLOT_META,
  CONFIG_IF_MATCH_ABSENT,
  expandDynamicPromptRefs,
  findDynamicPromptRefs,
  serializeDynamicPromptRef,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import {
  getAssetDescription,
  getAssetTitle,
  LAYER_SHORT,
  serializePromptMarkdown,
} from '../assets/assetFormatters.js';
import type { PromptRefClickPayload } from '../assets/PromptCapsuleEditor.js';
import { PromptCapsuleEditor, type PromptCapsuleEditorHandle } from '../assets/PromptCapsuleEditor.js';
import { PromptInsertModal } from '../assets/PromptInsertModal.js';
import { AssistantConditions } from './AssistantConditions.js';
import {
  type AssetDraftEntry,
  assetDraftKeyFor,
  clearAssetDraftIfRevisionMatches,
  describePromptBody,
  formatWhenSummary,
  NODE_KIND_LABELS,
  resolvePromptAssetForLayer,
} from './assistantPromptOutlineModel.js';

export interface AssistantPromptNodeEditorProps {
  readonly onPreview?: () => void;
  readonly parents?: readonly PromptContributionNode[];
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

export function AssistantPromptNodeEditor({
  node,
  parents = [],
  onPreview,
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
  const [insert, setInsert] = useState<PromptRefClickPayload | 'new' | null>(null);
  const assetDialog = useRef<HTMLDialogElement>(null);
  const [large, setLarge] = useState(false);
  const [dialogKey, setDialogKey] = useState('');
  const assetKey = dialogKey || (node?.kind === 'asset' ? node.assetKey : '');
  const selectedAsset = promptAssets.find((a) => a.id === assetKey);
  useEffect(() => {
    if (dialogKey) assetDialog.current?.showModal();
  }, [dialogKey]);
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
          从左侧功能大纲选择一项开始编辑，或点击「+ 新增」创建提示词和分组。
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
  const handleSaveAssetOverride = async () => {
    if (!assetKey.trim()) return;
    if (editLayer === 'workspace' && !hasActiveWorkspace) {
      setAssetSaveState({
        saving: false,
        feedback: null,
        error: '当前没有激活工作区，无法写入工作区层提示词资产',
      });
      return;
    }
    const targetLayer = editLayer;
    const targetKey = assetKey.trim();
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
        selectedAssetOverrideEntry?.etag ?? CONFIG_IF_MATCH_ABSENT,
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
    if (!assetKey || !selectedAssetOverrideEntry) return;
    const targetLayer = editLayer;
    const targetKey = assetKey;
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
  const body =
    node.kind === 'asset'
      ? serializeDynamicPromptRef(node.assetKey)
      : node.kind === 'inline'
        ? node.text
        : node.kind === 'slot'
          ? `${node.prefix ? `${node.prefix}\n` : ''}{{context.${node.slotKey}}}`
          : persona;
  const changeBody = (text: string) => {
    if (node.kind === 'persona') {
      onChangePersona(text);
      return;
    }
    onChangeNode(node.id, (cur) => {
      if (cur.kind === 'group' || cur.kind === 'persona') return cur;
      const { id, title, enabled, when, autoHeading, headingLevel } = cur;
      const base = {
        id,
        title,
        ...(enabled !== undefined ? { enabled } : {}),
        ...(when ? { when } : {}),
        ...(autoHeading !== undefined ? { autoHeading } : {}),
        ...(headingLevel ? { headingLevel } : {}),
      };
      const ref = findDynamicPromptRefs(text)[0];
      if (cur.kind === 'asset' && ref?.raw === text && !ref.parseError && !ref.args.length)
        return { ...base, kind: 'asset', assetKey: ref.ref };
      return { ...base, kind: 'inline', text };
    });
  };
  const editor = node.kind === 'persona' ? personaEditorRef : inlineEditorRef;
  const editing = insert && insert !== 'new' ? insert : null;
  const replace = (value: string) => {
    if (!editing) {
      editor.current?.insertToken(value);
      return;
    }
    const match = findDynamicPromptRefs(body)[editing.occurrenceIndex];
    if (match?.raw === editing.raw) changeBody(body.slice(0, match.start) + value + body.slice(match.end));
  };
  const expanded = editing ? expandDynamicPromptRefs(editing.raw, promptOptions) : null;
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
          <input
            aria-label="提示词标题"
            style={{ flex: 1, minWidth: 130, fontWeight: 600 }}
            data-testid="assistant-node-title-input"
            value={node.title}
            disabled={disabled}
            onChange={(e) => updateCommon({ title: e.target.value })}
          />
        </label>
        <button type="button" onClick={onPreview}>
          预览
        </button>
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
      <AssistantConditions
        key={node.id}
        node={node}
        parents={parents}
        disabled={disabled}
        onChange={(when) => updateCommon({ when })}
      />
      <div className="assistant-detail-body col" style={{ gap: 12, borderTop: '1px solid var(--border)' }}>
        {node.kind === 'group' ? (
          <>
            <strong>分组内容 · {node.children.length} 项</strong>
            {node.children.map((c) => (
              <span key={c.id}>
                {c.title} · {c.enabled === false ? '停用' : '启用'}
              </span>
            ))}
            <div className="row">
              <button type="button" disabled={disabled} onClick={() => onAddChild(node.id, 'inline')}>
                ＋ 提示词
              </button>
              <button type="button" disabled={disabled} onClick={() => onAddChild(node.id, 'group')}>
                ＋ 子分组
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <strong className="assistant-row-title">
                {node.kind === 'persona' ? '助理人设正文' : '提示词正文'}
              </strong>
              <button type="button" disabled={disabled} onClick={() => setInsert('new')}>
                ＋ 提示词
              </button>
              {node.kind !== 'persona' && (
                <select
                  aria-label="插入动态上下文"
                  value=""
                  disabled={disabled}
                  onChange={(e) => {
                    if (e.target.value) editor.current?.insertToken(`{{context.${e.target.value}}}`);
                  }}
                >
                  <option value="">＋ 上下文</option>
                  {ASSISTANT_SLOT_META.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
              )}
              <button type="button" onClick={() => setLarge(!large)}>
                {large ? '收起' : '放大编辑'}
              </button>
            </div>
            {node.kind === 'asset' && !selectedAsset && (
              <span className="notice-banner ask">
                引用的提示词「{node.assetKey}」不存在，请点击胶囊更换。
              </span>
            )}
            {node.kind === 'persona' && <span className="muted">留空使用内置默认人设，随基础配置保存。</span>}
            <div inert={disabled}>
              <PromptCapsuleEditor
                key={node.id}
                ref={editor}
                mode={node.kind === 'persona' ? 'agent' : 'assistant'}
                testId={node.kind === 'persona' ? 'assistant-persona-editor' : 'assistant-node-inline-editor'}
                value={body}
                onChange={changeBody}
                promptOptions={promptOptions}
                onClickPromptRef={setInsert}
                {...(workspaceTitle ? { workspaceTitle } : {})}
                minHeight={large ? 490 : 210}
                placeholder="输入正文，或插入提示词胶囊…"
              />
            </div>
            {assetKey && (
              <div>
                <dialog onClose={() => setDialogKey('')} ref={assetDialog} className="assistant-asset-dialog">
                  <div className="col" style={{ gap: 12 }}>
                    <div className="row">
                      <strong className="assistant-row-title">编辑共享资产 · {assetDraft.name}</strong>
                      <button type="button" onClick={() => assetDialog.current?.close()}>
                        关闭
                      </button>
                    </div>
                    <span className="notice-banner ask">保存会影响其他使用此资产的提示词。</span>

                    {assetKey && (
                      <>
                        <div
                          className="row"
                          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
                        >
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
                        {assetSaveState.error && (
                          <div className="notice-banner red">{assetSaveState.error}</div>
                        )}
                        {assetSaveState.feedback && (
                          <div className="pill green">{assetSaveState.feedback}</div>
                        )}
                        <div
                          className="row"
                          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
                        >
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
                              disabled ||
                              assetSaveState.saving ||
                              (editLayer === 'workspace' && !hasActiveWorkspace)
                            }
                            onClick={() => void handleSaveAssetOverride()}
                          >
                            {assetSaveState.saving ? '保存中...' : `保存正文到${LAYER_SHORT[editLayer]}层`}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </dialog>
              </div>
            )}
          </>
        )}
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              data-testid="assistant-node-autoheading-checkbox"
              checked={Boolean(node.autoHeading)}
              disabled={disabled}
              onChange={(e) => updateCommon({ autoHeading: e.target.checked })}
            />
            <span>在正文前添加章节标题</span>
          </label>
          {node.autoHeading && (
            <label className="row" style={{ gap: 6 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                级别
              </span>
              <select
                data-testid="assistant-node-headinglevel-select"
                value={String(node.headingLevel ?? Math.min(4, parents.length + 2))}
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
      </div>
      {builtinNode && node.kind !== 'group' && (
        <details className="assistant-detail-section">
          <summary className="assistant-detail-summary">与内置版本对比</summary>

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
                  <span className="muted">{formatWhenSummary(item.when)}</span>
                  <pre className="prompt-preview-pre" style={{ maxHeight: 200, margin: 0 }}>
                    {item.kind === 'asset'
                      ? (assets?.find((a) => a.kind === 'prompts' && a.id === item.assetKey)?.content ??
                        '引用的提示词已失效')
                      : describePromptBody(item, assets ?? [], title === '当前设置' ? persona : '') ||
                        '使用内置人设'}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        </details>
      )}
      <details className="assistant-detail-section">
        <summary className="assistant-detail-summary">技术信息</summary>
        <div className="assistant-detail-body">
          {NODE_KIND_LABELS[node.kind]} · {node.id}
        </div>
      </details>
      <PromptInsertModal
        open={!!insert}
        mode={editing ? 'edit' : 'insert'}
        {...(editing
          ? {
              initialRef: editing.ref,
              initialArgs: editing.args,
              onEditAsset: () => {
                setDialogKey(editing.ref);
                setInsert(null);
              },
            }
          : {})}
        {...(expanded?.ok
          ? {
              onConvert: () => {
                if (expanded.ok) replace(expanded.value);
                setInsert(null);
              },
            }
          : {})}
        promptOptions={promptOptions}
        {...(workspaceTitle ? { workspaceTitle } : {})}
        onClose={() => setInsert(null)}
        onConfirm={(value) => {
          replace(value);
          setInsert(null);
        }}
      />
    </section>
  );
}

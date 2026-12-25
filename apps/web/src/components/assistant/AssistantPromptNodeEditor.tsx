import type {
  ConfigLayer,
  FacetKey,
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

export interface AssistantPromptNodeEditorProps {
  readonly node: PromptContributionNode | null;
  readonly promptAssets: readonly ResolvedAssetItem[];
  readonly promptOptions: readonly PromptAssetLike[];
  readonly editLayer: Exclude<ConfigLayer, 'builtin'>;
  readonly hasActiveWorkspace: boolean;
  readonly workspaceTitle?: string;
  readonly onChangeNode: (
    nodeId: string,
    updater: (cur: PromptContributionNode) => PromptContributionNode,
  ) => void;
  readonly onAddChild: (parentId: string, kind: PromptContributionNode['kind']) => void;
  readonly onJumpToPersona?: () => void;
  readonly onAssetSaved: () => Promise<void>;
}

const KNOWN_FACET_PRESETS: readonly {
  readonly key: FacetKey;
  readonly label: string;
  readonly examples: string;
}[] = [
  { key: 'interactionMode', label: '交互模式 (interactionMode)', examples: 'plan_root, plan_node' },
  { key: 'isolation', label: '隔离模式 (isolation)', examples: 'parallel, shared, direct' },
  {
    key: 'autoMergeToParentBranch',
    label: '自动合入父分支 (autoMergeToParentBranch)',
    examples: 'true, false',
  },
  { key: 'lockPolicy', label: '资源锁策略 (lockPolicy)', examples: 'strict, advisory, none' },
  { key: 'gatePolicy', label: '门禁策略 (gatePolicy)', examples: 'required, optional, none' },
  { key: 'branchAssist', label: '分支协助 (branchAssist)', examples: 'propose, auto, off' },
  { key: 'joinAssist', label: '汇合协助 (joinAssist)', examples: 'propose, auto, off' },
  { key: 'topologyEditAssist', label: '节点删改协助 (topologyEditAssist)', examples: 'propose, auto, off' },
  { key: 'leaseMounted', label: '存在活跃工作分支 (leaseMounted)', examples: 'true, false' },
  { key: 'hasRequiredLocks', label: '已声明资源锁 (hasRequiredLocks)', examples: 'true, false' },
  { key: 'hasDraftNodes', label: '存在草稿预览 (hasDraftNodes)', examples: 'true, false' },
  { key: 'hasWaitNodes', label: '存在等待节点 (hasWaitNodes)', examples: 'true, false' },
  { key: 'hasBrief', label: '存在工作摘要 (hasBrief)', examples: 'true, false' },
  { key: 'workType', label: '工作类型 ID (workType)', examples: 'code-feature, bugfix, doc-design' },
  { key: 'engineId', label: '引擎 ID (engineId)', examples: 'codex, claude, cursor, agy, native' },
];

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
  onChangeNode,
  onAddChild,
  onJumpToPersona,
  onAssetSaved,
}: AssistantPromptNodeEditorProps) {
  const { client, config } = useStudio();
  const inlineEditorRef = useRef<PromptCapsuleEditorHandle | null>(null);

  const [newFacetKey, setNewFacetKey] = useState<string>('isolation');
  const [newFacetVals, setNewFacetVals] = useState<string>('parallel');
  const [insertModalOpen, setInsertModalOpen] = useState(false);

  const selectedAsset = useMemo(
    () => (node?.kind === 'asset' ? (promptAssets.find((a) => a.id === node.assetKey) ?? null) : null),
    [node, promptAssets],
  );
  const selectedAssetOverrideEntry = useMemo(() => {
    if (node?.kind !== 'asset' || !node.assetKey) return null;
    const layerItems = config?.assetLayers?.[editLayer] ?? [];
    return layerItems.find((a) => a.kind === 'prompts' && a.id === node.assetKey) ?? null;
  }, [config?.assetLayers, editLayer, node]);

  const [assetDraftName, setAssetDraftName] = useState('');
  const [assetDraftDesc, setAssetDraftDesc] = useState('');
  const [assetDraftContent, setAssetDraftContent] = useState('');
  const [assetSaving, setAssetSaving] = useState(false);
  const [assetFeedback, setAssetFeedback] = useState<string | null>(null);
  const [assetError, setAssetError] = useState<string | null>(null);

  useEffect(() => {
    setAssetFeedback(null);
    setAssetError(null);
    if (selectedAsset) {
      setAssetDraftName(getAssetTitle(selectedAsset));
      setAssetDraftDesc(getAssetDescription(selectedAsset));
      setAssetDraftContent(selectedAsset.content);
    } else if (node?.kind === 'asset') {
      setAssetDraftName(node.title);
      setAssetDraftDesc('');
      setAssetDraftContent('');
    }
  }, [selectedAsset, node?.kind, node?.title]);

  if (!node) {
    return (
      <div className="card-subtle empty-state-box" data-testid="assistant-node-editor-empty">
        <strong>未选择提示词积木节点</strong>
        <p className="muted" style={{ margin: '6px 0 0' }}>
          请在左侧积木树点击任意节点进行编辑，或使用上方按钮向根目录追加分组、资产、槽位与内联指令。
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
      setAssetError('当前没有激活工作区，无法写入工作区层提示词资产');
      return;
    }
    setAssetSaving(true);
    setAssetError(null);
    setAssetFeedback(null);
    try {
      const md = serializePromptMarkdown({
        name: assetDraftName.trim() || node.assetKey,
        ...(assetDraftDesc.trim() ? { description: assetDraftDesc.trim() } : {}),
        content: assetDraftContent,
      });
      const res = await client.putConfig(
        'assets',
        `prompts/${node.assetKey.trim()}`,
        md,
        selectedAssetOverrideEntry?.etag ?? '*',
        editLayer,
      );
      if (!res.ok) {
        setAssetError(`保存提示词资产失败：${res.error.message}`);
        return;
      }
      await onAssetSaved();
      setAssetFeedback(`已保存到「${LAYER_SHORT[editLayer]}」层 prompts/${node.assetKey}.md`);
    } finally {
      setAssetSaving(false);
    }
  };

  const handleResetAssetOverride = async () => {
    if (node.kind !== 'asset' || !selectedAssetOverrideEntry) return;
    setAssetSaving(true);
    setAssetError(null);
    setAssetFeedback(null);
    try {
      const res = await client.deleteConfig(
        'assets',
        `prompts/${node.assetKey}`,
        selectedAssetOverrideEntry.etag ?? selectedAssetOverrideEntry.sha256,
        editLayer,
      );
      if (!res.ok) {
        setAssetError(`恢复下层默认失败：${res.error.message}`);
        return;
      }
      await onAssetSaved();
      setAssetFeedback(`已移除「${LAYER_SHORT[editLayer]}」层覆写`);
    } finally {
      setAssetSaving(false);
    }
  };

  return (
    <div
      className="card-subtle col"
      style={{ gap: 10 }}
      id="assistant-node-editor"
      tabIndex={-1}
      data-testid="assistant-node-editor"
    >
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <div className="row" style={{ gap: 6 }}>
          <span className="pill accent">{node.kind}</span>
          <span className="pill mono">{node.id}</span>
        </div>
        <label className="row" style={{ gap: 5, cursor: 'pointer' }}>
          <input
            type="checkbox"
            data-testid="assistant-node-enabled-checkbox"
            checked={node.enabled !== false}
            onChange={(e) => updateCommon({ enabled: e.target.checked })}
          />
          <span>启用此积木</span>
        </label>
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <label className="col" style={{ gap: 3, flex: 1, minWidth: 160 }}>
          <span className="muted">标题</span>
          <input
            data-testid="assistant-node-title-input"
            value={node.title}
            onChange={(e) => updateCommon({ title: e.target.value })}
          />
        </label>
        <label className="row" style={{ gap: 5, cursor: 'pointer', alignSelf: 'flex-end', paddingBottom: 6 }}>
          <input
            type="checkbox"
            data-testid="assistant-node-autoheading-checkbox"
            checked={Boolean(node.autoHeading)}
            onChange={(e) => updateCommon({ autoHeading: e.target.checked })}
          />
          <span>自动输出标题</span>
        </label>
        {node.autoHeading && (
          <label className="col" style={{ gap: 3, width: 92 }}>
            <span className="muted">标题级别</span>
            <select
              data-testid="assistant-node-headinglevel-select"
              value={String(node.headingLevel ?? (node.kind === 'group' ? 2 : 3))}
              onChange={(e) => {
                const n = Number(e.target.value);
                updateCommon({
                  headingLevel: n === 1 || n === 2 || n === 3 || n === 4 ? n : undefined,
                });
              }}
            >
              <option value="1"># H1</option>
              <option value="2">## H2</option>
              <option value="3">### H3</option>
              <option value="4">#### H4</option>
            </select>
          </label>
        )}
      </div>

      {/* Conditional activation (`when`) */}
      <div className="card col" style={{ gap: 6, padding: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 12.5 }}>激活条件（when，不设则始终命中）</strong>
          {(facetEntries.length > 0 || activeHasSlots.length > 0) && (
            <button
              type="button"
              style={{ fontSize: 11, padding: '2px 8px' }}
              onClick={() => updateCommon({ when: undefined })}
            >
              清空条件
            </button>
          )}
        </div>

        {facetEntries.length > 0 && (
          <div className="col" style={{ gap: 4 }}>
            {facetEntries.map(([key, vals]) => (
              <div key={key} className="row" style={{ gap: 6 }}>
                <span className="pill mono">{key}</span>
                <span className="muted">∈</span>
                <input
                  style={{ flex: 1 }}
                  value={formatFacetValuesText(vals)}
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
                  style={{ padding: '2px 8px', fontSize: 11 }}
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
          <select value={newFacetKey} onChange={(e) => setNewFacetKey(e.target.value)}>
            {KNOWN_FACET_PRESETS.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <input
            style={{ flex: 1, minWidth: 110 }}
            placeholder="允许值（逗号分隔）"
            value={newFacetVals}
            onChange={(e) => setNewFacetVals(e.target.value)}
          />
          <button
            type="button"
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

        <div className="row" style={{ gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 11.5 }}>
            要求非空槽位：
          </span>
          {ASSISTANT_SLOT_META.map((s) => {
            const active = activeHasSlots.includes(s.key);
            return (
              <button
                key={s.key}
                type="button"
                className={active ? 'btn-amber-solid' : ''}
                style={{ fontSize: 11, padding: '2px 7px' }}
                title={s.description}
                onClick={() => toggleHasSlot(s.key)}
              >
                {s.key}
              </button>
            );
          })}
        </div>
      </div>

      {/* Kind-specific content */}
      {node.kind === 'group' && (
        <div className="card col" style={{ gap: 8, padding: 10 }}>
          <div className="muted" style={{ fontSize: 12 }}>
            当前分组包含 {node.children.length}{' '}
            个子节点。只有存在至少一个命中（非空）的子节点时，分组标题才会输出。
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => onAddChild(node.id, 'asset')}>
              + 子资产
            </button>
            <button type="button" onClick={() => onAddChild(node.id, 'inline')}>
              + 子内联
            </button>
            <button type="button" onClick={() => onAddChild(node.id, 'slot')}>
              + 子槽位
            </button>
            <button type="button" onClick={() => onAddChild(node.id, 'group')}>
              + 子分组
            </button>
          </div>
        </div>
      )}

      {node.kind === 'persona' && (
        <div className="card col" style={{ gap: 8, padding: 10 }}>
          <div style={{ fontSize: 12.5 }}>
            此积木渲染顶部「助理基础配置」中的 <strong>助理人设（Persona）</strong>，并自动展开其中引用的{' '}
            <code className="mono">{'{{prompt:<id>}}'}</code> 胶囊。
          </div>
          {onJumpToPersona && (
            <div>
              <button type="button" onClick={onJumpToPersona}>
                前往编辑助理人设
              </button>
            </div>
          )}
        </div>
      )}

      {node.kind === 'slot' && (
        <div className="card col" style={{ gap: 8, padding: 10 }}>
          <label className="col" style={{ gap: 3 }}>
            <span className="muted">动态槽位类型（slotKey）</span>
            <select
              data-testid="assistant-node-slotkey-select"
              value={node.slotKey}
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
                  {m.label} ({m.key})
                </option>
              ))}
              {!ASSISTANT_SLOT_META.some((m) => m.key === node.slotKey) && (
                <option value={node.slotKey}>{node.slotKey}</option>
              )}
            </select>
          </label>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {ASSISTANT_SLOT_META.find((m) => m.key === node.slotKey)?.description ?? '自定义运行时上下文槽位'}
          </div>
          <label className="col" style={{ gap: 3 }}>
            <span className="muted">前置引导语（prefix，可选）</span>
            <input
              data-testid="assistant-node-slotprefix-input"
              placeholder="例如：## 当前环境名册"
              value={node.prefix ?? ''}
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
        <div className="card col" style={{ gap: 8, padding: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="muted">内联提示词正文（支持 {'{{prompt:<id>}}'} 胶囊展开）</span>
            <button type="button" onClick={() => setInsertModalOpen(true)}>
              + 插入 Prompt 引用
            </button>
          </div>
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
            placeholder="输入固定拼装规范或使用 {{prompt:<id>}} 引用提示词资产..."
            minHeight={140}
          />
          <PromptInsertModal
            open={insertModalOpen}
            mode="insert"
            promptOptions={promptOptions}
            {...(workspaceTitle ? { workspaceTitle } : {})}
            onClose={() => setInsertModalOpen(false)}
            onConfirm={(serializedRef) => {
              setInsertModalOpen(false);
              inlineEditorRef.current?.insertToken(serializedRef);
            }}
          />
        </div>
      )}

      {node.kind === 'asset' && (
        <div className="card col" style={{ gap: 8, padding: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <label className="col" style={{ gap: 3, flex: 1, minWidth: 180 }}>
              <span className="muted">绑定提示词资产（prompts/&lt;id&gt;.md）</span>
              <select
                data-testid="assistant-node-assetkey-select"
                value={node.assetKey}
                onChange={(e) => {
                  const key = e.target.value;
                  onChangeNode(node.id, (cur) => (cur.kind === 'asset' ? { ...cur, assetKey: key } : cur));
                }}
              >
                <option value="">（请选择提示词资产）</option>
                {promptAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.id} — {getAssetTitle(a)} ({LAYER_SHORT[a.layer]})
                  </option>
                ))}
                {node.assetKey && !promptAssets.some((a) => a.id === node.assetKey) && (
                  <option value={node.assetKey}>{node.assetKey}（缺失）</option>
                )}
              </select>
            </label>
            {selectedAsset && (
              <span className="pill" style={{ alignSelf: 'flex-end' }}>
                当前生效：{LAYER_SHORT[selectedAsset.layer]}
              </span>
            )}
          </div>

          {node.assetKey && !selectedAsset && (
            <div className="notice-banner ask">
              未找到提示词资产 <code className="mono">{node.assetKey}</code>，可在下方直接填写正文并保存到{' '}
              {LAYER_SHORT[editLayer]}层新建该资产。
            </div>
          )}

          {node.assetKey && (
            <div className="col" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 6 }}>
                <input
                  style={{ flex: 1 }}
                  placeholder="资产标题"
                  value={assetDraftName}
                  onChange={(e) => setAssetDraftName(e.target.value)}
                />
                <input
                  style={{ flex: 1 }}
                  placeholder="简介（可选）"
                  value={assetDraftDesc}
                  onChange={(e) => setAssetDraftDesc(e.target.value)}
                />
              </div>
              <textarea
                rows={9}
                data-testid="assistant-node-asset-content"
                style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}
                value={assetDraftContent}
                onChange={(e) => setAssetDraftContent(e.target.value)}
              />
              {assetError && <div className="pill red">{assetError}</div>}
              {assetFeedback && <div className="pill green">{assetFeedback}</div>}
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                {selectedAssetOverrideEntry ? (
                  <button
                    type="button"
                    disabled={assetSaving}
                    onClick={() => void handleResetAssetOverride()}
                  >
                    恢复下层默认（移除{LAYER_SHORT[editLayer]}覆写）
                  </button>
                ) : (
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    保存将写入「{LAYER_SHORT[editLayer]}」层 assets/prompts/{node.assetKey}.md
                  </span>
                )}
                <button
                  type="button"
                  className="btn-amber-solid"
                  disabled={assetSaving || (editLayer === 'workspace' && !hasActiveWorkspace)}
                  onClick={() => void handleSaveAssetOverride()}
                >
                  {assetSaving ? '保存中...' : `保存到${LAYER_SHORT[editLayer]}层资产`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

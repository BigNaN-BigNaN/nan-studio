import type {
  AgentCatalogEntry,
  AssetKindKey,
  EngineId,
  EngineStatus,
  PermissionMode,
  PromptAssetLike,
  ResolvedAssetItem,
  ResolvedEngineDefaults,
  SettingsConfig,
} from '@nan-studio/protocol';
import {
  findDynamicPromptRefs,
  getEffectiveWorkspaceResourceLocks,
  isWorkspaceResourceLocksEnabled,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { useMemo, useRef, useState } from 'react';
import { MarkdownView } from '../conversation/MarkdownView.js';
import { ModelSelect } from '../ModelSelect.js';
import type { AgentDraft, DetailTab } from './agentWorkbenchState.js';
import { getAssetTitle, isSystemStrategyPrompt, LAYER_SHORT } from './assetFormatters.js';
import {
  AgentPromptPreview,
  PromptCapsuleEditor,
  type PromptCapsuleEditorHandle,
} from './PromptCapsuleEditor.js';
import { PromptInsertModal } from './PromptInsertModal.js';

const ENGINE_OPTIONS: readonly EngineId[] = ['agy', 'cursor', 'codebuddy', 'codex', 'native'];

const PERM_LABELS: Readonly<Record<PermissionMode, string>> = {
  read_only: '只读',
  auto: '全自动',
  ask: '逐次询问',
};

export interface AgentConfigTabsProps {
  readonly agent: AgentCatalogEntry;
  readonly activeTab: DetailTab;
  readonly onTabChange: (tab: DetailTab) => void;
  readonly mode: 'view' | 'edit';
  readonly draft: AgentDraft | null;
  readonly onDraftChange: (patch: Partial<AgentDraft>) => void;
  readonly allAssets: readonly ResolvedAssetItem[];
  readonly agentAssets: readonly ResolvedAssetItem[];
  readonly activeAsset: ResolvedAssetItem | null;
  readonly onSelectAssetKey: (key: string) => void;
  readonly onOpenAssetModal: (asset: ResolvedAssetItem) => void;
  readonly onRequestEditAssets: () => void;
  readonly promptOptions: readonly PromptAssetLike[];
  readonly engines: readonly EngineStatus[];
  readonly settings: SettingsConfig;
  readonly engineDefaults?: Readonly<Record<EngineId, ResolvedEngineDefaults>>;
  readonly hasActiveWorkspace: boolean;
  readonly activeWorkspace?: WorkspaceConfig;
  readonly workspacePath?: string;
  readonly workspaceTitle?: string;
  readonly targetLayerHasConflict?: boolean;
}

export function AgentConfigTabs({
  agent,
  activeTab,
  onTabChange,
  mode,
  draft,
  onDraftChange,
  allAssets,
  agentAssets,
  activeAsset,
  onSelectAssetKey,
  onOpenAssetModal,
  onRequestEditAssets,
  promptOptions,
  engines,
  settings,
  engineDefaults,
  hasActiveWorkspace,
  activeWorkspace,
  workspacePath,
  workspaceTitle,
  targetLayerHasConflict,
}: AgentConfigTabsProps) {
  const [showRaw, setShowRaw] = useState(false);
  const [customLockInput, setCustomLockInput] = useState('');
  const [insertModal, setInsertModal] = useState<{
    mode: 'insert' | 'edit';
    initialRef?: string;
    initialArgs?: readonly string[];
    occurrenceIndex?: number;
  } | null>(null);
  const editorRef = useRef<PromptCapsuleEditorHandle | null>(null);

  const userAssets = useMemo(() => allAssets.filter((a) => !isSystemStrategyPrompt(a)), [allAssets]);
  const availableLockRules = useMemo(
    () => getEffectiveWorkspaceResourceLocks(activeWorkspace, { includeDisabled: true }),
    [activeWorkspace],
  );
  const locksEnabled = isWorkspaceResourceLocksEnabled(activeWorkspace);

  const mountedCount =
    mode === 'edit' && draft
      ? draft.assets.rules.length +
        draft.assets.skills.length +
        draft.assets.mcp.length +
        draft.assets.prompts.length
      : agentAssets.length;

  const editEngine = draft?.engine ?? 'codex';
  const editEngineMeta = engines.find((e) => e.id === editEngine);
  const editEngineAliases = settings.engines[editEngine]?.aliases;
  const editEngineDefaults = engineDefaults?.[editEngine];

  const toggleMount = (kind: AssetKindKey, assetId: string) => {
    if (!draft) return;
    const cur = draft.assets[kind];
    const next = cur.includes(assetId) ? cur.filter((x) => x !== assetId) : [...cur, assetId];
    onDraftChange({ assets: { ...draft.assets, [kind]: next } });
  };

  const renderAssetPickerGroup = (kind: AssetKindKey, label: string) => {
    if (!draft) return null;
    const items = userAssets.filter((a) => a.kind === kind);
    return (
      <div className="nan-asset-picker-group">
        <strong style={{ fontSize: 12 }}>{label}</strong>
        {items.length === 0 ? (
          <span className="muted">暂无可用条目</span>
        ) : (
          items.map((it) => (
            <div key={it.id} className="nan-check-row">
              <label>
                <input
                  type="checkbox"
                  checked={draft.assets[kind].includes(it.id)}
                  onChange={() => toggleMount(kind, it.id)}
                />
                <span>{getAssetTitle(it)}</span>
              </label>
              <span className="pill mono">{it.id}</span>
            </div>
          ))
        )}
      </div>
    );
  };

  const modelDisplay = agent.config?.modelAlias
    ? `✦ ${agent.config.modelAlias} → ${agent.config.model}`
    : agent.config?.modelSource === 'fallback_default'
      ? '引擎默认'
      : (agent.config?.model ?? 'default');

  return (
    <div className="col agent-tabs-root" style={{ gap: 12 }}>
      <div className="nan-seg agent-detail-tablist" role="tablist" aria-label="智能体配置页签">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'basic'}
          data-testid="agent-detail-tab-basic"
          className={`nan-seg-btn ${activeTab === 'basic' ? 'active' : ''}`}
          onClick={() => onTabChange('basic')}
        >
          基本配置
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'persona'}
          data-testid="agent-detail-tab-persona"
          className={`nan-seg-btn ${activeTab === 'persona' ? 'active' : ''}`}
          onClick={() => onTabChange('persona')}
        >
          系统提示词
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'assets'}
          data-testid="agent-detail-tab-assets"
          className={`nan-seg-btn ${activeTab === 'assets' ? 'active' : ''}`}
          onClick={() => onTabChange('assets')}
        >
          挂载资产
          {mountedCount > 0 && <span className="nan-seg-count"> ({mountedCount})</span>}
        </button>
      </div>

      {activeTab === 'basic' && mode === 'view' && (
        <div className="col" style={{ gap: 12 }} data-testid="agent-tab-panel-basic">
          {agent.status === 'invalid' && (
            <div className="notice-banner error">
              配置解析异常：{agent.diagnostics.map((d) => d.message).join('；')}
            </div>
          )}
          <div className="agent-kv-grid">
            <div className="agent-kv-item">
              <span className="muted">智能体标识</span>
              <span className="mono">{agent.id}</span>
            </div>
            <div className="agent-kv-item">
              <span className="muted">执行引擎</span>
              <span>{agent.config?.engine ?? '-'}</span>
            </div>
            <div className="agent-kv-item">
              <span className="muted">解析模型</span>
              <span>{modelDisplay}</span>
            </div>
            <div className="agent-kv-item">
              <span className="muted">工具权限</span>
              <span>{PERM_LABELS[agent.config?.permission.mode ?? 'read_only']}</span>
            </div>
            <div className="agent-kv-item">
              <span className="muted">所需资源锁</span>
              <span>
                {agent.config?.requiredLocks && agent.config.requiredLocks.length > 0
                  ? agent.config.requiredLocks.join('、')
                  : '无'}
              </span>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'basic' && mode === 'edit' && draft && (
        <div className="col" style={{ gap: 12 }} data-testid="agent-tab-panel-basic">
          {agent.layer === 'builtin' && (
            <div className="notice-banner warn">
              内置智能体为只读；保存后将在「{LAYER_SHORT[draft.layer]}」层生成同名覆盖，不改写内置原件。
            </div>
          )}
          {targetLayerHasConflict && (
            <div className="notice-banner warn">
              目标「{LAYER_SHORT[draft.layer]}」层已存在同名定义，保存将覆盖该层条目。
            </div>
          )}

          <div className="grid-2" style={{ gap: 10 }}>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">显示名称</span>
              <input
                data-testid="agent-edit-name-input"
                value={draft.name}
                onChange={(e) => onDraftChange({ name: e.target.value })}
              />
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">保存配置层</span>
              <select
                data-testid="agent-edit-layer-select"
                value={draft.layer}
                onChange={(e) => onDraftChange({ layer: e.target.value as 'global' | 'workspace' })}
              >
                <option value="workspace" disabled={!hasActiveWorkspace}>
                  当前工作区层 (.ns/agents)
                </option>
                <option value="global">全局用户层 (config/agents)</option>
              </select>
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">执行引擎</span>
              <select
                data-testid="agent-edit-engine-select"
                value={draft.engine}
                onChange={(e) => onDraftChange({ engine: e.target.value as EngineId })}
              >
                {ENGINE_OPTIONS.map((eng) => (
                  <option key={eng} value={eng}>
                    {eng}
                  </option>
                ))}
              </select>
            </label>
            <div className="col" style={{ gap: 4 }}>
              <span className="muted">模型（留空跟随引擎默认）</span>
              <ModelSelect
                testId="agent-edit-model-input"
                {...(editEngineMeta ? { engineMeta: editEngineMeta } : {})}
                {...(editEngineAliases ? { aliases: editEngineAliases } : {})}
                {...(editEngineDefaults ? { configuredDefault: editEngineDefaults } : {})}
                value={draft.model}
                onChange={(model) => onDraftChange({ model })}
              />
            </div>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">权限模式</span>
              <select
                data-testid="agent-edit-perm-select"
                value={draft.permission}
                onChange={(e) => onDraftChange({ permission: e.target.value as PermissionMode })}
              >
                <option value="read_only">只读</option>
                <option value="auto">全自动</option>
                <option value="ask">逐次询问</option>
              </select>
            </label>
          </div>

          <label className="col" style={{ gap: 4 }}>
            <span className="muted">一句话描述</span>
            <input
              data-testid="agent-edit-desc-input"
              value={draft.description}
              onChange={(e) => onDraftChange({ description: e.target.value })}
            />
          </label>

          <div className="col" style={{ gap: 6 }} data-testid="agent-required-locks-section">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="muted">执行前所需资源锁</span>
              <span className={`pill ${locksEnabled ? 'green' : ''}`}>
                {locksEnabled ? '工作区已开启锁' : '工作区未开启锁'}
              </span>
            </div>
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {availableLockRules.map((rule) => {
                const checked = draft.requiredLocks.includes(rule.id);
                return (
                  <label key={rule.id} className="row" style={{ gap: 4, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      data-testid={`agent-lock-check-${rule.id}`}
                      checked={checked}
                      onChange={() =>
                        onDraftChange({
                          requiredLocks: checked
                            ? draft.requiredLocks.filter((x) => x !== rule.id)
                            : [...draft.requiredLocks, rule.id],
                        })
                      }
                    />
                    <span>{rule.label ?? rule.id}</span>
                    <span className="pill mono">{rule.id}</span>
                  </label>
                );
              })}
              {draft.requiredLocks
                .filter((rid) => !availableLockRules.some((r) => r.id === rid))
                .map((rid) => (
                  <span key={rid} className="pill mono">
                    {rid}
                    <button
                      type="button"
                      style={{ marginLeft: 4, padding: '0 4px', fontSize: 10 }}
                      onClick={() =>
                        onDraftChange({
                          requiredLocks: draft.requiredLocks.filter((x) => x !== rid),
                        })
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
            </div>
            <div className="row" style={{ gap: 6 }}>
              <input
                data-testid="agent-custom-lock-input"
                placeholder="添加自定义锁标识（如 db-migrate）"
                value={customLockInput}
                onChange={(e) => setCustomLockInput(e.target.value)}
                style={{ maxWidth: 240 }}
              />
              <button
                type="button"
                data-testid="agent-custom-lock-add-btn"
                onClick={() => {
                  const clean = customLockInput.trim();
                  if (!clean) return;
                  if (!draft.requiredLocks.includes(clean)) {
                    onDraftChange({ requiredLocks: [...draft.requiredLocks, clean] });
                  }
                  setCustomLockInput('');
                }}
              >
                添加
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'persona' && mode === 'view' && (
        <div className="col" style={{ gap: 8 }} data-testid="agent-tab-panel-persona">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="muted">展开预览（动态引用实时展开）</span>
            {agent.config?.persona && (
              <button type="button" onClick={() => setShowRaw((p) => !p)}>
                {showRaw ? '隐藏原文' : '查看原文'}
              </button>
            )}
          </div>
          {agent.config?.persona ? (
            <AgentPromptPreview
              template={agent.config.persona}
              promptOptions={promptOptions}
              {...(workspacePath ? { workspacePath } : {})}
              {...(workspaceTitle ? { workspaceTitle } : {})}
            />
          ) : (
            <div className="muted">暂无有效系统提示词正文。</div>
          )}
          {showRaw && agent.config?.persona && <pre className="asset-pre">{agent.config.persona}</pre>}
        </div>
      )}

      {activeTab === 'persona' && mode === 'edit' && draft && (
        <div className="col" style={{ gap: 8 }} data-testid="agent-tab-panel-persona">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="muted">人设正文（支持变量与动态提示词胶囊）</span>
            <button type="button" onClick={() => setShowRaw((p) => !p)}>
              {showRaw ? '隐藏原文' : '查看原文'}
            </button>
          </div>
          <div>
            <div className="nan-capsule-toolbar">
              <div className="row" style={{ gap: 6 }}>
                <button type="button" onClick={() => editorRef.current?.insertToken('{{input}}')}>
                  + 用户输入
                </button>
                <button type="button" onClick={() => editorRef.current?.insertToken('{{workspace.path}}')}>
                  + 当前工作区
                </button>
                <button
                  type="button"
                  className="btn-amber-outline"
                  data-testid="agent-insert-prompt-btn"
                  onClick={() => setInsertModal({ mode: 'insert' })}
                >
                  + 插入动态提示词
                </button>
              </div>
              <span className="muted">{'支持 {{prompt:<id> | [...]}}'}</span>
            </div>
            <PromptCapsuleEditor
              ref={editorRef}
              testId="agent-capsule-editor"
              mode="agent"
              value={draft.persona}
              onChange={(persona) => onDraftChange({ persona })}
              promptOptions={promptOptions}
              {...(workspaceTitle ? { workspaceTitle } : {})}
              placeholder="编写智能体人设正文…"
              onClickPromptRef={(payload) =>
                setInsertModal({
                  mode: 'edit',
                  initialRef: payload.ref,
                  initialArgs: payload.args,
                  occurrenceIndex: payload.occurrenceIndex,
                })
              }
            />
          </div>
          {showRaw && <pre className="asset-pre">{draft.persona}</pre>}

          <PromptInsertModal
            open={insertModal !== null}
            mode={insertModal?.mode ?? 'insert'}
            promptOptions={promptOptions}
            {...(insertModal?.initialRef !== undefined ? { initialRef: insertModal.initialRef } : {})}
            {...(insertModal?.initialArgs !== undefined ? { initialArgs: insertModal.initialArgs } : {})}
            {...(workspacePath ? { workspacePath } : {})}
            {...(workspaceTitle ? { workspaceTitle } : {})}
            onClose={() => setInsertModal(null)}
            onConfirm={(serialized) => {
              if (insertModal?.mode === 'edit' && insertModal.occurrenceIndex !== undefined) {
                const refs = findDynamicPromptRefs(draft.persona);
                const target = refs[insertModal.occurrenceIndex];
                if (target) {
                  onDraftChange({
                    persona: `${draft.persona.slice(0, target.start)}${serialized}${draft.persona.slice(target.end)}`,
                  });
                }
              } else {
                editorRef.current?.insertToken(serialized);
              }
              setInsertModal(null);
            }}
          />
        </div>
      )}

      {activeTab === 'assets' && mode === 'view' && (
        <div className="col" style={{ gap: 10 }} data-testid="asset-content-viewer">
          {agentAssets.length === 0 ? (
            <div className="empty-state-box" data-testid="agent-assets-empty">
              <strong>暂无挂载资产</strong>
              <p className="muted" style={{ margin: '6px 0 10px' }}>
                可为该智能体挂载规则、技能、MCP 或提示词片段。
              </p>
              <button type="button" className="btn-amber-outline" onClick={onRequestEditAssets}>
                前往编辑挂载
              </button>
            </div>
          ) : (
            <>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  {agentAssets.map((item) => {
                    const key = `${item.kind}:${item.id}`;
                    const active = activeAsset && `${activeAsset.kind}:${activeAsset.id}` === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        className={active ? 'btn-amber-outline' : ''}
                        onClick={() => onSelectAssetKey(key)}
                      >
                        {item.kind} / {item.id}
                      </button>
                    );
                  })}
                </div>
                {activeAsset && (
                  <button type="button" onClick={() => onOpenAssetModal(activeAsset)}>
                    详情 / 编辑
                  </button>
                )}
              </div>
              {activeAsset &&
                (activeAsset.kind === 'mcp' ? (
                  <pre className="asset-pre">{activeAsset.rawContent ?? activeAsset.content}</pre>
                ) : (
                  <div className="asset-md-box" style={{ maxHeight: 320, overflow: 'auto' }}>
                    <MarkdownView text={activeAsset.content} />
                  </div>
                ))}
            </>
          )}
        </div>
      )}

      {activeTab === 'assets' && mode === 'edit' && draft && (
        <div className="col" style={{ gap: 8 }} data-testid="agent-tab-panel-assets">
          <span className="muted">勾选需要挂载到该智能体的资产</span>
          <div className="nan-asset-picker-grid">
            {renderAssetPickerGroup('rules', '规则')}
            {renderAssetPickerGroup('skills', '技能')}
            {renderAssetPickerGroup('mcp', 'MCP')}
            {renderAssetPickerGroup('prompts', '提示词')}
          </div>
        </div>
      )}
    </div>
  );
}

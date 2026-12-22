import type {
  AgentCatalogEntry,
  AssetKindKey,
  ConfigLayer,
  EngineId,
  ResolvedAssetItem,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  asRunId,
  asWorkspaceId,
  findDynamicPromptRefs,
  getWorkspaceDisplayName,
  resolvePromptAssetById,
  STUDIO_GUIDE_AGENT_ID,
  validatePromptFormatArgs,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AgentEditModal } from '../components/assets/AgentEditModal.js';
import { AssetDetailModal } from '../components/assets/AssetDetailModal.js';
import {
  ASSET_KIND_LABELS,
  getAssetTitle,
  isSystemStrategyPrompt,
  LAYER_SHORT,
  summarizeAssetItem,
  toPromptAssetLikes,
} from '../components/assets/assetFormatters.js';
import { CliAssetImportModal } from '../components/assets/CliAssetImportModal.js';
import { CliAssetSyncModal } from '../components/assets/CliAssetSyncModal.js';
import { AgentPromptPreview } from '../components/assets/PromptCapsuleEditor.js';
import { MarkdownView } from '../components/conversation/MarkdownView.js';
import { LiteFlowListPanel } from '../components/flows/LiteFlowListPanel.js';
import { IconRefresh } from '../components/Icons.js';
import { ModelSelect } from '../components/ModelSelect.js';
import { useStudio } from '../studio/StudioContext.js';
import { AssistantSettingsView } from './AssistantSettingsView.js';

type ScopeMode = 'effective' | ConfigLayer;
type KindFilter = 'all' | AssetKindKey;

const PERM_LABELS: Readonly<Record<string, string>> = {
  read_only: '只读',
  auto: '全自动',
  ask: '逐次询问',
};

export function AgentCenterView() {
  const {
    client,
    config,
    engines,
    activeWorkspaceId,
    selectWorkspace,
    dispatchResult,
    openChatRun,
    refreshEngineModels,
    reloadConfig,
    setView,
    agentsSubTab,
    setAgentsSubTab,
  } = useStudio();

  const mainTab = agentsSubTab;
  const setMainTab = setAgentsSubTab;
  const [scopeMode, setScopeMode] = useState<ScopeMode>('effective');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [showSystemPrompts, setShowSystemPrompts] = useState(false);
  const [query, setQuery] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(config?.agents[0]?.id ?? null);
  const [selectedAssetKey, setSelectedAssetKey] = useState<string | null>(null);
  const [targetWorkspaceId, setTargetWorkspaceId] = useState<string>('');
  const [overrideEngine, setOverrideEngine] = useState<EngineId | ''>('');
  const [overrideModel, setOverrideModel] = useState('');
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Modals
  const [agentModal, setAgentModal] = useState<{
    agent: AgentCatalogEntry | null;
    mode: 'preview' | 'edit';
  } | null>(null);
  const [assetModal, setAssetModal] = useState<{
    asset: ResolvedAssetItem | null;
    mode: 'preview' | 'edit';
  } | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const workspaces = config?.workspaces ?? [];
  const mergedAgents = config?.agents ?? [];
  const mergedFlows = config?.flows ?? [];
  const mergedAssets = config?.assets ?? [];
  const scopedFlowsCount = useMemo(() => {
    if (scopeMode === 'effective') return mergedFlows.length;
    return (config?.flowLayers?.[scopeMode] ?? mergedFlows.filter((f) => f.layer === scopeMode)).length;
  }, [scopeMode, mergedFlows, config?.flowLayers]);
  const promptOptions = useMemo(() => toPromptAssetLikes(mergedAssets), [mergedAssets]);

  const scopedAgents = useMemo(() => {
    if (scopeMode === 'effective') return mergedAgents;
    return config?.agentLayers?.[scopeMode] ?? mergedAgents.filter((a) => a.layer === scopeMode);
  }, [scopeMode, mergedAgents, config?.agentLayers]);

  const scopedAssets = useMemo(() => {
    if (scopeMode === 'effective') return mergedAssets;
    return config?.assetLayers?.[scopeMode] ?? mergedAssets.filter((a) => a.layer === scopeMode);
  }, [scopeMode, mergedAssets, config?.assetLayers]);

  const sysPromptCount = useMemo(
    () => scopedAssets.filter((a) => isSystemStrategyPrompt(a)).length,
    [scopedAssets],
  );

  const userVisibleAssets = useMemo(
    () => scopedAssets.filter((a) => showSystemPrompts || !isSystemStrategyPrompt(a)),
    [scopedAssets, showSystemPrompts],
  );

  const filteredAgents = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return scopedAgents;
    return scopedAgents.filter((a) =>
      [a.id, a.config?.name ?? '', a.config?.engine ?? '', a.config?.description ?? '']
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }, [scopedAgents, query]);

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return userVisibleAssets.filter((a) => {
      if (kindFilter !== 'all' && a.kind !== kindFilter) return false;
      if (!q) return true;
      return [a.id, getAssetTitle(a), summarizeAssetItem(a)].join(' ').toLowerCase().includes(q);
    });
  }, [userVisibleAssets, kindFilter, query]);

  useEffect(() => {
    if (!selectedAgentId && scopedAgents.length > 0) {
      setSelectedAgentId(scopedAgents[0]!.id);
    }
  }, [selectedAgentId, scopedAgents]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const inInput = el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);
      if (e.key === '/' && !inInput && !agentModal && !assetModal && !syncOpen && !importOpen) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [agentModal, assetModal, syncOpen, importOpen]);

  const flashToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  };

  const selectedAgent: AgentCatalogEntry | null =
    filteredAgents.find((a) => a.id === selectedAgentId) ?? filteredAgents[0] ?? null;

  const selection = selectedAgent ? `${selectedAgent.layer}:${selectedAgent.id}` : null;
  const previousSelection = useRef(selection);
  useEffect(() => {
    if (previousSelection.current === selection) return;
    previousSelection.current = selection;
    setOverrideEngine('');
    setOverrideModel('');
    setSelectedAssetKey(null);
  }, [selection]);

  const effectiveEngine = (overrideEngine || selectedAgent?.config?.engine || 'codex') as EngineId;
  const effectiveEngineMeta = engines.find((e) => e.id === effectiveEngine);
  const effectiveEngineAliases = config?.settings.engines[effectiveEngine]?.aliases;
  const effectiveEngineDefaults = config?.engineDefaults?.[effectiveEngine];

  const resolvedWsId = (targetWorkspaceId || activeWorkspaceId || workspaces[0]?.id || '') as
    | WorkspaceId
    | '';
  const activeWsObj = workspaces.find((w) => w.id === resolvedWsId);

  const agentAssets = useMemo(() => {
    if (!selectedAgent?.config?.assets) return [];
    const ref = selectedAgent.config.assets;
    const picked: ResolvedAssetItem[] = [];
    const pushIds = (kind: AssetKindKey, ids?: readonly string[]) => {
      for (const id of ids ?? []) {
        const hit = mergedAssets.find((a) => a.kind === kind && a.id === id);
        if (hit) picked.push(hit);
      }
    };
    pushIds('prompts', ref.prompts);
    pushIds('rules', ref.rules);
    pushIds('skills', ref.skills);
    pushIds('mcp', ref.mcp);
    return picked;
  }, [selectedAgent, mergedAssets]);

  const activeAsset = useMemo(() => {
    if (!selectedAssetKey) return agentAssets[0] ?? null;
    return agentAssets.find((a) => `${a.kind}:${a.id}` === selectedAssetKey) ?? agentAssets[0] ?? null;
  }, [selectedAssetKey, agentAssets]);

  const handleStartChat = async () => {
    if (!selectedAgent) return;
    if (!resolvedWsId) {
      setErrMsg('尚未配置工作区，请先到「工作区」页面添加任意本地目录。');
      return;
    }
    setBusy(true);
    setErrMsg(null);
    try {
      const rid = asRunId(`chat-${Date.now().toString(36)}`);
      const res = await dispatchResult({
        type: 'run.create',
        runId: rid,
        agentId: selectedAgent.id,
        workspaceId: resolvedWsId,
        title: `${selectedAgent.config?.name ?? selectedAgent.id} 对话`,
        ...(overrideEngine ? { engine: overrideEngine } : {}),
        ...(overrideModel.trim() ? { model: overrideModel.trim() } : {}),
      });
      if (!res.ok) {
        setErrMsg(`创建对话失败：${res.error.message}`);
        return;
      }
      openChatRun(rid);
    } finally {
      setBusy(false);
    }
  };

  const handleResetAgent = async (entry: AgentCatalogEntry) => {
    if (entry.layer === 'builtin') return;
    const res = await client.deleteConfig('agents', entry.id, entry.etag, entry.layer);
    if (!res.ok) {
      setErrMsg(`恢复默认失败：${res.error.message}`);
      return;
    }
    await reloadConfig();
    flashToast(`已移除「${LAYER_SHORT[entry.layer]}」覆写，恢复下层定义`);
  };

  const handleResetOrDeleteAsset = async (item: ResolvedAssetItem) => {
    if (item.layer === 'builtin') return;
    const res = await client.deleteConfig(
      'assets',
      `${item.kind}/${item.id}`,
      item.etag ?? item.sha256,
      item.layer,
    );
    if (!res.ok) {
      setErrMsg(`移除失败：${res.error.message}`);
      return;
    }
    await reloadConfig();
    flashToast(`已移除「${LAYER_SHORT[item.layer]}」层的 ${item.kind}/${item.id}`);
  };

  const countByKind = (k: KindFilter) =>
    k === 'all' ? userVisibleAssets.length : userVisibleAssets.filter((a) => a.kind === k).length;

  const renderLayerBadges = (layer: ConfigLayer, overridesLayers?: readonly ConfigLayer[]) => (
    <>
      <span className={`pill ${layer === 'workspace' ? 'accent' : layer === 'global' ? 'ask' : ''}`}>
        {LAYER_SHORT[layer]}
      </span>
      {overridesLayers && overridesLayers.length > 0 && (
        <span className="pill green">覆盖 {overridesLayers.map((l) => LAYER_SHORT[l]).join(' / ')}</span>
      )}
    </>
  );

  return (
    <div className="col" data-testid="agent-center-view" style={{ gap: 12 }}>
      {/* Unified Assets Center Header */}
      <h1 className="studio-page-title">
        {{ agents: '智能体', assets: '资产库', flows: '轻度流', assistant: '助理配置' }[mainTab]}
      </h1>
      <div className="card nan-hub-header">
        <div className="row" style={{ gap: 10 }}>
          <div className="nan-seg" role="tablist" aria-label="资产大类">
            <button
              type="button"
              role="tab"
              data-testid="hub-tab-agents"
              className={`nan-seg-btn ${mainTab === 'agents' ? 'active' : ''}`}
              onClick={() => {
                setMainTab('agents');
                setQuery('');
              }}
            >
              智能体 <span className="nan-seg-count">{scopedAgents.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="hub-tab-flows"
              className={`nan-seg-btn ${mainTab === 'flows' ? 'active' : ''}`}
              onClick={() => {
                setMainTab('flows');
                setQuery('');
              }}
            >
              轻度流 <span className="nan-seg-count">{scopedFlowsCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="hub-tab-assets"
              className={`nan-seg-btn ${mainTab === 'assets' ? 'active' : ''}`}
              onClick={() => {
                setMainTab('assets');
                setQuery('');
              }}
            >
              资产库 <span className="nan-seg-count">{userVisibleAssets.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="hub-tab-assistant"
              className={`nan-seg-btn ${mainTab === 'assistant' ? 'active' : ''}`}
              onClick={() => {
                setMainTab('assistant');
                setQuery('');
              }}
            >
              助理配置
            </button>
          </div>
          <span className="muted">
            {mainTab === 'agents'
              ? '查看智能体的执行配置、提示词和挂载资产。'
              : mainTab === 'flows'
                ? '编排并行与串行步骤，校验后在画布运行。'
                : mainTab === 'assets'
                  ? '查看生效来源，管理规则、技能、MCP 和提示词。'
                  : '配置工作区与全局统筹助理模型、策略提示词与默认行为'}
          </span>
        </div>

        {(mainTab === 'agents' || mainTab === 'flows' || mainTab === 'assets') && (
          <div className="row" style={{ gap: 8 }}>
            <div className="nan-seg" role="tablist" aria-label="作用域层级">
              {(
                [
                  ['effective', '生效视图（合并）'],
                  ['workspace', '工作区'],
                  ['global', '全局'],
                  ['builtin', '内置'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  role="tab"
                  data-testid={`scope-filter-${val}`}
                  className={`nan-seg-btn ${scopeMode === val ? 'active' : ''}`}
                  onClick={() => setScopeMode(val)}
                >
                  {label}
                </button>
              ))}
            </div>

            {workspaces.length > 0 && (
              <select
                aria-label="切换激活工作区"
                data-testid="hub-workspace-select"
                value={activeWorkspaceId ?? workspaces[0]?.id ?? ''}
                onChange={(e) => {
                  const wsId = e.target.value;
                  setTargetWorkspaceId(wsId);
                  void selectWorkspace(wsId ? asWorkspaceId(wsId) : null);
                }}
              >
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    工作区：{getWorkspaceDisplayName(w)}
                  </option>
                ))}
              </select>
            )}

            <button type="button" data-testid="agents-reload-btn" onClick={() => void reloadConfig()}>
              <IconRefresh />
              <span>刷新</span>
            </button>
          </div>
        )}
      </div>

      {/* Override & Hot-reload Guide */}
      {(mainTab === 'agents' || mainTab === 'flows' || mainTab === 'assets') && (
        <div className="nan-scope-strip" data-testid="assets-override-guide">
          <div className="row" style={{ gap: 6 }}>
            <span className="muted">优先级：</span>
            <span className="pill accent">1. 工作区 &lt;root&gt;/.ns/</span>
            <span className="muted">&gt;</span>
            <span className="pill ask">2. 全局 {config?.paths?.globalConfigDir ?? '~/.ns-dev/config'}</span>
            <span className="muted">&gt;</span>
            <span className="pill">3. 内置 builtin</span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <span className="led green" />
            <span className="mono muted">{config?.paths?.activeWorkspaceConfigDir ?? '未激活工作区'}</span>
            <span className="muted">· 文件监听热更新中</span>
          </div>
        </div>
      )}

      {workspaces.length === 0 && (
        <div className="notice-banner warn" data-testid="agents-no-workspace-notice">
          <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
            <span>尚未配置工作区：单聊和工作区级覆写需要绑定一个工作区目录。</span>
            <button type="button" className="btn-amber-outline" onClick={() => setView('workspaces')}>
              前往初始化工作区
            </button>
          </div>
        </div>
      )}

      {toast && (
        <div className="notice-banner warn" data-testid="hub-toast">
          <span>{toast}</span>
        </div>
      )}

      {errMsg && <div className="notice-banner error">{errMsg}</div>}

      {/* TAB 1: AGENTS */}
      {mainTab === 'agents' && (
        <div className="col" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="row">
              <input
                ref={searchInputRef}
                style={{ width: 250 }}
                placeholder="搜索智能体名称、ID 或引擎… (/)"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <span className="muted">共 {filteredAgents.length} 个智能体</span>
            </div>
            <button
              type="button"
              className="btn-amber-solid"
              data-testid="agent-create-btn"
              onClick={() => setAgentModal({ agent: null, mode: 'edit' })}
            >
              + 新建智能体
            </button>
          </div>

          <div className="agent-browser">
            <div className="card nan-table-card">
              {filteredAgents.length === 0 ? (
                <div className="empty-state-box" data-testid="agents-empty-state">
                  <strong>该作用域下暂无智能体</strong>
                  <p className="muted" style={{ margin: '6px 0 10px' }}>
                    可切换至「实际生效 / 内置」使用内置的「Studio
                    配置与答疑（studio-guide）」自动为当前工作区规划并创建专属智能体与轻度流，或点击右上角「+
                    新建智能体」。
                  </p>
                  {scopeMode !== 'effective' && (
                    <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
                      <button
                        type="button"
                        className="btn-amber-outline"
                        onClick={() => setScopeMode('effective')}
                      >
                        查看内置配置智能体
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <table className="nan-data-table">
                  <thead>
                    <tr>
                      <th>名称 & ID / 作用域与引用胶囊</th>
                      <th>引擎 & 解析模型</th>
                      <th>权限</th>
                      <th>挂载资产</th>
                      <th style={{ textAlign: 'right' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAgents.map((a) => {
                      const isSel = selectedAgent?.id === a.id && selectedAgent.layer === a.layer;
                      const refs = a.config ? findDynamicPromptRefs(a.config.persona) : [];
                      const brokenRefs = refs.filter((r) => {
                        if (r.parseError) return true;
                        const found = resolvePromptAssetById(r.ref, promptOptions);
                        if (!found) return true;
                        return !validatePromptFormatArgs(found.content, r.args).ok;
                      });
                      const canReset = a.layer !== 'builtin' && (a.overridesLayers?.length ?? 0) > 0;
                      return (
                        <tr
                          key={`${a.layer}:${a.id}`}
                          data-testid={`agent-item-${a.id}`}
                          className={`${isSel ? 'selected' : ''} ${a.status === 'invalid' || brokenRefs.length > 0 ? 'row-invalid' : ''}`}
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest('button')) return;
                            setSelectedAgentId(a.id);
                            setSelectedAssetKey(null);
                            setOverrideModel('');
                            setErrMsg(null);
                          }}
                        >
                          <td>
                            <div className="col" style={{ gap: 3 }}>
                              <div className="row" style={{ gap: 6 }}>
                                <button
                                  type="button"
                                  className="agent-pick"
                                  onClick={() => setSelectedAgentId(a.id)}
                                >
                                  {a.config?.name ?? a.id}
                                </button>
                                <span className="pill mono">{a.id}</span>
                                {renderLayerBadges(a.layer, a.overridesLayers)}
                                {refs.length > 0 && (
                                  <span className={`pill ${brokenRefs.length > 0 ? 'red' : 'green'}`}>
                                    {refs.length} 引用胶囊
                                    {brokenRefs.length > 0 ? ` (${brokenRefs.length} 异常)` : ''}
                                  </span>
                                )}
                              </div>
                              {a.config?.description && <span className="muted">{a.config.description}</span>}
                              {a.status === 'invalid' && (
                                <span className="pill red">
                                  {a.diagnostics.map((d) => d.message).join('；')}
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="col" style={{ gap: 4 }}>
                              <span className="pill">{a.config?.engine ?? '-'}</span>
                              <span
                                className={`pill ${
                                  a.config?.modelSource === 'fallback_default' ? 'accent' : ''
                                }`}
                              >
                                {a.config?.modelAlias
                                  ? `✦ ${a.config.modelAlias} → ${a.config.model}`
                                  : a.config?.modelSource === 'fallback_default'
                                    ? '引擎默认'
                                    : (a.config?.model ?? 'default')}
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className={`pill ${a.config?.permission.mode === 'auto' ? 'accent' : ''}`}>
                              {PERM_LABELS[a.config?.permission.mode ?? 'read_only'] ?? '-'}
                            </span>
                          </td>
                          <td>
                            <div className="row" style={{ gap: 4 }}>
                              <span className="pill">{a.config?.assets?.rules?.length ?? 0} 规则</span>
                              <span className="pill">{a.config?.assets?.skills?.length ?? 0} 技能</span>
                              <span className="pill">
                                {(a.config?.assets?.mcp?.length ?? 0) +
                                  (a.config?.assets?.prompts?.length ?? 0)}{' '}
                                MCP/提示
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                              <button
                                type="button"
                                className="btn-amber-outline"
                                data-testid={`agent-edit-btn-${a.id}`}
                                onClick={() => setAgentModal({ agent: a, mode: 'edit' })}
                              >
                                {a.layer === 'builtin' ? '派生覆盖' : '编辑'}
                              </button>
                              {canReset && (
                                <button type="button" onClick={() => void handleResetAgent(a)}>
                                  恢复默认
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Selected Agent Quick Launcher & Expanded Persona / Asset Inspector */}
            {selectedAgent && (
              <div className="card col" style={{ gap: 10 }} data-testid="agent-detail-card">
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                  <div className="row">
                    <strong className="section-title">
                      {selectedAgent.config?.name ?? selectedAgent.id}
                    </strong>
                    <span className="pill mono">{selectedAgent.id}</span>
                    {renderLayerBadges(selectedAgent.layer, selectedAgent.overridesLayers)}
                  </div>
                  <button
                    type="button"
                    data-testid="agent-edit-toggle-btn"
                    onClick={() => setAgentModal({ agent: selectedAgent, mode: 'edit' })}
                  >
                    编辑与挂载
                  </button>
                </div>

                {effectiveEngineDefaults?.error ? (
                  <div
                    className="notice-banner error row"
                    style={{ justifyContent: 'space-between' }}
                    data-testid="agent-engine-default-warning"
                  >
                    <span>
                      引擎 <span className="mono">{effectiveEngine}</span> 默认模型解析异常（
                      {effectiveEngineDefaults.error.code}）：{effectiveEngineDefaults.error.message}
                    </span>
                    <button type="button" onClick={() => setView('engines')}>
                      前往引擎与用量
                    </button>
                  </div>
                ) : (
                  effectiveEngineDefaults?.source === 'fallback_default' &&
                  !overrideModel.trim() &&
                  !(selectedAgent.config?.rawModel && !overrideEngine) && (
                    <div
                      className="notice-banner warn row"
                      style={{ justifyContent: 'space-between' }}
                      data-testid="agent-engine-default-warning"
                    >
                      <span>
                        请到「引擎与用量」为 <span className="mono">{effectiveEngine}</span>{' '}
                        配置默认模型（当前将按字面量 <span className="mono">default</span> 兜底）。
                      </span>
                      <button type="button" className="btn-amber-outline" onClick={() => setView('engines')}>
                        前往引擎与用量
                      </button>
                    </div>
                  )
                )}

                {/* Quick Chat Launch Bar */}
                <div className="card-subtle col" style={{ gap: 8 }}>
                  <strong style={{ fontSize: 12.5 }}>快速发起单聊（支持当次覆写工作区、引擎或模型）</strong>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <select
                      data-testid="agent-chat-workspace-select"
                      value={resolvedWsId}
                      onChange={(e) => setTargetWorkspaceId(e.target.value)}
                    >
                      {workspaces.length === 0 && <option value="">尚未配置工作区</option>}
                      {workspaces.map((w) => (
                        <option key={w.id} value={w.id}>
                          工作区：{getWorkspaceDisplayName(w)} ({w.id})
                        </option>
                      ))}
                    </select>

                    <select
                      data-testid="agent-chat-engine-select"
                      value={overrideEngine}
                      onChange={(e) => {
                        setOverrideEngine(e.target.value as EngineId | '');
                        setOverrideModel('');
                      }}
                    >
                      <option value="">默认引擎（{selectedAgent.config?.engine ?? 'codex'}）</option>
                      {engines.map((eng) => (
                        <option key={eng.id} value={eng.id}>
                          {eng.id} {eng.available ? '（已安装）' : '（未就绪）'}
                        </option>
                      ))}
                    </select>

                    <ModelSelect
                      testId="agent-chat-model-input"
                      style={{ minWidth: 220 }}
                      {...(effectiveEngineMeta ? { engineMeta: effectiveEngineMeta } : {})}
                      {...(effectiveEngineAliases ? { aliases: effectiveEngineAliases } : {})}
                      {...(effectiveEngineDefaults ? { configuredDefault: effectiveEngineDefaults } : {})}
                      value={overrideModel}
                      onChange={setOverrideModel}
                      refreshing={refreshingModels}
                      onRefreshModels={() => {
                        setRefreshingModels(true);
                        void refreshEngineModels(effectiveEngine).finally(() => setRefreshingModels(false));
                      }}
                    />

                    <button
                      type="button"
                      className="btn-amber-solid"
                      data-testid="agent-start-chat-btn"
                      disabled={busy || selectedAgent.status !== 'valid'}
                      onClick={() => void handleStartChat()}
                    >
                      {busy ? '创建中...' : '新对话'}
                    </button>
                  </div>
                </div>

                <div className="grid-2" style={{ gap: 12 }}>
                  <div className="col" style={{ gap: 6 }}>
                    <strong>系统提示词预览</strong>
                    {selectedAgent.config?.persona ? (
                      <AgentPromptPreview
                        template={selectedAgent.config.persona}
                        promptOptions={promptOptions}
                        {...(activeWsObj?.rootPath ? { workspacePath: activeWsObj.rootPath } : {})}
                        {...(activeWsObj ? { workspaceTitle: getWorkspaceDisplayName(activeWsObj) } : {})}
                      />
                    ) : (
                      <div className="muted">（无有效人设正文）</div>
                    )}
                  </div>

                  <div className="col" style={{ gap: 6 }} data-testid="asset-content-viewer">
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <strong>挂载资产（{agentAssets.length}）</strong>
                      {activeAsset && (
                        <button
                          type="button"
                          onClick={() => setAssetModal({ asset: activeAsset, mode: 'preview' })}
                        >
                          详情 / 编辑
                        </button>
                      )}
                    </div>
                    {agentAssets.length > 0 && (
                      <div className="row" style={{ flexWrap: 'wrap' }}>
                        {agentAssets.map((item) => {
                          const key = `${item.kind}:${item.id}`;
                          const active = activeAsset && `${activeAsset.kind}:${activeAsset.id}` === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              className={active ? 'btn-amber-outline' : ''}
                              onClick={() => setSelectedAssetKey(key)}
                            >
                              {item.kind} / {item.id}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {activeAsset ? (
                      activeAsset.kind === 'mcp' ? (
                        <pre className="asset-pre">{activeAsset.rawContent ?? activeAsset.content}</pre>
                      ) : (
                        <div className="asset-md-box" style={{ maxHeight: 220, overflow: 'auto' }}>
                          <MarkdownView text={activeAsset.content} />
                        </div>
                      )
                    ) : (
                      <div className="muted">暂无可预览的挂载资产。</div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: LITE FLOWS */}
      {mainTab === 'flows' && (
        <LiteFlowListPanel
          scopeMode={scopeMode}
          query={query}
          onQueryChange={setQuery}
          onFlashToast={flashToast}
        />
      )}

      {/* TAB 3: ASSETS */}
      {mainTab === 'assets' && (
        <div className="col" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="nan-seg" role="tablist">
                {(
                  [
                    ['all', '全部'],
                    ['rules', ASSET_KIND_LABELS.rules],
                    ['skills', ASSET_KIND_LABELS.skills],
                    ['mcp', ASSET_KIND_LABELS.mcp],
                    ['prompts', ASSET_KIND_LABELS.prompts],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    data-testid={`asset-kind-tab-${k}`}
                    className={`nan-seg-btn ${kindFilter === k ? 'active' : ''}`}
                    onClick={() => setKindFilter(k)}
                  >
                    {label} <span className="nan-seg-count">{countByKind(k)}</span>
                  </button>
                ))}
              </div>

              <label
                className={`nan-toggle-chip ${showSystemPrompts ? 'active' : ''}`}
                title="默认折叠内置系统策略提示词（orchestrator-* / worktype-*），减少列表噪音"
              >
                <input
                  type="checkbox"
                  data-testid="toggle-system-prompts"
                  checked={showSystemPrompts}
                  onChange={(e) => setShowSystemPrompts(e.target.checked)}
                />
                <span>显示系统策略 ({sysPromptCount})</span>
              </label>
            </div>

            <div className="row" style={{ flexWrap: 'wrap' }}>
              <input
                ref={searchInputRef}
                style={{ width: 220 }}
                placeholder="搜索资产名称、ID 或摘要… (/)"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button type="button" data-testid="assets-cli-import-btn" onClick={() => setImportOpen(true)}>
                ↓ 从 CLI 导入
              </button>
              <button
                type="button"
                className="btn-amber-outline"
                data-testid="assets-cli-sync-btn"
                onClick={() => setSyncOpen(true)}
              >
                ⇄ 同步到 CLI
              </button>
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="asset-create-btn"
                onClick={() => setAssetModal({ asset: null, mode: 'edit' })}
              >
                + 新建资产
              </button>
            </div>
          </div>

          <div className="card nan-table-card">
            {filteredAssets.length === 0 ? (
              <div className="empty-state-box">
                <strong>当前筛选下暂无资产条目</strong>
                <p className="muted">
                  可切换作用域/类型筛选，或新建带 {'{{:槽位}}'} 的 Prompt 资产供智能体引用。
                </p>
              </div>
            ) : (
              <table className="nan-data-table">
                <thead>
                  <tr>
                    <th>名称 & ID / 作用域</th>
                    <th>类型</th>
                    <th>摘要 / 槽位与生效范围</th>
                    <th style={{ textAlign: 'right' }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAssets.map((item) => {
                    const canReset = item.layer !== 'builtin' && (item.overridesLayers?.length ?? 0) > 0;
                    return (
                      <tr
                        key={`${item.layer}:${item.kind}:${item.id}`}
                        data-testid={`asset-row-${item.kind}-${item.id}`}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest('button')) return;
                          setAssetModal({ asset: item, mode: 'preview' });
                        }}
                      >
                        <td>
                          <div className="row" style={{ gap: 6 }}>
                            <strong>{getAssetTitle(item)}</strong>
                            <span className="pill mono">{item.id}</span>
                            {renderLayerBadges(item.layer, item.overridesLayers)}
                            {isSystemStrategyPrompt(item) && <span className="pill draft">系统策略</span>}
                            {item.status === 'invalid' && <span className="pill red">解析异常</span>}
                          </div>
                        </td>
                        <td>
                          <span className={`nan-kind-badge kind-${item.kind}`}>
                            {item.kind.toUpperCase()}
                          </span>
                        </td>
                        <td>
                          <span className="muted">{summarizeAssetItem(item)}</span>
                        </td>
                        <td>
                          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                            {item.layer === 'builtin' ? (
                              <button
                                type="button"
                                onClick={() => setAssetModal({ asset: item, mode: 'edit' })}
                              >
                                派生覆盖
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setAssetModal({ asset: item, mode: 'edit' })}
                                >
                                  编辑
                                </button>
                                <button type="button" onClick={() => void handleResetOrDeleteAsset(item)}>
                                  {canReset ? '恢复默认' : '删除'}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: ASSISTANT SETTINGS */}
      {mainTab === 'assistant' && (
        <AssistantSettingsView
          onOpenStudioGuide={() => {
            setScopeMode('effective');
            setQuery('');
            setSelectedAgentId(STUDIO_GUIDE_AGENT_ID);
            setMainTab('agents');
          }}
        />
      )}

      {/* Modals */}
      {config && (
        <AgentEditModal
          open={agentModal !== null}
          agent={agentModal?.agent ?? null}
          initialMode={agentModal?.mode ?? 'edit'}
          allAssets={mergedAssets}
          promptOptions={promptOptions}
          engines={engines}
          settings={config.settings}
          {...(config.engineDefaults ? { engineDefaults: config.engineDefaults } : {})}
          hasActiveWorkspace={Boolean(config.activeWorkspaceId)}
          {...(activeWsObj?.rootPath ? { workspacePath: activeWsObj.rootPath } : {})}
          {...(activeWsObj ? { workspaceTitle: getWorkspaceDisplayName(activeWsObj) } : {})}
          onClose={() => setAgentModal(null)}
          onSaved={(savedId) => {
            setAgentModal(null);
            setSelectedAgentId(savedId);
            flashToast(`已保存智能体 ${savedId}.md`);
          }}
        />
      )}

      <AssetDetailModal
        open={assetModal !== null}
        asset={assetModal?.asset ?? null}
        defaultKind={kindFilter === 'all' ? 'prompts' : kindFilter}
        initialMode={assetModal?.mode ?? 'preview'}
        {...(config?.assetLayers ? { assetLayers: config.assetLayers } : {})}
        hasActiveWorkspace={Boolean(config?.activeWorkspaceId)}
        onClose={() => setAssetModal(null)}
        onSaved={() => {
          setAssetModal(null);
          flashToast('资产已保存并热更新');
        }}
      />

      <CliAssetSyncModal
        open={syncOpen}
        assets={mergedAssets}
        activeWorkspaceId={activeWorkspaceId ?? config?.activeWorkspaceId ?? null}
        onClose={() => setSyncOpen(false)}
        onApplied={(msg) => {
          setSyncOpen(false);
          flashToast(msg);
        }}
      />

      <CliAssetImportModal
        open={importOpen}
        activeWorkspaceId={activeWorkspaceId ?? config?.activeWorkspaceId ?? null}
        onClose={() => setImportOpen(false)}
        onImported={(msg) => {
          setImportOpen(false);
          flashToast(msg);
        }}
      />
    </div>
  );
}

import type {
  AgentCatalogEntry,
  AssetKindKey,
  EngineId,
  PromptAssetLike,
  ResolvedAssetItem,
  WorkspaceId,
} from '@nan-studio/protocol';
import { asAgentId, asRunId, asWorkspaceId, getWorkspaceDisplayName } from '@nan-studio/protocol';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { AgentChatLauncher } from './AgentChatLauncher.js';
import { AgentConfigTabs } from './AgentConfigTabs.js';
import {
  type AgentSourceFilter,
  agentWorkbenchReducer,
  buildChatLaunchIntent,
  createInitialWorkbenchState,
  filterWorkbenchAgents,
  isDetailModeDirty,
  resolveSelectedAgent,
} from './agentWorkbenchState.js';
import { LAYER_LABELS, LAYER_SHORT, serializeAgentMarkdown } from './assetFormatters.js';

export interface AgentWorkbenchProps {
  readonly promptOptions: readonly PromptAssetLike[];
  readonly externalSelectAgentId: string | null;
  readonly onExternalSelectConsumed: () => void;
  readonly modalOpen: boolean;
  readonly onOpenAssetModal: (asset: ResolvedAssetItem) => void;
  readonly onFlashToast: (msg: string) => void;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

type PendingLeaveAction =
  | { readonly kind: 'cancel_edit' }
  | { readonly kind: 'mobile_back' }
  | { readonly kind: 'select_agent'; readonly agent: AgentCatalogEntry };

export function AgentWorkbench({
  promptOptions,
  externalSelectAgentId,
  onExternalSelectConsumed,
  modalOpen,
  onOpenAssetModal,
  onFlashToast,
  onDirtyChange,
}: AgentWorkbenchProps) {
  const {
    client,
    config,
    engines,
    activeWorkspaceId,
    dispatchResult,
    openChatRun,
    refreshEngineModels,
    reloadConfig,
    setView,
  } = useStudio();

  const mergedAgents = config?.agents ?? [];
  const mergedAssets = config?.assets ?? [];
  const workspaces = config?.workspaces ?? [];
  const hasActiveWorkspace = Boolean(config?.activeWorkspaceId);

  const [state, dispatch] = useReducer(
    agentWorkbenchReducer,
    mergedAgents[0] ?? null,
    createInitialWorkbenchState,
  );
  const [busy, setBusy] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [pendingLeave, setPendingLeave] = useState<PendingLeaveAction | null>(null);
  const [targetWsCheck, setTargetWsCheck] = useState<{
    readonly status: 'checking' | 'ok' | 'missing' | 'invalid';
    readonly agent?: AgentCatalogEntry;
    readonly diagnostic?: string;
  }>({ status: 'ok' });

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const scopedAgents = useMemo(() => {
    if (state.sourceFilter === 'effective') return mergedAgents;
    return (
      config?.agentLayers?.[state.sourceFilter] ?? mergedAgents.filter((a) => a.layer === state.sourceFilter)
    );
  }, [state.sourceFilter, mergedAgents, config?.agentLayers]);

  const filteredAgents = useMemo(
    () => filterWorkbenchAgents(scopedAgents, state.query),
    [scopedAgents, state.query],
  );

  const selectedAgent = useMemo(
    () => resolveSelectedAgent(filteredAgents, state.selected),
    [filteredAgents, state.selected],
  );

  // Sync resolved selection whenever filteredAgents changes (also enforces CHAT-E01 on hit change)
  useEffect(() => {
    dispatch({ type: 'sync_selection', resolved: selectedAgent });
  }, [selectedAgent]);

  // Handle external navigation (e.g. from AssistantSettingsView or after create-new)
  useEffect(() => {
    if (!externalSelectAgentId) return;
    const target =
      mergedAgents.find((a) => a.id === externalSelectAgentId) ??
      filteredAgents.find((a) => a.id === externalSelectAgentId);
    if (target) {
      if (state.sourceFilter !== 'effective' && target.layer !== state.sourceFilter) {
        dispatch({ type: 'set_source_filter', sourceFilter: 'effective' });
      }
      dispatch({ type: 'set_query', query: '' });
      dispatch({ type: 'select_agent', agent: target, mobilePane: 'detail' });
      onExternalSelectConsumed();
    }
  }, [externalSelectAgentId, mergedAgents, filteredAgents, state.sourceFilter, onExternalSelectConsumed]);

  // '/' shortcut to focus search input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const inInput = el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);
      if (e.key === '/' && !inInput && !modalOpen) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen]);

  const resolvedWsId = (activeWorkspaceId ?? config?.activeWorkspaceId ?? workspaces[0]?.id ?? '') as
    | WorkspaceId
    | '';
  const activeWsObj = workspaces.find((w) => w.id === resolvedWsId);

  const displayAgent = state.detailMode.kind === 'edit' ? state.detailMode.sourceAgent : selectedAgent;

  // Architecture A-2: Validate target workspace agent snapshot when temporary workspace differs
  useEffect(() => {
    const targetWs = state.tempLaunch.workspaceId;
    if (!state.tempLaunch.open || !displayAgent || !targetWs || targetWs === resolvedWsId) {
      setTargetWsCheck({ status: 'ok' });
      return;
    }
    let cancelled = false;
    setTargetWsCheck({ status: 'checking' });
    void client.getConfigSnapshot(asWorkspaceId(targetWs)).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setTargetWsCheck({ status: 'invalid', diagnostic: res.error.message });
        return;
      }
      const hit = res.value.agents.find((a) => a.id === displayAgent.id);
      if (!hit) {
        setTargetWsCheck({ status: 'missing' });
        return;
      }
      if (hit.status !== 'valid') {
        setTargetWsCheck({
          status: 'invalid',
          agent: hit,
          diagnostic: hit.diagnostics.map((d) => d.message).join('；'),
        });
        return;
      }
      setTargetWsCheck({ status: 'ok', agent: hit });
    });
    return () => {
      cancelled = true;
    };
  }, [state.tempLaunch.open, state.tempLaunch.workspaceId, resolvedWsId, displayAgent, client]);

  const agentAssets = useMemo(() => {
    if (!displayAgent?.config?.assets) return [];
    const ref = displayAgent.config.assets;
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
  }, [displayAgent, mergedAssets]);

  const activeAsset = useMemo(() => {
    if (!state.selectedAssetKey) return agentAssets[0] ?? null;
    return agentAssets.find((a) => `${a.kind}:${a.id}` === state.selectedAssetKey) ?? agentAssets[0] ?? null;
  }, [state.selectedAssetKey, agentAssets]);

  const effectiveCounterpart = useMemo(() => {
    if (!displayAgent || state.sourceFilter === 'effective') return null;
    const eff = mergedAgents.find((a) => a.id === displayAgent.id);
    if (!eff || eff.layer === displayAgent.layer) return null;
    return eff;
  }, [displayAgent, state.sourceFilter, mergedAgents]);

  const launchTargetAgent = effectiveCounterpart ?? displayAgent;

  const effectiveEngine = ((state.tempLaunch.open && state.tempLaunch.engine) ||
    (state.tempLaunch.open && targetWsCheck.status === 'ok' && targetWsCheck.agent?.config?.engine) ||
    launchTargetAgent?.config?.engine ||
    'codex') as EngineId;
  const effectiveEngineDefaults = config?.engineDefaults?.[effectiveEngine];

  const isEditing = state.detailMode.kind === 'edit';
  const editDraft = state.detailMode.kind === 'edit' ? state.detailMode.draft : null;
  const isDirty = isDetailModeDirty(state.detailMode);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const targetLayerHasConflict = useMemo(() => {
    if (state.detailMode.kind !== 'edit') return false;
    const { sourceLayer, agentId, draft } = state.detailMode;
    if (sourceLayer === draft.layer) return false;
    return Boolean(config?.agentLayers?.[draft.layer]?.some((a) => a.id === agentId));
  }, [state.detailMode, config?.agentLayers]);

  const executeLaunch = async (mode: 'default' | 'temporary') => {
    if (!launchTargetAgent) return;
    const targetWs = (
      mode === 'temporary' && state.tempLaunch.workspaceId ? state.tempLaunch.workspaceId : resolvedWsId
    ) as WorkspaceId | '';
    if (!targetWs) {
      setErrMsg('尚未配置工作区，请先到「工作区」页面添加任意本地目录。');
      return;
    }
    const intent = buildChatLaunchIntent({
      mode,
      workspaceId: targetWs,
      agentId: asAgentId(launchTargetAgent.id),
      tempLaunch: state.tempLaunch,
    });
    setBusy(true);
    setErrMsg(null);
    try {
      const rid = asRunId(`chat-${Date.now().toString(36)}`);
      const res = await dispatchResult({
        type: 'run.create',
        runId: rid,
        agentId: intent.agentId,
        workspaceId: intent.workspaceId,
        title: `${launchTargetAgent.config?.name ?? launchTargetAgent.id} 对话`,
        ...(intent.kind === 'temporary' && intent.engine ? { engine: intent.engine } : {}),
        ...(intent.kind === 'temporary' && intent.model ? { model: intent.model } : {}),
      });
      if (!res.ok) {
        setErrMsg(`创建对话失败：${res.error.message}`);
        return;
      }
      dispatch({ type: 'toggle_temp_launch', open: false });
      openChatRun(rid);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async () => {
    if (state.detailMode.kind !== 'edit') return;
    const { draft, sourceAgent, sourceWorkspaceId, sourceEtag, sourceLayer, agentId } = state.detailMode;
    if (draft.layer === 'workspace' && sourceWorkspaceId !== resolvedWsId) {
      setErrMsg('当前激活工作区已变更，为避免误写入其他工作区，请取消后重新进入编辑。');
      return;
    }
    if (!draft.name.trim() || !draft.persona.trim()) {
      setErrMsg('智能体名称与人设正文均不能为空。');
      return;
    }
    setBusy(true);
    setErrMsg(null);
    try {
      const md = serializeAgentMarkdown({
        schemaVersion: sourceAgent.config?.schemaVersion ?? 1,
        name: draft.name.trim(),
        engine: draft.engine,
        ...(draft.model.trim() ? { model: draft.model.trim() } : {}),
        permission: draft.permission,
        ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
        ...(sourceAgent.config?.studioAccess ? { studioAccess: sourceAgent.config.studioAccess } : {}),
        ...(draft.requiredLocks.length > 0 ? { requiredLocks: [...draft.requiredLocks] } : {}),
        assets: {
          rules: [...draft.assets.rules],
          skills: [...draft.assets.skills],
          mcp: [...draft.assets.mcp],
          prompts: [...draft.assets.prompts],
        },
        ...(sourceAgent.config?.tags ? { tags: sourceAgent.config.tags } : {}),
        persona: draft.persona,
      });
      const existingTarget = config?.agentLayers?.[draft.layer]?.find((a) => a.id === agentId);
      const ifMatch = sourceLayer === draft.layer ? sourceEtag : (existingTarget?.etag ?? '*');
      const res = await client.putConfig('agents', agentId, md, ifMatch, draft.layer);
      if (!res.ok) {
        setErrMsg(`保存失败（${res.error.code}）：${res.error.message}`);
        return;
      }
      await reloadConfig();
      dispatch({ type: 'saved_edit', savedId: agentId, savedLayer: draft.layer });
      setPendingLeave(null);
      onFlashToast(`已保存智能体 ${agentId}.md`);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteOrReset = async (entry: AgentCatalogEntry) => {
    if (entry.layer === 'builtin') return;
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await client.deleteConfig('agents', entry.id, entry.etag, entry.layer);
      if (!res.ok) {
        setErrMsg(`操作失败：${res.error.message}`);
        return;
      }
      await reloadConfig();
      const hasLower = (entry.overridesLayers?.length ?? 0) > 0;
      onFlashToast(
        hasLower
          ? `已移除「${LAYER_SHORT[entry.layer]}」覆写，恢复下层定义`
          : `已删除自定义智能体 ${entry.id}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const requestSelectAgent = (agent: AgentCatalogEntry) => {
    if (isEditing && isDirty) {
      setPendingLeave({ kind: 'select_agent', agent });
      return;
    }
    setErrMsg(null);
    setPendingLeave(null);
    dispatch({ type: 'select_agent', agent, mobilePane: 'detail' });
  };

  const requestCancelEdit = () => {
    if (isDirty) {
      setPendingLeave({ kind: 'cancel_edit' });
      return;
    }
    setErrMsg(null);
    setPendingLeave(null);
    dispatch({ type: 'cancel_edit' });
  };

  const requestMobileBack = () => {
    if (isEditing && isDirty) {
      setPendingLeave({ kind: 'mobile_back' });
      return;
    }
    if (isEditing) {
      dispatch({ type: 'cancel_edit' });
    }
    dispatch({ type: 'set_mobile_pane', pane: 'list' });
  };

  const confirmLeave = () => {
    if (!pendingLeave) return;
    setErrMsg(null);
    if (pendingLeave.kind === 'cancel_edit') {
      dispatch({ type: 'cancel_edit' });
    } else if (pendingLeave.kind === 'mobile_back') {
      dispatch({ type: 'cancel_edit' });
      dispatch({ type: 'set_mobile_pane', pane: 'list' });
    } else {
      dispatch({ type: 'select_agent', agent: pendingLeave.agent, mobilePane: 'detail' });
    }
    setPendingLeave(null);
  };

  const detailTab =
    state.detailMode.kind === 'view' || state.detailMode.kind === 'edit' ? state.detailMode.tab : 'basic';

  return (
    <div className="col" style={{ gap: 10 }}>
      {pendingLeave && (
        <div
          className="notice-banner warn row"
          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
          data-testid="agent-discard-confirm"
        >
          <span>当前有未保存的编辑内容，确定放弃改动吗？</span>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" onClick={() => setPendingLeave(null)}>
              继续编辑
            </button>
            <button
              type="button"
              className="btn-amber-outline"
              data-testid="agent-discard-confirm-btn"
              onClick={confirmLeave}
            >
              放弃改动
            </button>
          </div>
        </div>
      )}

      <div
        className={`agent-browser agent-workbench ${state.mobilePane === 'detail' ? 'mobile-detail-active' : 'mobile-list-active'}`}
        data-testid="agent-workbench"
      >
        {/* Left 25% Roster */}
        <aside className="card agent-roster-pane col" data-testid="agent-roster-pane">
          <div className="agent-roster-controls col" style={{ gap: 8 }}>
            <input
              ref={searchInputRef}
              data-testid="agent-search-input"
              placeholder="搜索名称、描述或引擎… (/)"
              value={state.query}
              onChange={(e) => dispatch({ type: 'set_query', query: e.target.value })}
            />
            <select
              aria-label="按来源筛选智能体"
              data-testid="agent-source-filter"
              value={state.sourceFilter}
              onChange={(e) =>
                dispatch({
                  type: 'set_source_filter',
                  sourceFilter: e.target.value as AgentSourceFilter,
                })
              }
            >
              <option value="effective">来源：全部生效</option>
              <option value="workspace">来源：工作区</option>
              <option value="global">来源：全局</option>
              <option value="builtin">来源：内置</option>
            </select>
          </div>

          {filteredAgents.length === 0 ? (
            <div className="empty-state-box" data-testid="agents-empty-state">
              <strong>暂无匹配智能体</strong>
              <p className="muted" style={{ margin: '6px 0 10px' }}>
                请调整搜索关键词或切换来源筛选。
              </p>
              {(state.query || state.sourceFilter !== 'effective') && (
                <button
                  type="button"
                  className="btn-amber-outline"
                  data-testid="agents-reset-filter-btn"
                  onClick={() => {
                    dispatch({ type: 'set_query', query: '' });
                    dispatch({ type: 'set_source_filter', sourceFilter: 'effective' });
                  }}
                >
                  查看全部生效
                </button>
              )}
            </div>
          ) : (
            <div className="agent-roster-list" role="listbox" aria-label="智能体列表">
              {filteredAgents.map((a) => {
                const isSel = selectedAgent?.id === a.id && selectedAgent.layer === a.layer;
                return (
                  <button
                    key={`${a.layer}:${a.id}`}
                    type="button"
                    role="option"
                    aria-selected={isSel}
                    data-testid={`agent-item-${a.id}`}
                    className={`agent-roster-item ${isSel ? 'selected' : ''} ${a.status === 'invalid' ? 'row-invalid' : ''}`}
                    onClick={() => requestSelectAgent(a)}
                  >
                    <div className="agent-roster-item-title">{a.config?.name ?? a.id}</div>
                    {a.config?.description && (
                      <div className="agent-roster-item-desc muted">{a.config.description}</div>
                    )}
                    <div className="agent-roster-item-meta row">
                      <span
                        className={`pill ${a.layer === 'workspace' ? 'accent' : a.layer === 'global' ? 'ask' : ''}`}
                      >
                        {LAYER_SHORT[a.layer]}
                      </span>
                      <span className="pill">{a.config?.engine ?? '-'}</span>
                      {a.status === 'invalid' && <span className="pill red">异常</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right 75% Detail / Edit */}
        <section className="card agent-detail-pane col" data-testid="agent-detail-card">
          {!displayAgent ? (
            <div className="empty-state-box" data-testid="agent-detail-empty">
              <strong>选择或新建智能体</strong>
              <p className="muted" style={{ margin: '6px 0 0' }}>
                在左侧列表中选择一个智能体查看详情，或点击右上角「+ 新建智能体」。
              </p>
            </div>
          ) : (
            <>
              <div className="agent-detail-mobile-back">
                <button type="button" data-testid="agent-mobile-back-btn" onClick={requestMobileBack}>
                  ← 返回列表
                </button>
              </div>

              <div className="agent-detail-header">
                <div className="agent-detail-identity col" style={{ gap: 6 }}>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <h2 className="agent-detail-title">{displayAgent.config?.name ?? displayAgent.id}</h2>
                    <button
                      type="button"
                      className={`pill agent-lineage-trigger ${displayAgent.layer === 'workspace' ? 'accent' : displayAgent.layer === 'global' ? 'ask' : ''}`}
                      data-testid="agent-lineage-toggle"
                      aria-expanded={state.lineageOpen}
                      onClick={() => dispatch({ type: 'toggle_lineage' })}
                    >
                      {LAYER_SHORT[displayAgent.layer]}
                      {displayAgent.overridesLayers && displayAgent.overridesLayers.length > 0
                        ? ' · 已覆盖 ▾'
                        : ' ▾'}
                    </button>
                  </div>
                  {displayAgent.config?.description && (
                    <p className="agent-detail-desc muted">{displayAgent.config.description}</p>
                  )}
                </div>

                <div className="agent-detail-actions row" style={{ gap: 8 }}>
                  {isEditing ? (
                    <>
                      <button
                        type="button"
                        data-testid="agent-edit-cancel-btn"
                        disabled={busy}
                        onClick={requestCancelEdit}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn-amber-solid"
                        data-testid="agent-edit-save-btn"
                        disabled={busy}
                        onClick={() => void handleSaveEdit()}
                      >
                        {busy ? '保存中…' : editDraft ? `保存到${LAYER_SHORT[editDraft.layer]}` : '保存'}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid={`agent-edit-btn-${displayAgent.id}`}
                        onClick={() => {
                          setErrMsg(null);
                          dispatch({
                            type: 'enter_edit',
                            agent: displayAgent,
                            hasActiveWorkspace,
                            sourceWorkspaceId: resolvedWsId,
                          });
                        }}
                      >
                        {displayAgent.layer === 'builtin' ? '自定义到工作区' : '编辑'}
                      </button>
                      {config && launchTargetAgent && (
                        <AgentChatLauncher
                          agent={launchTargetAgent}
                          {...(state.tempLaunch.open && targetWsCheck.agent
                            ? { targetAgent: targetWsCheck.agent }
                            : {})}
                          workspaces={workspaces}
                          resolvedWorkspaceId={resolvedWsId}
                          targetWorkspaceStatus={targetWsCheck.status}
                          {...(targetWsCheck.diagnostic
                            ? { targetWorkspaceDiagnostic: targetWsCheck.diagnostic }
                            : {})}
                          engines={engines}
                          settings={config.settings}
                          {...(config.engineDefaults ? { engineDefaults: config.engineDefaults } : {})}
                          tempLaunch={state.tempLaunch}
                          busy={busy}
                          refreshingModels={refreshingModels}
                          onToggleOpen={(open) =>
                            dispatch({
                              type: 'toggle_temp_launch',
                              ...(open !== undefined ? { open } : {}),
                            })
                          }
                          onChangeWorkspace={(workspaceId) =>
                            dispatch({ type: 'set_temp_workspace', workspaceId })
                          }
                          onChangeEngine={(engine) => dispatch({ type: 'set_temp_engine', engine })}
                          onChangeModel={(model) => dispatch({ type: 'set_temp_model', model })}
                          onRefreshModels={(eng) => {
                            setRefreshingModels(true);
                            void refreshEngineModels(eng).finally(() => setRefreshingModels(false));
                          }}
                          onLaunchDefault={() => void executeLaunch('default')}
                          onLaunchTemporary={() => void executeLaunch('temporary')}
                        />
                      )}
                    </>
                  )}
                </div>
              </div>

              {state.lineageOpen && (
                <div className="card-subtle agent-lineage-panel row" data-testid="agent-lineage-panel">
                  <div className="col" style={{ gap: 4 }}>
                    <span style={{ fontSize: 12.5 }}>
                      当前来源：<strong>{LAYER_LABELS[displayAgent.layer]}</strong>
                      {displayAgent.overridesLayers && displayAgent.overridesLayers.length > 0 && (
                        <span className="muted">
                          {' '}
                          · 已覆盖 {displayAgent.overridesLayers.map((l) => LAYER_SHORT[l]).join('、')}
                        </span>
                      )}
                    </span>
                    {displayAgent.layer === 'builtin' && (
                      <span className="muted" style={{ fontSize: 12 }}>
                        内置智能体只读，可点击「自定义到工作区」生成覆盖配置。
                      </span>
                    )}
                  </div>
                  {displayAgent.layer !== 'builtin' && !isEditing && (
                    <button
                      type="button"
                      data-testid="agent-reset-or-delete-btn"
                      disabled={busy}
                      onClick={() => void handleDeleteOrReset(displayAgent)}
                    >
                      {(displayAgent.overridesLayers?.length ?? 0) > 0 ? '恢复默认' : '删除'}
                    </button>
                  )}
                </div>
              )}

              {effectiveCounterpart && (
                <div
                  className={`notice-banner ${effectiveCounterpart.status === 'invalid' ? 'error' : 'warn'}`}
                  data-testid="agent-shadowed-notice"
                >
                  当前正在查看「{LAYER_SHORT[displayAgent.layer]}」层定义；实际发起对话将使用「
                  {LAYER_SHORT[effectiveCounterpart.layer]}」层的生效配置
                  {effectiveCounterpart.status === 'invalid'
                    ? `（该生效配置异常，已禁用发起：${effectiveCounterpart.diagnostics.map((d) => d.message).join('；')}）`
                    : '。'}
                </div>
              )}

              {errMsg && (
                <div className="notice-banner error" data-testid="agent-workbench-error">
                  {errMsg}
                </div>
              )}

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
                !(state.tempLaunch.open && state.tempLaunch.model.trim()) &&
                !(
                  launchTargetAgent?.config?.rawModel && !(state.tempLaunch.open && state.tempLaunch.engine)
                ) && (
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

              {config && (
                <AgentConfigTabs
                  agent={displayAgent}
                  activeTab={detailTab}
                  onTabChange={(tab) => dispatch({ type: 'set_detail_tab', tab })}
                  mode={isEditing ? 'edit' : 'view'}
                  draft={editDraft}
                  onDraftChange={(patch) => dispatch({ type: 'update_draft', patch })}
                  allAssets={mergedAssets}
                  agentAssets={agentAssets}
                  activeAsset={activeAsset}
                  onSelectAssetKey={(key) => dispatch({ type: 'select_asset_key', key })}
                  onOpenAssetModal={onOpenAssetModal}
                  onRequestEditAssets={() => {
                    dispatch({
                      type: 'enter_edit',
                      agent: displayAgent,
                      hasActiveWorkspace,
                      sourceWorkspaceId: resolvedWsId,
                    });
                    dispatch({ type: 'set_detail_tab', tab: 'assets' });
                  }}
                  promptOptions={promptOptions}
                  engines={engines}
                  settings={config.settings}
                  {...(config.engineDefaults ? { engineDefaults: config.engineDefaults } : {})}
                  hasActiveWorkspace={hasActiveWorkspace}
                  {...(activeWsObj ? { activeWorkspace: activeWsObj } : {})}
                  {...(activeWsObj?.rootPath ? { workspacePath: activeWsObj.rootPath } : {})}
                  {...(activeWsObj ? { workspaceTitle: getWorkspaceDisplayName(activeWsObj) } : {})}
                  targetLayerHasConflict={targetLayerHasConflict}
                />
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

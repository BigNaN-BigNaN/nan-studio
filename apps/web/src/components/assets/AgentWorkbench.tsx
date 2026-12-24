import type {
  AgentCatalogEntry,
  PromptAssetLike,
  ResolvedAssetItem,
  WorkspaceId,
} from '@nan-studio/protocol';
import { asAgentId, asRunId, asWorkspaceId, getWorkspaceDisplayName } from '@nan-studio/protocol';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { describeModel } from '../ModelSelect.js';
import { AgentChatLauncher } from './AgentChatLauncher.js';
import { AgentEditModal } from './AgentEditModal.js';
import {
  type AgentSourceFilter,
  agentWorkbenchReducer,
  buildChatLaunchIntent,
  createInitialWorkbenchState,
  filterWorkbenchAgents,
  resolveSelectedAgent,
} from './agentWorkbenchState.js';
import { LAYER_SHORT, serializeAgentMarkdown } from './assetFormatters.js';

export interface AgentWorkbenchProps {
  readonly promptOptions: readonly PromptAssetLike[];
  readonly externalSelectAgentId: string | null;
  readonly onExternalSelectConsumed: () => void;
  readonly modalOpen: boolean;
  readonly onOpenAssetModal: (asset: ResolvedAssetItem) => void;
  readonly onFlashToast: (msg: string) => void;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

export function AgentWorkbench({
  promptOptions,
  externalSelectAgentId,
  onExternalSelectConsumed,
  modalOpen,
  onOpenAssetModal,
  onDirtyChange,

  onFlashToast,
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
  const [confirmRemove, setConfirmRemove] = useState<AgentCatalogEntry | null>(null);
  const [dialog, setDialog] = useState<{ agent: AgentCatalogEntry; mode: 'preview' | 'edit' } | null>(null);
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

  useEffect(() => {
    dispatch({ type: 'sync_selection', resolved: selectedAgent });
  }, [selectedAgent]);

  // Handle external navigation (e.g. from AssistantSettingsView or after create-new)
  useEffect(() => {
    if (!externalSelectAgentId || dialog) return;
    const target =
      mergedAgents.find((a) => a.id === externalSelectAgentId) ??
      filteredAgents.find((a) => a.id === externalSelectAgentId);
    if (target) {
      if (state.sourceFilter !== 'effective' && target.layer !== state.sourceFilter) {
        dispatch({ type: 'set_source_filter', sourceFilter: 'effective' });
      }
      dispatch({ type: 'set_query', query: '' });
      setDialog({ agent: target, mode: 'preview' });
      onExternalSelectConsumed();
    }
  }, [
    externalSelectAgentId,
    mergedAgents,
    filteredAgents,
    state.sourceFilter,
    onExternalSelectConsumed,
    dialog,
  ]);

  // '/' shortcut to focus search input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const inInput = el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);
      if (e.key === '/' && !inInput && !modalOpen && !dialog) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, dialog]);

  const resolvedWsId = (activeWorkspaceId ?? config?.activeWorkspaceId ?? workspaces[0]?.id ?? '') as
    | WorkspaceId
    | '';
  const activeWsObj = workspaces.find((w) => w.id === resolvedWsId);

  const displayAgent = selectedAgent;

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

  const executeLaunch = async (mode: 'default' | 'temporary', launchTargetAgent: AgentCatalogEntry) => {
    if (busy) return;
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
        ...(intent.kind === 'temporary' && intent.modelConfig ? { modelConfig: intent.modelConfig } : {}),
        ...(intent.kind === 'temporary' && intent.model ? { model: intent.model } : {}),
      });
      if (!res.ok) {
        setErrMsg(`创建对话失败：${res.error.message}`);
        return;
      }
      dispatch({ type: 'toggle_temp_launch', open: false });
      openChatRun(rid);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : '创建对话失败');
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

  async function switchProfile(agent: AgentCatalogEntry, id: string) {
    const c = agent.config;
    const plans = c?.modelProfiles;
    const selected = plans?.profiles.find((p) => p.id === id);
    if (!c || !plans || !selected || busy || selected.id === plans.activeProfileId) return;
    const layer = agent.layer === 'builtin' ? (hasActiveWorkspace ? 'workspace' : 'global') : agent.layer;
    if (layer !== agent.layer && config?.agentLayers?.[layer]?.some((a) => a.id === agent.id)) {
      setErrMsg('目标层已有同名智能体，请在生效列表切换方案');
      return;
    }
    setBusy(true);
    setErrMsg(null);
    try {
      const md = serializeAgentMarkdown({
        schemaVersion: c.schemaVersion,
        name: c.name,
        engine: selected.engine,
        modelProfiles: { ...plans, activeProfileId: selected.id },
        ...(selected.modelConfig.model ? { model: selected.modelConfig.model } : {}),
        permission: c.permission.mode,
        ...(c.description ? { description: c.description } : {}),
        ...(c.studioAccess ? { studioAccess: c.studioAccess } : {}),
        ...(c.requiredLocks ? { requiredLocks: c.requiredLocks } : {}),
        ...(c.assets ? { assets: c.assets } : {}),
        ...(c.tags ? { tags: c.tags } : {}),
        persona: c.persona,
      });
      const result = await client.putConfig(
        'agents',
        agent.id,
        md,
        agent.layer === layer ? agent.etag : '*',
        layer,
      );
      if (!result.ok) {
        setErrMsg(
          result.error.code === 'CONFIG_CONFLICT' ? '配置已更新，请重新加载后再切换' : result.error.message,
        );
        return;
      }
      await reloadConfig();
      onFlashToast(`已切换到「${selected.name}」，将在新对话和新工作中生效`);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : '切换失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  if (!config) return null;
  return (
    <div className="agent-directory" data-testid="agent-workbench">
      {confirmRemove && (
        <div className="modal-backdrop" role="alertdialog" aria-modal="true">
          <div className="card col" style={{ maxWidth: '95vw', gap: 14, overflowWrap: 'anywhere' }}>
            <strong>
              移除「{confirmRemove.id}」的{LAYER_SHORT[confirmRemove.layer]}定义？
            </strong>
            <div className="row">
              <button type="button" onClick={() => setConfirmRemove(null)}>
                取消
              </button>
              <button
                type="button"
                data-testid="agent-confirm-remove"
                disabled={busy}
                onClick={() => {
                  void handleDeleteOrReset(confirmRemove);
                  setConfirmRemove(null);
                }}
              >
                确认移除
              </button>
            </div>
          </div>
        </div>
      )}
      {errMsg && (
        <div role="alert" className="notice-banner error">
          {errMsg}
        </div>
      )}
      <div className="directory-controls" style={{ gap: 8 }}>
        <input
          ref={searchInputRef}
          data-testid="agent-search-input"
          placeholder="搜索名称、描述、引擎或模型… (/)"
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
        <ul className="directory-list" aria-label="智能体列表">
          {filteredAgents.map((a) => {
            const isSel = selectedAgent?.id === a.id && selectedAgent.layer === a.layer;
            const target = mergedAgents.find((entry) => entry.id === a.id) ?? a;
            const plans = a.config?.modelProfiles;
            const current = plans?.profiles.find((p) => p.id === plans.activeProfileId);
            const singleLabel = [a.config?.engine, current?.name ?? '默认方案'].filter(Boolean).join(' · ');
            return (
              <li className="directory-row" data-testid={`agent-row-${a.id}`} key={a.layer + a.id}>
                <button
                  className="directory-identity"
                  title={[a.id, a.config?.description].filter(Boolean).join(' · ')}
                  type="button"
                  data-testid={`agent-item-${a.id}`}
                  onClick={() => setDialog({ agent: a, mode: 'preview' })}
                >
                  <strong>{a.config?.name ?? a.id}</strong>
                  <span className="muted">{a.config?.description || a.id}</span>
                </button>
                <span className="pill">
                  {LAYER_SHORT[a.layer]}
                  {target.layer !== a.layer ? ' · 被覆盖' : a.overridesLayers?.length ? ' · 已覆盖' : ''}
                </span>
                <div className="directory-model">
                  {plans && plans.profiles.length > 1 ? (
                    <select
                      data-testid={`agent-profile-active-${a.id}`}
                      aria-label={`${a.id} 主用方案`}
                      disabled={busy || target.layer !== a.layer}
                      value={plans.activeProfileId}
                      onChange={(e) => void switchProfile(a, e.target.value)}
                    >
                      {plans.profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.engine}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <strong>{a.config ? singleLabel : '配置异常'}</strong>
                  )}
                  <span
                    className="muted"
                    title={
                      a.config?.resolvedModelConfig
                        ? describeModel(a.config.resolvedModelConfig)
                        : a.config?.model
                    }
                  >
                    {a.diagnostics.map((d) => d.message).join('；') ||
                      (a.config?.resolvedModelConfig
                        ? describeModel(a.config.resolvedModelConfig)
                        : (a.config?.model ?? '继承默认'))}
                  </span>
                </div>
                <div className="row directory-actions">
                  {target.status === 'valid' && target.layer === a.layer && (
                    <AgentChatLauncher
                      agent={target}
                      {...(isSel && state.tempLaunch.open && targetWsCheck.agent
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
                      tempLaunch={{ ...state.tempLaunch, open: isSel && state.tempLaunch.open }}
                      busy={busy}
                      refreshingModels={refreshingModels}
                      onToggleOpen={(open) => {
                        if (open !== false) dispatch({ type: 'select_agent', agent: a });
                        dispatch({
                          type: 'toggle_temp_launch',
                          open: open ?? (!isSel || !state.tempLaunch.open),
                        });
                      }}
                      onChangeWorkspace={(workspaceId) =>
                        dispatch({ type: 'set_temp_workspace', workspaceId })
                      }
                      onChangeEngine={(engine) => dispatch({ type: 'set_temp_engine', engine })}
                      onChangeModel={(value) => dispatch({ type: 'set_temp_config', value })}
                      onRefreshModels={(eng) => {
                        setRefreshingModels(true);
                        void refreshEngineModels(eng).finally(() => setRefreshingModels(false));
                      }}
                      onLaunchDefault={() => void executeLaunch('default', target)}
                      onLaunchTemporary={() => void executeLaunch('temporary', target)}
                    />
                  )}
                  <button
                    type="button"
                    data-testid={`agent-edit-btn-${a.id}`}
                    disabled={busy}
                    onClick={() => setDialog({ agent: a, mode: 'edit' })}
                  >
                    配置
                  </button>
                  {a.layer !== 'builtin' && (
                    <button
                      type="button"
                      disabled={busy}
                      data-testid={`agent-remove-${a.id}`}
                      onClick={() => {
                        setConfirmRemove(a);
                      }}
                    >
                      {a.overridesLayers?.length ? '恢复' : '删除'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {dialog && (
        <AgentEditModal
          open
          agent={dialog.agent}
          onDirtyChange={onDirtyChange}
          onPreviewAsset={onOpenAssetModal}
          initialMode={dialog.mode}
          allAssets={mergedAssets}
          promptOptions={promptOptions}
          engines={engines}
          settings={config.settings}
          {...(config.engineDefaults ? { engineDefaults: config.engineDefaults } : {})}
          hasActiveWorkspace={hasActiveWorkspace}
          {...(activeWsObj
            ? { workspacePath: activeWsObj.rootPath, workspaceTitle: getWorkspaceDisplayName(activeWsObj) }
            : {})}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            setDialog(null);
            dispatch({ type: 'set_source_filter', sourceFilter: 'effective' });
            dispatch({ type: 'set_query', query: '' });
            onFlashToast(`已保存智能体 ${id}`);
          }}
        />
      )}
    </div>
  );
}

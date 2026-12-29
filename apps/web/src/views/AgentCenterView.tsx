import type { AssetKindKey, ConfigLayer, ResolvedAssetItem } from '@nan-studio/protocol';
import { asWorkspaceId, getWorkspaceDisplayName } from '@nan-studio/protocol';
import { useMemo, useRef, useState } from 'react';
import { AgentEditModal } from '../components/assets/AgentEditModal.js';
import { AgentWorkbench } from '../components/assets/AgentWorkbench.js';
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
import { SubPlanLibrary } from '../components/flows/SubPlanLibrary.js';
import { WishLibrary } from '../components/wish/WishEditor.js';
import { useStudio } from '../studio/StudioContext.js';
import { AssistantSettingsView } from './settings/AssistantSettingsView.js';

type KindFilter = 'all' | AssetKindKey;

export function AgentCenterView() {
  const {
    client,
    config,
    engines,
    activeWorkspaceId,
    selectWorkspace,
    reloadConfig,
    setView,
    agentsSubTab,
    setAgentsSubTab,
  } = useStudio();

  const mainTab = agentsSubTab;
  const setMainTab = setAgentsSubTab;
  const [otherScope, setOtherScope] = useState<'effective' | ConfigLayer>('effective');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [showSystemPrompts, setShowSystemPrompts] = useState(false);
  const [otherQuery, setOtherQuery] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [externalSelectAgentId, setExternalSelectAgentId] = useState<string | null>(null);
  const [workbenchDirty, setWorkbenchDirty] = useState(false);
  const [pendingWorkspaceSwitch, setPendingWorkspaceSwitch] = useState<string | null>(null);

  // Modals
  const [createAgentOpen, setCreateAgentOpen] = useState(false);
  const [assetModal, setAssetModal] = useState<{
    asset: ResolvedAssetItem | null;
    mode: 'preview' | 'edit';
  } | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const assetSearchRef = useRef<HTMLInputElement | null>(null);

  const workspaces = config?.workspaces ?? [];
  const mergedAgents = config?.agents ?? [];
  const mergedFlows = config?.flows ?? [];
  const mergedAssets = config?.assets ?? [];
  const promptOptions = useMemo(() => toPromptAssetLikes(mergedAssets), [mergedAssets]);

  const scopedAssets = useMemo(() => {
    if (otherScope === 'effective') return mergedAssets;
    return config?.assetLayers?.[otherScope] ?? mergedAssets.filter((a) => a.layer === otherScope);
  }, [otherScope, mergedAssets, config?.assetLayers]);

  const sysPromptCount = useMemo(
    () => scopedAssets.filter((a) => isSystemStrategyPrompt(a)).length,
    [scopedAssets],
  );

  const userVisibleAssets = useMemo(
    () => scopedAssets.filter((a) => showSystemPrompts || !isSystemStrategyPrompt(a)),
    [scopedAssets, showSystemPrompts],
  );

  const filteredAssets = useMemo(() => {
    const q = otherQuery.trim().toLowerCase();
    return userVisibleAssets.filter((a) => {
      if (kindFilter !== 'all' && a.kind !== kindFilter) return false;
      if (!q) return true;
      return [a.id, getAssetTitle(a), summarizeAssetItem(a)].join(' ').toLowerCase().includes(q);
    });
  }, [userVisibleAssets, kindFilter, otherQuery]);

  const activeWsObj = workspaces.find((w) => w.id === (activeWorkspaceId ?? workspaces[0]?.id));

  const flashToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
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
      {/* Top Bar: Category Navigation + Workspace Selector + Create Action */}
      <div className="nan-hub-header">
        <div className="nan-seg" role="tablist" aria-label="资产大类">
          <button
            type="button"
            role="tab"
            data-testid="hub-tab-agents"
            className={`nan-seg-btn ${mainTab === 'agents' ? 'active' : ''}`}
            onClick={() => setMainTab('agents')}
          >
            智能体 <span className="nan-seg-count">{mergedAgents.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="hub-tab-flows"
            className={`nan-seg-btn ${mainTab === 'flows' ? 'active' : ''}`}
            onClick={() => {
              setMainTab('flows');
              setOtherQuery('');
            }}
          >
            规划模板 <span className="nan-seg-count">{mergedFlows.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="hub-tab-wishes"
            className={'nan-seg-btn ' + (mainTab === 'wishes' ? 'active' : '')}
            onClick={() => setMainTab('wishes')}
          >
            许愿池模板 <span className="nan-seg-count">{new Set(config?.wishes?.map((t) => t.id)).size}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="hub-tab-assets"
            className={`nan-seg-btn ${mainTab === 'assets' ? 'active' : ''}`}
            onClick={() => {
              setMainTab('assets');
              setOtherQuery('');
            }}
          >
            资产库 <span className="nan-seg-count">{userVisibleAssets.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="hub-tab-assistant"
            className={`nan-seg-btn ${mainTab === 'assistant' ? 'active' : ''}`}
            onClick={() => setMainTab('assistant')}
          >
            助理配置
          </button>
        </div>

        <div className="row nan-hub-actions" style={{ gap: 8 }}>
          {mainTab !== 'assistant' && workspaces.length > 0 && (
            <select
              aria-label="切换激活工作区"
              data-testid="hub-workspace-select"
              value={activeWorkspaceId ?? workspaces[0]?.id ?? ''}
              onChange={(e) => {
                const wsId = e.target.value;
                if (mainTab === 'agents' && workbenchDirty) {
                  setPendingWorkspaceSwitch(wsId);
                  return;
                }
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

          {mainTab === 'agents' && (
            <button
              type="button"
              className="btn-amber-outline"
              data-testid="agent-create-btn"
              onClick={() => setCreateAgentOpen(true)}
            >
              + 新建智能体
            </button>
          )}
        </div>
      </div>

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

      {pendingWorkspaceSwitch !== null && (
        <div
          className="notice-banner warn row"
          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
          data-testid="agent-workspace-discard-confirm"
        >
          <span>当前智能体有未保存的编辑改动，切换工作区将丢失改动，确定继续吗？</span>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" onClick={() => setPendingWorkspaceSwitch(null)}>
              继续编辑
            </button>
            <button
              type="button"
              className="btn-amber-outline"
              data-testid="agent-workspace-discard-confirm-btn"
              onClick={() => {
                const nextWs = pendingWorkspaceSwitch;
                setPendingWorkspaceSwitch(null);
                setWorkbenchDirty(false);
                void selectWorkspace(nextWs ? asWorkspaceId(nextWs) : null);
              }}
            >
              放弃改动并切换
            </button>
          </div>
        </div>
      )}

      {/* TAB 1: AGENTS WORKBENCH */}
      {mainTab === 'agents' && (
        <AgentWorkbench
          key={activeWorkspaceId ?? 'none'}
          promptOptions={promptOptions}
          externalSelectAgentId={externalSelectAgentId}
          onExternalSelectConsumed={() => setExternalSelectAgentId(null)}
          modalOpen={createAgentOpen || assetModal !== null || syncOpen || importOpen}
          onOpenAssetModal={(asset) => setAssetModal({ asset, mode: 'preview' })}
          onFlashToast={flashToast}
          onDirtyChange={setWorkbenchDirty}
        />
      )}

      {/* TAB 2: LITE FLOWS */}
      {mainTab === 'flows' && (
        <div className="col" style={{ gap: 10 }}>
          <div
            className="nan-seg"
            role="tablist"
            aria-label="规划模板作用域"
            style={{ alignSelf: 'flex-start' }}
          >
            {(
              [
                ['effective', '生效视图'],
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
                className={`nan-seg-btn ${otherScope === val ? 'active' : ''}`}
                onClick={() => setOtherScope(val)}
              >
                {label}
              </button>
            ))}
          </div>
          <SubPlanLibrary
            scopeMode={otherScope}
            query={otherQuery}
            onQueryChange={setOtherQuery}
            onFlashToast={flashToast}
          />
        </div>
      )}

      {/* TAB 3: ASSETS */}
      {mainTab === 'wishes' && config && <WishLibrary config={config} />}
      {mainTab === 'assets' && (
        <div className="col" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="nan-seg" role="tablist" aria-label="资产作用域">
                {(
                  [
                    ['effective', '生效视图'],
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
                    className={`nan-seg-btn ${otherScope === val ? 'active' : ''}`}
                    onClick={() => setOtherScope(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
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
                ref={assetSearchRef}
                style={{ width: 220 }}
                placeholder="搜索资产名称、ID 或摘要…"
                value={otherQuery}
                onChange={(e) => setOtherQuery(e.target.value)}
              />
              <button type="button" data-testid="assets-cli-import-btn" onClick={() => setImportOpen(true)}>
                从 CLI 导入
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
                                自定义到工作区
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
      {mainTab === 'assistant' && <AssistantSettingsView />}

      {/* Modals */}
      {config && (
        <AgentEditModal
          open={createAgentOpen}
          onPreviewAsset={(asset) => setAssetModal({ asset, mode: 'preview' })}
          agent={null}
          allAssets={mergedAssets}
          promptOptions={promptOptions}
          engines={engines}
          settings={config.settings}
          {...(config.engineDefaults ? { engineDefaults: config.engineDefaults } : {})}
          hasActiveWorkspace={Boolean(config.activeWorkspaceId)}
          {...(activeWsObj?.rootPath ? { workspacePath: activeWsObj.rootPath } : {})}
          {...(activeWsObj ? { workspaceTitle: getWorkspaceDisplayName(activeWsObj) } : {})}
          onClose={() => setCreateAgentOpen(false)}
          onDirtyChange={setWorkbenchDirty}
          onSaved={(savedId) => {
            setCreateAgentOpen(false);
            setExternalSelectAgentId(null);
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

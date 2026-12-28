import { getWorkspaceDisplayName, type PlanId, type RunId, type WorkspaceId } from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BrandSignature, IconLock, IconRefresh, NaNBrandMark } from './components/Icons.js';
import { CommandPalette } from './components/interaction/CommandPalette.js';
import { ContextMenuOverlay } from './components/interaction/ContextMenuOverlay.js';
import { SelfUpdateModal } from './components/interaction/SelfUpdateModal.js';
import { StatusBar } from './components/interaction/StatusBar.js';
import { StudioIcon } from './components/StudioVisuals.js';
import { type LaunchMode, LaunchTaskModal } from './components/tasks/LaunchTaskModal.js';
import { UnifiedTaskSidebar } from './components/tasks/UnifiedTaskSidebar.js';
import { useInteraction } from './interaction/InteractionContext.js';
import { getPrimaryDisplayShortcut } from './interaction/keymapModel.js';
import { type StudioViewId, useStudio } from './studio/StudioContext.js';
import { buildPlanWorkLinkMap, buildUnifiedTaskItems } from './studio/taskSidebarModel.js';
import {
  broadcastUpdateHint,
  fetchUpdateCheck,
  subscribeOpenUpdateModal,
  subscribeUpdateHint,
  toUpdateHint,
  type UpdateHint,
} from './studio/updateCheck.js';
import { AgentCenterView } from './views/AgentCenterView.js';
import { ChatView } from './views/ChatView.js';
import { FederationView } from './views/FederationView.js';
import { OverviewView } from './views/OverviewView.js';
import { RuntimeCanvasShell } from './views/RuntimeCanvasShell.js';
import { SettingsView } from './views/SettingsView.js';
import { WorkStageView } from './views/WorkStageView.js';
import { WorkspacesView } from './views/WorkspacesView.js';

export function App() {
  const {
    authRequired,
    authError,
    authSubmitting,
    initialLoading,
    hello,
    config,
    plans,
    activePlan,
    works,
    runs,
    inbox,
    leases,
    agentsSubTab,
    settingsSubTab,
    setAgentsSubTab,
    activeWorkspaceId,
    activeTask,
    view,
    setView,
    openPlan,
    openWork,
    openChatRun,
    refresh,
    loginWithToken,
  } = useStudio();
  const [compact, setCompact] = useState(() => localStorage.getItem('studio.nav.compact') === '1');
  const [width, setWidth] = useState(() =>
    Math.max(220, Math.min(360, Number(localStorage.getItem('studio.nav.width')) || 240)),
  );
  const [narrow, setNarrow] = useState(() => window.innerWidth < 960);
  const [drawer, setDrawer] = useState(false);
  const slim = compact || narrow;
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 959px)');
    const resize = () => {
      setNarrow(mq.matches);
      setDrawer(false);
    };
    mq.addEventListener('change', resize);
    return () => mq.removeEventListener('change', resize);
  }, []);
  useEffect(() => {
    if (!drawer) return;
    const dismiss = (ev: KeyboardEvent) => {
      if (
        ev.key === 'Escape' &&
        !ev.defaultPrevented &&
        !ev.isComposing &&
        !document.querySelector('.cm-menu,dialog[open],.modal-backdrop,.ns-tag-popover')
      )
        setDrawer(false);
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [drawer]);
  const toggleNav = () => {
    if (narrow) {
      setDrawer(!drawer);
      return;
    }
    setDrawer(false);
    localStorage.setItem('studio.nav.compact', compact ? '0' : '1');
    setCompact(!compact);
  };
  const { prefs, isMac, showToast } = useInteraction();

  const [tokenInput, setTokenInput] = useState('');
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [launchInitialMode, setLaunchInitialMode] = useState<LaunchMode>('chat');
  const [launchInitialWsId, setLaunchInitialWsId] = useState<WorkspaceId | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateHint, setUpdateHint] = useState<UpdateHint | null>(null);
  const [updateModalHint, setUpdateModalHint] = useState<UpdateHint | null>(null);
  const updateCheckSeqRef = useRef(0);
  const autoUpdateAbortRef = useRef<AbortController | null>(null);

  useEffect(() => subscribeUpdateHint(setUpdateHint), []);
  useEffect(() => subscribeOpenUpdateModal(setUpdateModalHint), []);

  useEffect(() => {
    if (hello?.build.channel !== 'prod') return;
    const seq = ++updateCheckSeqRef.current;
    const controller = new AbortController();
    autoUpdateAbortRef.current = controller;
    void fetchUpdateCheck({ signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted || seq !== updateCheckSeqRef.current) return;
        const hint = toUpdateHint(data);
        setUpdateHint(hint);
        broadcastUpdateHint(hint);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (autoUpdateAbortRef.current === controller) {
        autoUpdateAbortRef.current = null;
      }
    };
  }, [hello?.build.channel]);

  const handleCheckUpdate = async () => {
    if (checkingUpdate) return;
    autoUpdateAbortRef.current?.abort();
    autoUpdateAbortRef.current = null;
    const seq = ++updateCheckSeqRef.current;
    setCheckingUpdate(true);
    try {
      const data = await fetchUpdateCheck({ force: true });
      if (seq !== updateCheckSeqRef.current) return;
      if (!data || data.checkFailed) {
        showToast(`检查更新失败：${data?.error ?? '无法连接服务端'}`);
        return;
      }
      const hint = toUpdateHint(data);
      if (hint) {
        setUpdateHint(hint);
        broadcastUpdateHint(hint);
        showToast(`发现可更新版本 v${hint.recommendedVersion}，点击右侧「更新」查看`);
        return;
      }
      setUpdateHint(null);
      broadcastUpdateHint(null);
      const curVer = data.currentVersion ?? hello?.build.version ?? '';
      showToast(curVer ? `当前已是最新版本 v${curVer}` : '当前已是最新版本');
    } catch {
      if (seq !== updateCheckSeqRef.current) return;
      showToast('检查更新失败：网络或服务异常');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const extraPlanWorkMap = useMemo(() => buildPlanWorkLinkMap(activePlan), [activePlan]);

  const { waitingCount } = useMemo(() => {
    const items = buildUnifiedTaskItems({ plans, works, runs, inbox, leases, extraPlanWorkMap });
    return {
      waitingCount: items.reduce(
        (sum, item) => (item.bucket === 'waiting' ? sum + Math.max(1, item.attentionCount) : sum),
        0,
      ),
    };
  }, [plans, works, runs, inbox, leases, extraPlanWorkMap]);

  const handleLoginSubmit = async () => {
    const ok = await loginWithToken(tokenInput);
    if (ok) {
      setTokenInput('');
    }
  };

  if (authRequired) {
    return (
      <>
        <div className="auth-gate-screen" data-testid="auth-required-gate">
          <div className="auth-gate-console">
            <NaNBrandMark size="lg" />
            <BrandSignature />
            {authError && <span className="pill red">{authError}</span>}
            <div className="auth-input-wrap">
              <span className="auth-input-icon">
                <IconLock />
              </span>
              <input
                type="password"
                className="auth-token-input"
                placeholder="输入访问令牌"
                value={tokenInput}
                disabled={authSubmitting}
                onChange={(e) => setTokenInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleLoginSubmit();
                }}
              />
            </div>
            <button
              type="button"
              className="btn-amber-solid auth-gate-submit"
              data-testid="auth-signin-btn"
              disabled={authSubmitting}
              onClick={() => void handleLoginSubmit()}
            >
              {authSubmitting ? '登录中…' : '登录工作台'}
            </button>
            <div className="auth-gate-cli-hint">
              用 <span className="accent-text">cmd\web.bat</span> 或{' '}
              <span className="accent-text">pnpm nan web</span> 获取链接
              <br />
              登录链接在 24 小时内可重复使用，请妥善保管。
            </div>
          </div>
        </div>
        <ContextMenuOverlay />
      </>
    );
  }

  if (hello === null && initialLoading) {
    return (
      <>
        <div className="auth-gate-screen" data-testid="studio-boot-loading">
          <div className="auth-gate-console">
            <NaNBrandMark size="lg" />
            <BrandSignature />
            <div className="ns-loading-inline">
              <span className="ns-loading-spinner" aria-hidden="true" />
              <span className="muted">正在连接工作台…</span>
            </div>
          </div>
        </div>
        <ContextMenuOverlay />
      </>
    );
  }

  const federationEnabled = Boolean(hello?.federationEnabled);
  const workspaces = config?.workspaces ?? [];
  const activeWs = workspaces.find((w) => w.id === activeWorkspaceId) ?? null;

  const railItems: readonly {
    readonly id: StudioViewId | 'assets' | 'engines';

    readonly label: string;
    readonly tooltip: string;
  }[] = [
    {
      id: 'agents',
      label: '智能体',
      tooltip: '智能体、规划模板、资产库与助理配置',
    },
    { id: 'assets', label: '资产', tooltip: '资产库与覆盖关系' },
    { id: 'engines', label: '引擎与用量', tooltip: 'CLI 引擎、Token 用量与订阅额度' },
    { id: 'settings', label: '设置', tooltip: '外观与快捷键' },
    ...(federationEnabled
      ? [
          {
            id: 'federation' as const,
            label: '联邦',
            tooltip: `Hub 联邦状态${hello?.nodeId ? ` (${hello.nodeId})` : ''}`,
          },
        ]
      : []),
  ];

  const activeRail =
    view === 'agents' && (agentsSubTab === 'assets' || agentsSubTab === 'flows')
      ? 'assets'
      : view === 'settings'
        ? settingsSubTab === 'workspaces'
          ? 'workspaces'
          : ['engines', 'stats', 'quota'].includes(settingsSubTab)
            ? 'engines'
            : 'settings'
        : view;
  const openLaunchWith = (opts?: { readonly mode?: LaunchMode; readonly workspaceId?: WorkspaceId }) => {
    setLaunchInitialMode(opts?.mode ?? 'chat');
    setLaunchInitialWsId(opts?.workspaceId ?? activeWorkspaceId ?? null);
    setLaunchModalOpen(true);
  };

  return (
    <div
      className={`studio-root ${slim ? 'rail-compact' : ''} ${drawer ? 'rail-drawer' : ''}`}
      data-testid="studio-app"
    >
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="brand-home-btn"
            data-testid="brand-home-btn"
            title="返回工作台主页"
            onClick={() => {
              setDrawer(false);
              setView('home');
            }}
          >
            <NaNBrandMark size="sm" />
          </button>
          <button
            type="button"
            className="topbar-icon-btn"
            data-testid="toggle-task-sidebar-btn"
            title={slim && !drawer ? '展开导航' : '收起导航'}
            aria-expanded={!slim || drawer}
            onClick={toggleNav}
          >
            <StudioIcon name="panel" />
          </button>
          {hello && (
            <>
              <span className="pill mono topbar-meta-pill" title={`运行通道：${hello.build.channel}`}>
                <span data-testid="channel-badge">{hello.build.channel}</span>
              </span>
              <button
                type="button"
                className={`pill mono topbar-meta-pill topbar-version-btn${updateHint ? ' has-update' : ''}`}
                data-testid="topbar-version-btn"
                disabled={checkingUpdate}
                title={
                  updateHint
                    ? `发现可更新版本 v${updateHint.recommendedVersion}（当前 v${updateHint.currentVersion}），点击重新检查`
                    : '点击检查更新'
                }
                onClick={() => void handleCheckUpdate()}
              >
                {checkingUpdate ? (
                  <span>检查更新中…</span>
                ) : (
                  <>
                    <span>{hello.build.buildId}</span>
                    {updateHint && <span className="topbar-update-dot" aria-hidden="true" />}
                  </>
                )}
              </button>
              {updateHint && (
                <button
                  type="button"
                  className="pill topbar-update-btn"
                  data-testid="topbar-update-btn"
                  title={`发现可更新版本 v${updateHint.recommendedVersion}（当前 v${updateHint.currentVersion}），点击打开更新弹窗`}
                  onClick={() => setUpdateModalHint(updateHint)}
                >
                  更新
                </button>
              )}
            </>
          )}
        </div>

        <div className="topbar-right">
          <button
            type="button"
            title="外观与主题"
            aria-label="外观与主题"
            onClick={() => {
              setView('settings');
            }}
          >
            <StudioIcon name="appearance" />
          </button>
          <button
            type="button"
            className="topbar-ws-btn"
            data-testid="topbar-workspace-btn"
            title={activeWs ? `当前工作区：${activeWs.rootPath}（点击管理工作区）` : '尚未配置工作区'}
            onClick={() => setView('workspaces')}
          >
            <span className="muted">工作区：</span>
            <span>{activeWs ? getWorkspaceDisplayName(activeWs) : '未配置'}</span>
          </button>

          <button
            type="button"
            data-testid="nav-refresh-btn"
            aria-label="刷新"
            title={`刷新 (${getPrimaryDisplayShortcut('app.refresh', prefs, isMac) ?? 'Alt+R'})`}
            onClick={() => void refresh()}
          >
            <IconRefresh />
            <span className="topbar-refresh-label">刷新</span>
          </button>
        </div>
      </header>

      <div className="studio-body">
        {drawer && (
          <button
            className="rail-backdrop"
            type="button"
            aria-label="收起工作列表"
            onClick={() => setDrawer(false)}
          />
        )}
        <nav className="studio-rail" style={{ width: slim ? 56 : width }} aria-label="主导航">
          <div className="rail-actions">
            {(['plan', 'chat'] as const).map((mode) => {
              const label = mode === 'plan' ? '新建规划' : '新建单聊';
              return (
                <button
                  key={mode}
                  className={
                    mode === 'plan' && !launchModalOpen
                      ? 'btn-amber-solid rail-new'
                      : 'btn-amber-outline rail-new'
                  }
                  type="button"
                  data-testid={`sidebar-new-${mode}-btn`}
                  aria-label={label}
                  title={label}
                  onClick={() => {
                    setDrawer(false);
                    openLaunchWith({ mode });
                  }}
                >
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d={mode === 'plan' ? 'M3 3h7v6H3zM14 15h7v6h-7zM6 9v9h8' : 'M3 4h18v13H9l-6 4z'} />
                  </svg>
                  <span className="studio-rail-label">{label}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            data-testid="nav-home"
            aria-label="主页"
            aria-current={view === 'home' ? 'page' : undefined}
            data-cm-type="nav-tab"
            data-cm-id="home"
            title="工作台主页（Alt+0）"
            className={`studio-rail-btn studio-rail-home ${view === 'home' ? 'active' : ''}`}
            onClick={() => {
              setDrawer(false);
              setView('home');
            }}
          >
            <span className="studio-rail-icon" aria-hidden="true">
              <StudioIcon name="home" />
            </span>
            <span className="studio-rail-label">主页</span>
          </button>
          <div className="studio-rail-divider" aria-hidden="true" />
          {railItems.map((item) => (
            <button
              key={item.id}
              type="button"
              style={!slim ? { order: 2 } : undefined}
              data-testid={`nav-${item.id}`}
              aria-label={item.label}
              aria-current={activeRail === item.id ? 'page' : undefined}
              data-cm-type={item.id === 'assets' || item.id === 'engines' ? undefined : 'nav-tab'}
              data-cm-id={item.id}
              title={item.tooltip}
              className={`studio-rail-btn ${activeRail === item.id ? 'active' : ''}`}
              onClick={() => {
                setDrawer(false);
                if (item.id === 'assets' || item.id === 'agents') {
                  setAgentsSubTab(item.id);
                  setView('agents');
                } else {
                  setView(item.id);
                }
              }}
            >
              <span className="studio-rail-icon" aria-hidden="true">
                <StudioIcon name={item.id} />
              </span>
              <span className="studio-rail-label">{item.label}</span>
            </button>
          ))}
          {slim && (
            <button
              type="button"
              title="任务列表"
              aria-label="任务列表"
              aria-expanded={drawer}
              data-testid="nav-work"
              className="studio-rail-btn"
              onClick={() => setDrawer(!drawer)}
            >
              <StudioIcon name="work" />
              {waitingCount > 0 && <span className="studio-rail-badge">{waitingCount}</span>}
            </button>
          )}
          <UnifiedTaskSidebar
            activeTask={view === 'work' ? activeTask : null}
            onSelectTask={(item) => {
              setDrawer(false);
              if (item.kind === 'plan') openPlan(item.id);
              else if (item.kind === 'work') openWork(item.id);
              else openChatRun(item.id);
            }}
            onOpenLaunchModal={(opts) => {
              setDrawer(false);
              openLaunchWith(opts);
            }}
            onOpenWorkspaceSettings={() => {
              setDrawer(false);
              setView('workspaces');
            }}
          />
          {!slim && (
            <button
              type="button"
              aria-label="调整导航宽度"
              className="rail-resizer"
              title="拖动调整宽度，双击还原"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  setWidth(Math.max(220, Math.min(360, e.clientX)));
              }}
              onLostPointerCapture={() => localStorage.setItem('studio.nav.width', String(width))}
              onDoubleClick={() => {
                setWidth(240);
                localStorage.removeItem('studio.nav.width');
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  const next = Math.min(360, Math.max(220, width + (e.key === 'ArrowLeft' ? -10 : 10)));
                  setWidth(next);
                  localStorage.setItem('studio.nav.width', String(next));
                }
              }}
            />
          )}
        </nav>

        <main className={`main-area ${view === 'work' ? 'is-work' : view === 'home' ? 'is-home' : ''}`}>
          {view === 'home' ? (
            <div key="home" className="view-enter home-view-host">
              <OverviewView onLaunch={(mode) => openLaunchWith({ mode })} />
            </div>
          ) : view === 'work' ? (
            <div className="work-shell" data-testid="work-shell">
              <div className="work-stage-host">
                {activeTask?.kind === 'plan' && <RuntimeCanvasShell />}
                {activeTask?.kind === 'work' && <WorkStageView />}
                {activeTask?.kind === 'chat' && <ChatView />}
                {!activeTask &&
                  (initialLoading ? (
                    <div className="empty-state-box col" data-testid="work-loading-state">
                      <div className="ns-loading-inline">
                        <span className="ns-loading-spinner" aria-hidden="true" />
                        <span className="muted">正在加载工作区与历史任务…</span>
                      </div>
                    </div>
                  ) : (
                    <div className="empty-state-box col" data-testid="work-empty-state">
                      <span className="section-title">开始工作</span>
                      <span className="muted">
                        {workspaces.length === 0
                          ? '请先添加并初始化工作区。'
                          : '从任务列表继续工作，或新建规划和单聊。'}
                      </span>
                      <div className="row" style={{ gap: 8, marginTop: 8 }}>
                        {workspaces.length === 0 ? (
                          <button
                            type="button"
                            className="btn-amber-solid"
                            data-testid="empty-goto-workspaces-btn"
                            onClick={() => setView('workspaces')}
                          >
                            前往配置工作区
                          </button>
                        ) : (
                          <div className="row">
                            <button type="button" onClick={() => openLaunchWith({ mode: 'plan' })}>
                              新建规划
                            </button>
                            <button type="button" onClick={() => openLaunchWith({ mode: 'chat' })}>
                              新建单聊
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          ) : (
            <div key={view} className="view-enter">
              {view === 'agents' && <AgentCenterView />}
              {view === 'settings' &&
                (settingsSubTab === 'workspaces' ? <WorkspacesView /> : <SettingsView />)}
              {view === 'federation' && federationEnabled && <FederationView />}
            </div>
          )}
        </main>
      </div>

      <StatusBar />
      <CommandPalette />
      <ContextMenuOverlay />

      <SelfUpdateModal
        hint={updateModalHint}
        {...(hello?.build.buildId ? { initialBuildId: hello.build.buildId } : {})}
        onClose={() => setUpdateModalHint(null)}
      />

      {launchModalOpen && (
        <LaunchTaskModal
          open={launchModalOpen}
          initialMode={launchInitialMode}
          initialWorkspaceId={launchInitialWsId}
          onClose={() => setLaunchModalOpen(false)}
          onLaunched={(res) => {
            setLaunchModalOpen(false);
            if (res.kind === 'plan') openPlan(res.id as PlanId);
            else openChatRun(res.id as RunId);
          }}
          onGoWorkspaces={() => {
            setLaunchModalOpen(false);
            setView('workspaces');
          }}
        />
      )}
    </div>
  );
}

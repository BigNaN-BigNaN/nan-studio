import {
  getWorkspaceDisplayName,
  type PlanId,
  type RunId,
  type WorkId,
  type WorkspaceId,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useState } from 'react';
import { IconLock, IconRefresh, NaNBrandMark } from './components/Icons.js';
import { CommandPalette } from './components/interaction/CommandPalette.js';
import { ContextMenuOverlay } from './components/interaction/ContextMenuOverlay.js';
import { SelfUpdateModal } from './components/interaction/SelfUpdateModal.js';
import { StatusBar } from './components/interaction/StatusBar.js';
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
import { UsageStatsView } from './views/UsageStatsView.js';
import { WorkStageView } from './views/WorkStageView.js';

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
  const { prefs, isMac, showToast } = useInteraction();

  const [tokenInput, setTokenInput] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 640 : false,
  );
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [launchInitialMode, setLaunchInitialMode] = useState<LaunchMode>('chat');
  const [launchInitialWsId, setLaunchInitialWsId] = useState<WorkspaceId | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateHint, setUpdateHint] = useState<UpdateHint | null>(null);
  const [updateModalHint, setUpdateModalHint] = useState<UpdateHint | null>(null);

  useEffect(() => subscribeUpdateHint(setUpdateHint), []);
  useEffect(() => subscribeOpenUpdateModal(setUpdateModalHint), []);

  const handleCheckUpdate = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const data = await fetchUpdateCheck({ force: true });
      if (!data || data.checkFailed) {
        showToast(`检查更新失败：${data?.error ?? '无法连接服务端'}`);
        return;
      }
      const hint = toUpdateHint(data);
      if (hint) {
        setUpdateHint(hint);
        broadcastUpdateHint(hint);
        setUpdateModalHint(hint);
        return;
      }
      setUpdateHint(null);
      broadcastUpdateHint(null);
      const curVer = data.currentVersion ?? hello?.build.version ?? '';
      showToast(curVer ? `当前已是最新版本 v${curVer}` : '当前已是最新版本');
    } catch {
      showToast('检查更新失败：网络或服务异常');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const extraPlanWorkMap = useMemo(() => buildPlanWorkLinkMap(activePlan), [activePlan]);

  const waitingCount = useMemo(
    () =>
      buildUnifiedTaskItems({ plans, works, runs, inbox, leases, extraPlanWorkMap }).reduce(
        (sum, item) => (item.bucket === 'waiting' ? sum + Math.max(1, item.attentionCount) : sum),
        0,
      ),
    [plans, works, runs, inbox, leases, extraPlanWorkMap],
  );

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
            <p className="auth-gate-desc">本地工作区驾驶舱 · 智能体单聊 · 显式分支合并门禁</p>
            {authError && <span className="pill red">{authError}</span>}
            <div className="auth-input-wrap">
              <span className="auth-input-icon">
                <IconLock />
              </span>
              <input
                type="password"
                className="auth-token-input"
                placeholder="输入访问令牌 (Bearer Token)..."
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
              或运行 <span className="accent-text">cmd\web.bat</span> /{' '}
              <span className="accent-text">pnpm nan web</span> 获取一次性登录链接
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
    readonly id: StudioViewId;
    readonly icon: string;
    readonly label: string;
    readonly tooltip: string;
    readonly badge?: number;
  }[] = [
    {
      id: 'work',
      icon: '❖',
      label: '工作',
      tooltip: '任务列表与工作区主舞台（规划图 / 轻度流 / 对话）',
      ...(waitingCount > 0 ? { badge: waitingCount } : {}),
    },
    {
      id: 'agents',
      icon: '◈',
      label: '智能体',
      tooltip: '智能体、轻度流定义、资产库与助理配置',
    },
    {
      id: 'stats',
      icon: '◔',
      label: '统计',
      tooltip: '按 CLI 引擎与模型维度统计 Token 消耗与有效执行耗时',
    },
    {
      id: 'settings',
      icon: '⚙',
      label: '设置',
      tooltip: '工作区、引擎与模型、外观主题与快捷键、高级配置',
    },
    ...(federationEnabled
      ? [
          {
            id: 'federation' as const,
            icon: '☍',
            label: '联邦',
            tooltip: `Hub 联邦状态${hello?.nodeId ? ` (${hello.nodeId})` : ''}`,
          },
        ]
      : []),
  ];

  const openLaunchWith = (opts?: { readonly mode?: LaunchMode; readonly workspaceId?: WorkspaceId }) => {
    setLaunchInitialMode(opts?.mode ?? 'chat');
    setLaunchInitialWsId(opts?.workspaceId ?? activeWorkspaceId ?? null);
    setLaunchModalOpen(true);
  };

  return (
    <div className="studio-root" data-testid="studio-app">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="brand-home-btn"
            data-testid="brand-home-btn"
            title="返回工作台主页"
            onClick={() => setView('home')}
          >
            <NaNBrandMark size="sm" />
          </button>
          {view === 'work' && (
            <button
              type="button"
              className="topbar-icon-btn"
              data-testid="toggle-task-sidebar-btn"
              title={sidebarCollapsed ? '展开左侧任务栏' : '收起左侧任务栏'}
              aria-pressed={!sidebarCollapsed}
              onClick={() => setSidebarCollapsed((c) => !c)}
            >
              ◧
            </button>
          )}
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
                    ? `发现新版本 v${updateHint.latestVersion}（当前 v${updateHint.currentVersion}），点击查看并更新`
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
            </>
          )}
        </div>

        <div className="topbar-right">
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
            title={`刷新 (${getPrimaryDisplayShortcut('app.refresh', prefs, isMac) ?? 'Alt+R'})`}
            onClick={() => void refresh()}
          >
            <IconRefresh />
            <span>刷新</span>
          </button>
        </div>
      </header>

      <div className="studio-body">
        <nav className="studio-rail" aria-label="主导航">
          <button
            type="button"
            data-testid="nav-home"
            data-cm-type="nav-tab"
            data-cm-id="home"
            title="工作台主页（Alt+0）"
            className={`studio-rail-btn studio-rail-home ${view === 'home' ? 'active' : ''}`}
            onClick={() => setView('home')}
          >
            <span className="studio-rail-icon" aria-hidden="true">
              ⌂
            </span>
            <span className="studio-rail-label">工作台</span>
          </button>
          <div className="studio-rail-divider" aria-hidden="true" />
          {railItems.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`nav-${item.id}`}
              data-cm-type="nav-tab"
              data-cm-id={item.id}
              title={item.tooltip}
              className={`studio-rail-btn ${view === item.id ? 'active' : ''}`}
              onClick={() => setView(item.id)}
            >
              <span className="studio-rail-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="studio-rail-label">{item.label}</span>
              {item.badge !== undefined && item.badge > 0 && (
                <span className="studio-rail-badge" data-testid="nav-work-waiting-badge">
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        <main className={`main-area ${view === 'work' ? 'is-work' : view === 'home' ? 'is-home' : ''}`}>
          {view === 'home' ? (
            <div key="home" className="view-enter home-view-host">
              <OverviewView />
            </div>
          ) : view === 'work' ? (
            <div className="work-shell" data-testid="work-shell">
              {!sidebarCollapsed && (
                <UnifiedTaskSidebar
                  activeTask={activeTask}
                  onSelectTask={(item) => {
                    if (item.kind === 'plan') openPlan(item.id);
                    else if (item.kind === 'work') openWork(item.id);
                    else openChatRun(item.id);
                  }}
                  onOpenLaunchModal={openLaunchWith}
                  onOpenWorkspaceSettings={() => setView('workspaces')}
                  onCollapse={() => setSidebarCollapsed(true)}
                />
              )}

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
                      <span className="section-title">开始一个新任务</span>
                      <span className="muted">
                        {workspaces.length === 0
                          ? '请先前往「设置 → 工作区」注册至少一个本地项目目录，然后新建对话、轻度流或规划图。'
                          : '从左侧任务列表选择一个任务，或点击下方按钮快速启动对话、轻度流或规划图。'}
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
                          <button
                            type="button"
                            className="btn-amber-solid"
                            data-testid="empty-new-task-btn"
                            onClick={() => openLaunchWith()}
                          >
                            + 新建任务
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          ) : (
            <div key={view} className="view-enter">
              {view === 'agents' && <AgentCenterView />}
              {view === 'stats' && <UsageStatsView />}
              {view === 'settings' && <SettingsView />}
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

      <LaunchTaskModal
        open={launchModalOpen}
        initialMode={launchInitialMode}
        initialWorkspaceId={launchInitialWsId}
        onClose={() => setLaunchModalOpen(false)}
        onLaunched={(res) => {
          setLaunchModalOpen(false);
          if (res.kind === 'plan') openPlan(res.id as PlanId);
          else if (res.kind === 'work') openWork(res.id as WorkId);
          else openChatRun(res.id as RunId);
        }}
        onGoWorkspaces={() => {
          setLaunchModalOpen(false);
          setView('workspaces');
        }}
      />
    </div>
  );
}

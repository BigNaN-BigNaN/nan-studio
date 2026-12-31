import { RemoteStudioClient } from '@nan-studio/client';
import type {
  AnyCommand,
  CommandResult,
  ConfigSnapshotPublic,
  DispatchAck,
  EngineId,
  EngineModelsResult,
  EngineStatus,
  FederationStatus,
  ForceReleaseLockRequest,
  HelloResponse,
  InboxItem,
  LeaseId,
  LeaseSummary,
  LockNavigationTarget,
  LockSnapshot,
  PlanDeleteReview,
  PlanId,
  PlanNodeId,
  PlanState,
  PlanSummary,
  RunId,
  RunSummary,
  ThemeConfig,
  ThemeLayer,
  Unsubscribe,
  WorkId,
  WorkState,
  WorkSummary,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  asPlanId,
  asRunId,
  asWorkId,
  asWorkspaceId,
  isStandaloneChatRun,
  resolveActiveTheme,
} from '@nan-studio/protocol';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { type HomeTarget, resolveFocusNode } from '../views/overview/overviewModel.js';
import { validateLockDestination } from './lockNavigation.js';
import {
  exchangeTokenForBrowserSession,
  runProgressiveSnapshot,
  syncThemeFromConfig,
} from './snapshotSync.js';
import {
  buildStatusGroupedSidebar,
  buildUnifiedTaskItems,
  resolveChatSelection,
} from './taskSidebarModel.js';
import {
  applyThemeToDocument,
  getSystemPrefersDark,
  saveThemeCache,
  subscribeSystemColorScheme,
} from './themeRuntime.js';

export type StudioViewId = 'home' | 'work' | 'agents' | 'settings' | 'federation';

export type StudioNavTarget =
  StudioViewId | 'stats' | 'engines' | 'workspaces' | 'assistant' | 'chat' | 'overview' | 'canvas';

export type SettingsSubTab =
  'workspaces' | 'engines' | 'appearance' | 'keymap' | 'stats' | 'quota' | 'assistant';
export type AgentsSubTab = 'wishes' | 'agents' | 'assets' | 'flows';

const assetTabKey = 'studio.assets.tab';

function lastAssetTab(): AgentsSubTab {
  try {
    const tab = localStorage.getItem(assetTabKey);
    if (tab === 'assets' || tab === 'flows' || tab === 'wishes') return tab;
  } catch {
    // Preferences are optional when the browser blocks storage.
  }
  return 'agents';
}

export type ActiveTaskSelection =
  | { readonly kind: 'plan'; readonly id: PlanId }
  | { readonly kind: 'work'; readonly id: WorkId }
  | { readonly kind: 'chat'; readonly id: RunId }
  | null;

function parseInitialRoute(): {
  readonly view: StudioViewId;
  readonly rawView: string | null;
  readonly settingsSubTab: SettingsSubTab;
  readonly agentsSubTab: AgentsSubTab;
  readonly activeTask: ActiveTaskSelection;
  readonly hasExplicitView: boolean;
  readonly planId: PlanId | null;
  readonly workId: WorkId | null;
  readonly runId: RunId | null;
  readonly workspaceId: WorkspaceId | null;
} {
  if (typeof window === 'undefined') {
    return {
      view: 'home',
      rawView: null,
      settingsSubTab: 'workspaces',
      agentsSubTab: 'agents',
      activeTask: null,
      hasExplicitView: false,
      planId: null,
      workId: null,
      runId: null,
      workspaceId: null,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawView = params.get('view');
  const rawPlan = params.get('plan')?.trim();
  const rawWork = params.get('work')?.trim();
  const rawRun = params.get('run')?.trim();
  const rawWs = params.get('workspace')?.trim();

  const planId = rawPlan ? asPlanId(rawPlan) : null;
  const workId = rawWork ? asWorkId(rawWork) : null;
  const runId = rawRun ? asRunId(rawRun) : null;

  let view: StudioViewId = 'home';
  let settingsSubTab: SettingsSubTab = 'workspaces';
  const agentsSubTab = lastAssetTab();
  let activeTask: ActiveTaskSelection = null;
  let hasExplicitView = false;

  if (rawView === 'home' || rawView === 'overview' || rawView === 'desk') {
    view = 'home';
    hasExplicitView = true;
  } else if (rawView === 'workspaces') {
    view = 'settings';
    settingsSubTab = 'workspaces';
    hasExplicitView = true;
  } else if (rawView === 'settings' || rawView === 'engines') {
    view = 'settings';
    settingsSubTab = rawView === 'engines' ? 'engines' : 'appearance';
    hasExplicitView = true;
  } else if (rawView === 'agents') {
    view = 'agents';
    hasExplicitView = true;
  } else if (rawView === 'assistant') {
    view = 'settings';
    settingsSubTab = 'assistant';
    hasExplicitView = true;
  } else if (rawView === 'stats' || rawView === 'usage') {
    view = 'settings';
    settingsSubTab = 'stats';
    hasExplicitView = true;
  } else if (rawView === 'federation') {
    view = 'federation';
    hasExplicitView = true;
  } else if (rawView === 'chat') {
    view = 'work';
    if (runId) activeTask = { kind: 'chat', id: runId };
    hasExplicitView = true;
  } else if (rawView === 'canvas' || rawView === 'work') {
    view = 'work';
    if (planId) activeTask = { kind: 'plan', id: planId };
    else if (workId) activeTask = { kind: 'work', id: workId };
    hasExplicitView = true;
  } else if (planId) {
    view = 'work';
    activeTask = { kind: 'plan', id: planId };
    hasExplicitView = true;
  } else if (workId) {
    view = 'work';
    activeTask = { kind: 'work', id: workId };
    hasExplicitView = true;
  } else if (runId) {
    view = 'work';
    activeTask = { kind: 'chat', id: runId };
    hasExplicitView = true;
  }

  return {
    view,
    rawView,
    settingsSubTab,
    agentsSubTab,
    activeTask,
    hasExplicitView,
    planId,
    workId,
    runId,
    workspaceId: rawWs ? asWorkspaceId(rawWs) : null,
  };
}

export type ConfigReloadResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

/** Returns false to stay. The view may call go later, once the user has decided. */
export type NavigationGuard = (go: () => void) => boolean;

export interface StudioContextValue {
  readonly client: RemoteStudioClient;
  readonly authRequired: boolean;
  readonly authError: string | null;
  readonly authSubmitting: boolean;
  readonly initialLoading: boolean;
  readonly tasksLoading: boolean;
  readonly hello: HelloResponse | null;
  readonly works: readonly WorkSummary[];
  readonly runs: readonly RunSummary[];
  readonly leases: readonly LeaseSummary[];
  readonly plans: readonly PlanSummary[];
  readonly inbox: readonly InboxItem[];
  readonly locks: LockSnapshot | null;
  readonly locksError: string | null;
  readonly homeFocus: HomeTarget | null;
  consumeHomeFocus(): void;
  openHomeTarget(target: HomeTarget): Promise<void>;
  readonly snapshotError: boolean;
  readonly connection: 'connecting' | 'connected' | 'reconnecting';
  readonly pendingLockFocus: { readonly planId: PlanId; readonly nodeId: PlanNodeId } | null;
  consumeLockFocus(): void;
  navigateToLockParticipant(target: LockNavigationTarget): Promise<string | null>;
  readonly config: ConfigSnapshotPublic | null;
  readonly engines: readonly EngineStatus[];
  readonly engineError: boolean;
  readonly enginesLoading: boolean;
  readonly federation: FederationStatus | null;
  readonly activeWorkspaceId: WorkspaceId | null;
  readonly activeRunId: RunId | null;
  readonly activePlanId: PlanId | null;
  readonly activeWorkId: WorkId | null;
  readonly activeLeaseId: LeaseId | null;
  readonly activePlan: PlanState | null;
  readonly activeWork: WorkState | null;
  readonly pendingAssistantPlanId: PlanId | null;
  readonly consumePendingAssistantPlanId: () => void;
  readonly activeTask: ActiveTaskSelection;
  readonly fromPlanId: PlanId | null;
  readonly settingsSubTab: SettingsSubTab;
  readonly agentsSubTab: AgentsSubTab;
  readonly focusWorkspaceSettingsId: WorkspaceId | null;
  openWorkspaceSettings(wsId: WorkspaceId): void;
  clearFocusWorkspaceSettings(): void;
  readonly activeTheme: ThemeConfig;
  readonly activeThemeSource: ThemeLayer;
  readonly activeThemeFallbackReason?: string;
  readonly systemPrefersDark: boolean;
  readonly view: StudioViewId;
  readonly requestedCanvas: boolean;
  setView(view: StudioNavTarget): void;
  registerNavigationGuard(guard: NavigationGuard): Unsubscribe;
  setSettingsSubTab(tab: SettingsSubTab): void;
  setAgentsSubTab(tab: AgentsSubTab): void;
  selectWorkspace(workspaceId: WorkspaceId | null): Promise<boolean>;
  selectRun(runId: RunId | null): void;
  openTask(task: ActiveTaskSelection): void;
  openPlan(planId: PlanId, opts?: { readonly openAssistant?: boolean }): void;
  openWork(workId: WorkId, opts?: { readonly fromPlanId?: PlanId | null }): void;
  openChatRun(runId?: RunId | null): void;
  selectPlan(planId: PlanId | null): void;
  selectWork(workId: WorkId | null): void;
  selectLease(leaseId: LeaseId | null): void;
  openInCanvas(opts: {
    readonly planId?: PlanId;
    readonly workId?: WorkId;
    readonly leaseId?: LeaseId;
  }): void;
  dispatch(cmd: AnyCommand): Promise<boolean>;
  dispatchResult(cmd: AnyCommand): Promise<CommandResult<DispatchAck>>;
  deleteRun(runId: RunId): Promise<CommandResult<void>>;
  deleteWork(workId: WorkId): Promise<CommandResult<void>>;
  deletePlan(planId: PlanId, release?: PlanDeleteReview): Promise<CommandResult<void>>;
  forceReleaseLock(req: ForceReleaseLockRequest): Promise<CommandResult<{ readonly ok: true }>>;
  probeEngines(force?: boolean): Promise<readonly EngineStatus[]>;
  refreshEngineModels(engineId: EngineId): Promise<EngineModelsResult | null>;
  reloadConfig(): Promise<ConfigReloadResult>;
  refresh(): Promise<void>;
  loginWithToken(token: string): Promise<boolean>;
}

const StudioContext = createContext<StudioContextValue | null>(null);

export function StudioProvider({ children }: { readonly children: ReactNode }) {
  const [sessionNonce, setSessionNonce] = useState(0);
  const clientRef = useRef<RemoteStudioClient | null>(null);
  if (!clientRef.current) {
    clientRef.current = new RemoteStudioClient({ baseUrl: window.location.origin });
  }

  const [initialRoute] = useState(parseInitialRoute);
  const explicitRouteRef = useRef(initialRoute.hasExplicitView);
  const appliedRawViewTaskRef = useRef(false);

  const [authRequired, setAuthRequired] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [tasksLoading, setTasksLoading] = useState(true);
  const [hello, setHello] = useState<HelloResponse | null>(null);
  const [works, setWorks] = useState<readonly WorkSummary[]>([]);
  const [runs, setRuns] = useState<readonly RunSummary[]>([]);
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const [leases, setLeases] = useState<readonly LeaseSummary[]>([]);
  const [plans, setPlans] = useState<readonly PlanSummary[]>([]);
  const [inbox, setInbox] = useState<readonly InboxItem[]>([]);
  const [locks, setLocks] = useState<LockSnapshot | null>(null);
  const [locksError, setLocksError] = useState<string | null>(null);
  const navigationSequence = useRef(0);
  const [homeFocus, setHomeFocus] = useState<HomeTarget | null>(null);
  const consumeHomeFocus = useCallback(() => setHomeFocus(null), []);
  const [connection, setConnection] = useState<StudioContextValue['connection']>('connecting');
  const [snapshotError, setSnapshotError] = useState(false);
  const [pendingLockFocus, setPendingLockFocus] = useState<StudioContextValue['pendingLockFocus']>(null);
  const consumeLockFocus = useCallback(() => setPendingLockFocus(null), []);
  const [config, setConfig] = useState<ConfigSnapshotPublic | null>(null);
  const [engines, setEngines] = useState<readonly EngineStatus[]>([]);
  const [engineError, setEngineError] = useState(false);
  const [enginesLoading, setEnginesLoading] = useState(false);
  const [federation, setFederation] = useState<FederationStatus | null>(null);

  const [viewState, setViewState] = useState<StudioViewId>(initialRoute.view);
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>(initialRoute.settingsSubTab);
  const [focusWorkspaceSettingsId, setFocusWorkspaceSettingsId] = useState<WorkspaceId | null>(null);
  const openWorkspaceSettings = useCallback((wsId: WorkspaceId) => {
    explicitRouteRef.current = true;
    setFocusWorkspaceSettingsId(wsId);
    setSettingsSubTab('workspaces');
    setViewState('settings');
  }, []);
  const clearFocusWorkspaceSettings = useCallback(() => {
    setFocusWorkspaceSettingsId(null);
  }, []);
  const [agentsSubTab, setAgentsSubTab] = useState<AgentsSubTab>(initialRoute.agentsSubTab);
  useEffect(() => {
    if (viewState !== 'agents') return;
    try {
      localStorage.setItem(assetTabKey, agentsSubTab);
    } catch {
      // Keep the current tab in memory even when persistence is unavailable.
    }
  }, [viewState, agentsSubTab]);
  const [activeTask, setActiveTask] = useState<ActiveTaskSelection>(initialRoute.activeTask);
  const [fromPlanId, setFromPlanId] = useState<PlanId | null>(null);

  const [activeWorkspaceId, setActiveWorkspaceId] = useState<WorkspaceId | null>(initialRoute.workspaceId);
  const [activeRunId, setActiveRunId] = useState<RunId | null>(initialRoute.runId);
  const [activePlanId, setActivePlanId] = useState<PlanId | null>(initialRoute.planId);
  const [activeWorkId, setActiveWorkId] = useState<WorkId | null>(initialRoute.workId);
  const [activeLeaseId, setActiveLeaseId] = useState<LeaseId | null>(null);
  const [activePlan, setActivePlan] = useState<PlanState | null>(null);
  const [activeWork, setActiveWork] = useState<WorkState | null>(null);
  const [pendingAssistantPlanId, setPendingAssistantPlanId] = useState<PlanId | null>(null);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());
  const worksFetchSeqRef = useRef(0);
  const runsFetchSeqRef = useRef(0);
  const plansFetchSeqRef = useRef(0);
  const activePlanIdRef = useRef<PlanId | null>(activePlanId);
  activePlanIdRef.current = activePlanId;
  const activeWorkIdRef = useRef<WorkId | null>(activeWorkId);
  activeWorkIdRef.current = activeWorkId;
  const activeTaskRef = useRef<ActiveTaskSelection>(activeTask);
  activeTaskRef.current = activeTask;
  const activePlanFetchSeqRef = useRef(0);
  const activeWorkFetchSeqRef = useRef(0);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshQueuedRef = useRef(false);

  const consumePendingAssistantPlanId = useCallback(() => {
    setPendingAssistantPlanId(null);
  }, []);

  const openTask = useCallback((task: ActiveTaskSelection) => {
    navigationSequence.current++;
    setHomeFocus(null);
    explicitRouteRef.current = true;
    setActiveTask(task);
    setFromPlanId(null);
    if (task?.kind === 'plan') {
      activePlanIdRef.current = task.id;
      activePlanFetchSeqRef.current += 1;
      setActivePlanId(task.id);
    } else if (task?.kind === 'work') {
      activeWorkIdRef.current = task.id;
      activeWorkFetchSeqRef.current += 1;
      setActiveWorkId(task.id);
    } else if (task?.kind === 'chat') {
      setActiveRunId(task.id);
    }
    setViewState('work');
  }, []);

  const openPlan = useCallback(
    (planId: PlanId, opts?: { readonly openAssistant?: boolean }) => {
      if (opts?.openAssistant) {
        setPendingAssistantPlanId(planId);
      }
      openTask({ kind: 'plan', id: planId });
    },
    [openTask],
  );

  const openWork = useCallback((workId: WorkId, opts?: { readonly fromPlanId?: PlanId | null }) => {
    explicitRouteRef.current = true;
    navigationSequence.current++;
    setHomeFocus(null);
    activeWorkIdRef.current = workId;
    activeWorkFetchSeqRef.current += 1;
    setActiveWorkId(workId);
    setFromPlanId(opts?.fromPlanId ?? null);
    setActiveTask({ kind: 'work', id: workId });
    setViewState('work');
  }, []);

  const pendingChatRunIdRef = useRef<RunId | null>(null);

  const reconcileRunsSelection = useCallback((nextRuns: readonly RunSummary[]) => {
    const pendingId = pendingChatRunIdRef.current;
    if (pendingId && nextRuns.some((r) => r.id === pendingId)) {
      pendingChatRunIdRef.current = null;
    }

    const currentTask = activeTaskRef.current;
    if (currentTask?.kind === 'chat') {
      if (pendingChatRunIdRef.current === currentTask.id && !nextRuns.some((r) => r.id === currentTask.id)) {
        setActiveRunId(currentTask.id);
        return;
      }
      const resolution = resolveChatSelection(nextRuns, currentTask.id);
      if (resolution.kind === 'redirect-plan') {
        activePlanIdRef.current = resolution.planId;
        activePlanFetchSeqRef.current += 1;
        setActivePlanId(resolution.planId);
        setActiveTask({ kind: 'plan', id: resolution.planId });
        setActiveRunId(resolution.fallbackRunId);
        return;
      }
      if (resolution.kind === 'fallback-chat') {
        // A previously selected chat vanished during refresh. Let the shell offer a safe way back.
        setActiveRunId(null);
        return;
      }
      setActiveRunId(resolution.runId);
      return;
    }
    setActiveRunId((prev) =>
      prev &&
      (pendingChatRunIdRef.current === prev || nextRuns.some((r) => r.id === prev && isStandaloneChatRun(r)))
        ? prev
        : (nextRuns.find(isStandaloneChatRun)?.id ?? null),
    );
  }, []);

  const openChatRun = useCallback(
    (runId?: RunId | null) => {
      navigationSequence.current++;
      setHomeFocus(null);
      explicitRouteRef.current = true;
      setFromPlanId(null);
      const currentRuns = runsRef.current;
      const targetId = runId ?? activeRunId;
      if (runId && !currentRuns.some((r) => r.id === runId)) {
        pendingChatRunIdRef.current = runId;
        setActiveRunId(runId);
        setActiveTask({ kind: 'chat', id: runId });
        setViewState('work');
        return;
      }
      pendingChatRunIdRef.current = null;
      if (targetId && currentRuns.length > 0) {
        const resolution = resolveChatSelection(currentRuns, targetId);
        if (resolution.kind === 'redirect-plan') {
          activePlanIdRef.current = resolution.planId;
          activePlanFetchSeqRef.current += 1;
          setActivePlanId(resolution.planId);
          setActiveTask({ kind: 'plan', id: resolution.planId });
          setActiveRunId(resolution.fallbackRunId);
          setViewState('work');
          return;
        }
        if (resolution.kind === 'fallback-chat') {
          setActiveRunId(resolution.runId);
          setActiveTask(resolution.runId ? { kind: 'chat', id: resolution.runId } : null);
          setViewState('work');
          return;
        }
        setActiveRunId(resolution.runId);
        setActiveTask({ kind: 'chat', id: resolution.runId });
        setViewState('work');
        return;
      }
      if (activeRunId) {
        setActiveTask({ kind: 'chat', id: activeRunId });
      }
      setViewState('work');
    },
    [activeRunId],
  );

  const navigationGuards = useRef(new Set<NavigationGuard>()).current;
  const registerNavigationGuard = useCallback(
    (guard: NavigationGuard): Unsubscribe => {
      navigationGuards.add(guard);
      return () => {
        navigationGuards.delete(guard);
      };
    },
    [navigationGuards],
  );

  const setView = useCallback(
    (target: StudioNavTarget) => {
      explicitRouteRef.current = true;
      navigationSequence.current++;
      setHomeFocus(null);
      if (target === 'home' || target === 'overview') {
        setViewState('home');
        return;
      }
      if (
        target === 'workspaces' ||
        target === 'engines' ||
        target === 'stats' ||
        target === 'assistant' ||
        target === 'settings'
      ) {
        setSettingsSubTab(target === 'settings' ? 'appearance' : target);
        setViewState('settings');
        return;
      }
      if (target === 'agents') {
        setViewState('agents');
        return;
      }
      if (target === 'chat') {
        if (activeRunId) {
          setActiveTask({ kind: 'chat', id: activeRunId });
        }
        setViewState('work');
        return;
      }
      if (target === 'canvas') {
        if (activePlanId) setActiveTask({ kind: 'plan', id: activePlanId });
        else if (activeWorkId) setActiveTask({ kind: 'work', id: activeWorkId });
        setViewState('work');
        return;
      }
      setViewState(target);
    },
    [activeRunId, activePlanId, activeWorkId],
  );

  useEffect(() => subscribeSystemColorScheme(setSystemPrefersDark), []);

  const resolvedTheme = useMemo(
    () =>
      resolveActiveTheme({
        ...(config?.settings.theme ? { settings: config.settings.theme } : {}),
        ...(config?.themes ? { themes: config.themes } : {}),
        ...(config?.externalTheme ? { externalTheme: config.externalTheme } : {}),
        ...(config?.themeEnvOverridePath ? { themeEnvOverridePath: config.themeEnvOverridePath } : {}),
        systemPrefersDark,
      }),
    [config, systemPrefersDark],
  );

  useEffect(() => {
    syncThemeFromConfig(config, resolvedTheme.theme, applyThemeToDocument, saveThemeCache);
  }, [config, resolvedTheme.theme]);

  // The first snapshot can precede CLI discovery. Probing does not change the config generation.
  useEffect(() => {
    const client = clientRef.current;
    if (!client || authRequired || enginesLoading || engineError || !engines.length) return;
    if (config?.assistantEngineResolution?.kind !== 'pending') return;
    let cancelled = false;
    void client.getConfigSnapshot().then((result) => {
      if (cancelled || !result.ok) return;
      const next = result.value;
      if (
        next.activeWorkspaceId !== config.activeWorkspaceId ||
        next.generation !== config.generation ||
        !next.assistantEngineResolution ||
        next.assistantEngineResolution.kind === 'pending'
      )
        return;
      setConfig((current) => (current === config ? next : current));
    });
    return () => {
      cancelled = true;
    };
  }, [config, authRequired, enginesLoading, engineError, engines]);

  const authRequiredRef = useRef(false);
  const loadSnapshot = useCallback(
    async (c: RemoteStudioClient, isCancelled?: () => boolean): Promise<boolean> => {
      const wSeq = ++worksFetchSeqRef.current;
      const rSeq = ++runsFetchSeqRef.current;
      const cSeq = ++plansFetchSeqRef.current;

      const result = await runProgressiveSnapshot(c, {
        ...(isCancelled ? { isCancelled } : {}),
        onHello: (hVal) => {
          authRequiredRef.current = false;
          setAuthRequired(false);
          setAuthError(null);
          setHello(hVal);
        },
        onUnauthenticated: (message) => {
          authRequiredRef.current = true;
          setAuthRequired(true);
          setPlans([]);
          setRuns([]);
          setWorks([]);
          setLeases([]);
          setInbox([]);
          setAuthError(message);
          setInitialLoading(false);
          setTasksLoading(false);
        },
        onWorks: (nextWorks) => {
          if (wSeq !== worksFetchSeqRef.current) return;
          setWorks(nextWorks);
          setActiveWorkId((prev) => prev ?? nextWorks[0]?.id ?? null);
        },
        onRuns: (nextRuns) => {
          if (rSeq !== runsFetchSeqRef.current) return;
          setRuns(nextRuns);
          reconcileRunsSelection(nextRuns);
        },
        onLeases: (nextLeases) => {
          setLeases(nextLeases);
          setActiveLeaseId((prev) =>
            prev && nextLeases.some((l) => l.id === prev) ? prev : (nextLeases[0]?.id ?? null),
          );
        },
        onPlans: (nextPlans) => {
          if (cSeq !== plansFetchSeqRef.current) return;
          setPlans(nextPlans);
          const preferredPlan = nextPlans.find((cs) => cs.status === 'active') ?? nextPlans[0];
          setActivePlanId((prev) =>
            prev && nextPlans.some((cs) => cs.id === prev) ? prev : (preferredPlan?.id ?? null),
          );
        },
        onInbox: (nextInbox) => {
          setInbox(nextInbox);
        },
        onConfig: (nextConfig) => {
          setConfig(nextConfig);
          const nextWsId = nextConfig.activeWorkspaceId ?? nextConfig.workspaces[0]?.id ?? null;
          setActiveWorkspaceId((prev) => {
            if (prev && nextConfig.workspaces.some((w) => w.id === prev)) return prev;
            return nextWsId;
          });
        },
        onEnginesStart: () => {
          setEngineError(false);
          setEnginesLoading(true);
        },
        onEngines: (nextEngines) => {
          setEngines(nextEngines);
        },
        onEnginesError: () => setEngineError(true),
        onEnginesEnd: () => {
          setEnginesLoading(false);
        },
        onFederation: (status) => {
          if (status) {
            setFederation(status);
          } else {
            setFederation(null);
            setViewState((prev) => (prev === 'federation' ? 'home' : prev));
          }
        },
      });

      if (isCancelled?.()) return false;
      setSnapshotError(!result.ok || result.incomplete === true);
      if (!result.ok) {
        setInitialLoading(false);
        setTasksLoading(false);
        return false;
      }

      setInitialLoading(false);
      setTasksLoading(false);

      const {
        works: nextWorks,
        runs: nextRuns,
        leases: nextLeases,
        plans: nextPlans,
        inbox: nextInbox,
        config: nextConfig,
      } = result;

      if (nextConfig) {
        if (!explicitRouteRef.current) {
          explicitRouteRef.current = true;
          const unified = buildUnifiedTaskItems({
            plans: nextPlans,
            works: nextWorks,
            runs: nextRuns,
            inbox: nextInbox,
            leases: nextLeases,
          });
          const grouped = buildStatusGroupedSidebar(unified, { showCompleted: false });
          const firstLanding =
            grouped.pinned[0] ?? grouped.waiting[0] ?? grouped.active[0] ?? grouped.waitingRule[0] ?? null;
          setViewState('home');
          if (firstLanding) {
            if (firstLanding.kind === 'plan') {
              setActivePlanId(firstLanding.id);
              setActiveTask({ kind: 'plan', id: firstLanding.id });
            } else if (firstLanding.kind === 'work') {
              setActiveWorkId(firstLanding.id);
              setActiveTask({ kind: 'work', id: firstLanding.id });
            } else {
              setActiveRunId(firstLanding.id);
              setActiveTask({ kind: 'chat', id: firstLanding.id });
            }
          }
        } else if (!appliedRawViewTaskRef.current && !initialRoute.activeTask) {
          appliedRawViewTaskRef.current = true;
          if (initialRoute.rawView === 'canvas') {
            const preferredPlan = nextPlans.find((cs) => cs.status === 'active') ?? nextPlans[0];
            if (preferredPlan) {
              setActivePlanId(preferredPlan.id);
              setActiveTask({ kind: 'plan', id: preferredPlan.id });
            }
          } else if (initialRoute.rawView === 'chat') {
            const preferredChat = nextRuns.find(isStandaloneChatRun);
            if (preferredChat) {
              setActiveRunId(preferredChat.id);
              setActiveTask({ kind: 'chat', id: preferredChat.id });
            }
          }
        }
      }

      return true;
    },
    [initialRoute, reconcileRunsSelection],
  );

  const refreshActiveDetails = useCallback(
    async (c: RemoteStudioClient, cid: PlanId | null, wid: WorkId | null) => {
      const planTask = (async () => {
        const seq = ++activePlanFetchSeqRef.current;
        if (!cid || activeTaskRef.current?.kind === 'plan') {
          setActivePlan(null);
          return;
        }
        const cr = await c.getPlan(cid);
        if (seq !== activePlanFetchSeqRef.current || activePlanIdRef.current !== cid) return;
        setActivePlan(cr.ok ? cr.value : null);
      })();

      const workTask = (async () => {
        const seq = ++activeWorkFetchSeqRef.current;
        if (!wid || activeTaskRef.current?.kind === 'plan') {
          setActiveWork(null);
          return;
        }
        const wr = await c.getWork(wid);
        if (seq !== activeWorkFetchSeqRef.current || activeWorkIdRef.current !== wid) return;
        setActiveWork(wr.ok ? wr.value : null);
      })();

      await Promise.all([planTask, workTask]);
    },
    [],
  );

  const refresh = useCallback(async () => {
    if (refreshInFlightRef.current) {
      refreshQueuedRef.current = true;
      return refreshInFlightRef.current;
    }
    const run = (async () => {
      try {
        do {
          refreshQueuedRef.current = false;
          const c = clientRef.current;
          if (!c) return;
          await loadSnapshot(c);
          if (clientRef.current !== c) return;
          await refreshActiveDetails(c, activePlanIdRef.current, activeWorkIdRef.current);
        } while (refreshQueuedRef.current);
      } finally {
        refreshInFlightRef.current = null;
      }
    })();
    refreshInFlightRef.current = run;
    return run;
  }, [loadSnapshot, refreshActiveDetails]);

  useEffect(() => {
    void sessionNonce;
    clientRef.current?.dispose();
    setConnection('connecting');
    const c = new RemoteStudioClient({
      baseUrl: window.location.origin,
      onConnectionChange: (connected) => setConnection(connected ? 'connected' : 'reconnecting'),
    });
    clientRef.current = c;

    let cancelled = false;
    const unsubs: Unsubscribe[] = [];

    void (async () => {
      // Keep trying until the server answers. Only then can the subscriptions below be created.
      while (!(await loadSnapshot(c, () => cancelled))) {
        // Signing in starts a new session, which runs this effect again.
        if (cancelled || authRequiredRef.current) return;
        await new Promise((done) => setTimeout(done, 3000));
        if (cancelled) return;
      }
      if (cancelled) return;
      const listFailed = (code: string) => {
        if (cancelled) return;
        setSnapshotError(true);
        if (code === 'UNAUTHENTICATED' || code === 'FORBIDDEN') {
          setAuthRequired(true);
          setAuthError('访问权限已变化，请重新登录');
        }
      };
      unsubs.push(
        c.subscribeList('works', () => {
          const wSeq = ++worksFetchSeqRef.current;
          void c.listWorks().then((r) => {
            if (!r.ok && wSeq === worksFetchSeqRef.current) listFailed(r.error.code);
            if (!cancelled && r.ok && wSeq === worksFetchSeqRef.current) setWorks(r.value);
          });
        }),
      );
      unsubs.push(
        c.subscribeList('runs', () => {
          const rSeq = ++runsFetchSeqRef.current;
          void c.listRuns().then((r) => {
            if (!r.ok && rSeq === runsFetchSeqRef.current) listFailed(r.error.code);
            if (!cancelled && r.ok && rSeq === runsFetchSeqRef.current) {
              setRuns(r.value);
              reconcileRunsSelection(r.value);
            }
          });
        }),
      );
      unsubs.push(
        c.subscribeList('leases', () => {
          void c.listLeases().then((r) => {
            if (!r.ok) listFailed(r.error.code);
            if (!cancelled && r.ok) setLeases(r.value);
          });
        }),
      );
      unsubs.push(
        c.subscribeList('plans', () => {
          const cSeq = ++plansFetchSeqRef.current;
          void c.listPlans().then((r) => {
            if (!r.ok && cSeq === plansFetchSeqRef.current) listFailed(r.error.code);
            if (!cancelled && r.ok && cSeq === plansFetchSeqRef.current) {
              setPlans(r.value);
              const preferred = r.value.find((cs) => cs.status === 'active') ?? r.value[0];
              setActivePlanId((prev) =>
                prev && r.value.some((cs) => cs.id === prev) ? prev : (preferred?.id ?? null),
              );
            }
          });
        }),
      );
      unsubs.push(
        c.subscribeInbox((items) => {
          if (!cancelled) setInbox(items);
        }),
      );
      let receivedLockSubscription = false;
      setLocks(null);
      setLocksError(null);
      void c
        .getLocks()
        .then((r) => {
          if (cancelled || receivedLockSubscription) return;
          if (r.ok) setLocks(r.value);
          else setLocksError('资源锁状态加载失败');
        })
        .catch(() => {
          if (!cancelled && !receivedLockSubscription) setLocksError('资源锁状态加载失败');
        });
      unsubs.push(
        c.subscribeLocks((snap) => {
          if (cancelled) return;
          receivedLockSubscription = true;
          setLocksError(null);
          setLocks(snap);
        }),
      );
      unsubs.push(
        c.subscribeConfig(() => {
          void c.getConfigSnapshot().then((r) => {
            if (!cancelled && r.ok) {
              setConfig(r.value);
              const nextWsId = r.value.activeWorkspaceId ?? r.value.workspaces[0]?.id ?? null;
              setActiveWorkspaceId(nextWsId);
            }
          });
        }),
      );
      unsubs.push(
        c.subscribeFederation((st) => {
          if (!cancelled && st.enabled) setFederation(st);
        }),
      );
    })();

    return () => {
      cancelled = true;
      for (const u of unsubs) u();
      c.dispose();
    };
  }, [sessionNonce, loadSnapshot, reconcileRunsSelection]);

  useEffect(() => {
    const c = clientRef.current;
    if (!c || authRequired) return;
    void refreshActiveDetails(c, activePlanId, activeWorkId);
  }, [activePlanId, activeWorkId, authRequired, refreshActiveDetails]);

  const dispatchResult = useCallback(
    async (cmd: AnyCommand): Promise<CommandResult<DispatchAck>> => {
      const c = clientRef.current;
      if (!c) {
        return { ok: false, error: { code: 'STORE_UNAVAILABLE', message: '客户端尚未初始化' } };
      }
      const res = await c.dispatch(cmd);
      await refresh();
      return res;
    },
    [refresh],
  );

  const dispatch = useCallback(
    async (cmd: AnyCommand): Promise<boolean> => {
      const res = await dispatchResult(cmd);
      return res.ok;
    },
    [dispatchResult],
  );

  const deleteRun = useCallback(
    async (runId: RunId): Promise<CommandResult<void>> => {
      const c = clientRef.current;
      if (!c?.deleteRun) {
        return { ok: false, error: { code: 'STORE_UNAVAILABLE', message: '当前客户端不支持删除会话' } };
      }
      const res = await c.deleteRun(runId);
      if (res.ok) {
        setRuns((prev) => {
          const remaining = prev.filter((r) => r.id !== runId);
          setActiveRunId((cur) => (cur === runId ? (remaining.find(isStandaloneChatRun)?.id ?? null) : cur));
          return remaining;
        });
        setActiveTask((cur) => (cur?.kind === 'chat' && cur.id === runId ? null : cur));
        await refresh();
      }
      return res;
    },
    [refresh],
  );

  const deleteWork = useCallback(
    async (workId: WorkId): Promise<CommandResult<void>> => {
      const c = clientRef.current;
      if (!c?.deleteWork) {
        return { ok: false, error: { code: 'STORE_UNAVAILABLE', message: '当前客户端不支持删除规划模板' } };
      }
      const res = await c.deleteWork(workId);
      if (res.ok) {
        setWorks((prev) => prev.filter((w) => w.id !== workId));
        setActiveWorkId((cur) => (cur === workId ? null : cur));
        setActiveWork((cur) => (cur?.id === workId ? null : cur));
        setActiveTask((cur) => (cur?.kind === 'work' && cur.id === workId ? null : cur));
        await refresh();
      }
      return res;
    },
    [refresh],
  );

  const deletePlan = useCallback(
    async (planId: PlanId, release?: PlanDeleteReview): Promise<CommandResult<void>> => {
      const c = clientRef.current;
      if (!c?.deletePlan) {
        return { ok: false, error: { code: 'STORE_UNAVAILABLE', message: '当前客户端不支持删除规划图' } };
      }
      const res = await c.deletePlan(planId, release);
      if (res.ok) {
        setPlans((prev) => {
          const remaining = prev.filter((cs) => cs.id !== planId);
          const preferred = remaining.find((cs) => cs.status === 'active') ?? remaining[0];
          setActivePlanId((cur) => (cur === planId ? (preferred?.id ?? null) : cur));
          return remaining;
        });
        setActivePlan((cur) => (cur?.id === planId ? null : cur));
        setActiveTask((cur) => (cur?.kind === 'plan' && cur.id === planId ? null : cur));
        if (activePlan?.id === planId) {
          setActiveWork((cur) => (cur && activePlan.workIds.includes(cur.id) ? null : cur));
          setActiveWorkId((cur) => (cur && activePlan.workIds.includes(cur) ? null : cur));
        }
        await refresh();
      }
      return res;
    },
    [activePlan, refresh],
  );

  const selectWorkspace = useCallback(
    async (workspaceId: WorkspaceId | null): Promise<boolean> => {
      const c = clientRef.current;
      if (!c) return false;
      if (c.setActiveWorkspace) {
        const res = await c.setActiveWorkspace(workspaceId);
        if (!res.ok) return false;
      }
      setActiveWorkspaceId(workspaceId);
      await refresh();
      return true;
    },
    [refresh],
  );

  const probeEngines = useCallback(async (force = true): Promise<readonly EngineStatus[]> => {
    const c = clientRef.current;
    if (!c) return [];
    setEnginesLoading(true);
    try {
      const res = await c.listEngines(force);
      if (res.ok) {
        setEngineError(false);
        setEngines(res.value);
        const latest = await c.getConfigSnapshot();
        if (latest.ok && clientRef.current === c) setConfig(latest.value);
        return res.value;
      }
      setEngineError(true);
      return [];
    } finally {
      setEnginesLoading(false);
    }
  }, []);

  const refreshEngineModels = useCallback(async (engineId: EngineId): Promise<EngineModelsResult | null> => {
    const c = clientRef.current;
    if (!c) return null;
    const res = await c.getEngineModels(engineId, true);
    if (!res.ok) return null;
    const data = res.value;
    setEngines((prev) =>
      prev.map((e) =>
        e.id === engineId
          ? {
              ...e,
              ...(data.catalog ? { catalog: data.catalog } : {}),
              models: data.models,
              modelOptions: data.modelOptions,
              ...(data.defaultModel !== undefined ? { defaultModel: data.defaultModel } : {}),
            }
          : e,
      ),
    );
    return data;
  }, []);

  const reloadConfig = useCallback(async (): Promise<ConfigReloadResult> => {
    const c = clientRef.current;
    if (!c) {
      return { ok: false, error: { code: 'CLIENT_NOT_READY', message: '客户端尚未就绪' } };
    }
    try {
      const res = await c.reloadConfig();
      if (res.ok) {
        setConfig(res.value);
        setActiveWorkspaceId(res.value.activeWorkspaceId ?? res.value.workspaces[0]?.id ?? null);
        return { ok: true };
      }
      return { ok: false, error: { code: res.error.code, message: res.error.message } };
    } catch (err) {
      return {
        ok: false,
        error: { code: 'RELOAD_FAILED', message: err instanceof Error ? err.message : String(err) },
      };
    }
  }, []);

  const openInCanvas = useCallback(
    (opts: { readonly planId?: PlanId; readonly workId?: WorkId; readonly leaseId?: LeaseId }) => {
      explicitRouteRef.current = true;
      setFromPlanId(null);
      if (opts.planId !== undefined) {
        activePlanIdRef.current = opts.planId;
        activePlanFetchSeqRef.current += 1;
        setActivePlanId(opts.planId);
        setActiveTask({ kind: 'plan', id: opts.planId });
      } else if (opts.workId !== undefined) {
        activeWorkIdRef.current = opts.workId;
        activeWorkFetchSeqRef.current += 1;
        setActiveWorkId(opts.workId);
        setActiveTask({ kind: 'work', id: opts.workId });
      }
      if (opts.leaseId !== undefined) setActiveLeaseId(opts.leaseId);
      setViewState('work');
    },
    [],
  );

  // Views navigate through these, so an unsaved form can hold every way out, shortcuts included.
  const navigation = useMemo(() => {
    const guarded =
      <A extends unknown[]>(go: (...args: A) => void) =>
      (...args: A) => {
        for (const guard of navigationGuards) if (!guard(() => go(...args))) return;
        go(...args);
      };
    return {
      setView: guarded(setView),
      setSettingsSubTab: guarded(setSettingsSubTab),
      openWorkspaceSettings: guarded(openWorkspaceSettings),
      openTask: guarded(openTask),
      openPlan: guarded(openPlan),
      openWork: guarded(openWork),
      openChatRun: guarded(openChatRun),
      openInCanvas: guarded(openInCanvas),
    };
  }, [
    navigationGuards,
    setView,
    openWorkspaceSettings,
    openTask,
    openPlan,
    openWork,
    openChatRun,
    openInCanvas,
  ]);

  const loginWithToken = useCallback(
    async (token: string): Promise<boolean> => {
      const c = clientRef.current;
      if (!c || authSubmitting) return false;
      setAuthSubmitting(true);
      setAuthError(null);
      try {
        const res = await exchangeTokenForBrowserSession(c, token);
        if (!res.ok) {
          setAuthRequired(true);
          setAuthError(res.message);
          return false;
        }
        setAuthError(null);
        setAuthRequired(false);
        setInitialLoading(true);
        setTasksLoading(true);
        setSessionNonce((n) => n + 1);
        return true;
      } finally {
        setAuthSubmitting(false);
      }
    },
    [authSubmitting],
  );

  return (
    <StudioContext.Provider
      value={{
        client: clientRef.current,
        authRequired,
        authError,
        authSubmitting,
        initialLoading,
        tasksLoading,
        hello,
        works,
        runs,
        leases,
        plans,
        inbox,
        locks,
        locksError,
        snapshotError,
        connection,
        homeFocus,
        consumeHomeFocus,
        openHomeTarget: async (target) => {
          const seq = ++navigationSequence.current;
          const c = clientRef.current;
          if (!c) throw new Error('连接尚未就绪');
          if (target.item) {
            const latest = await c.getInbox();
            const item = target.item;
            if (
              !latest.ok ||
              !latest.value.some(
                (i) =>
                  i.id === item.id &&
                  (item.kind !== 'gate' || (i.kind === 'gate' && i.attempt === item.attempt)) &&
                  (item.kind !== 'permission' || (i.kind === 'permission' && i.requestId === item.requestId)),
              )
            )
              throw new Error('待办已更新');
          }
          if (target.item?.kind === 'permission') {
            const current = await c.getRun(target.item.runId);
            if (!current.ok || current.value.pendingPermission?.requestId !== target.item.requestId)
              throw new Error('授权请求已更新');
          }
          if (target.kind === 'plan') {
            const res = await c.getPlan(target.planId);
            if (!res.ok || res.value.status === 'done' || res.value.status === 'cancelled')
              throw new Error('无法打开规划');
            const node = resolveFocusNode(res.value, target);
            if (node && target.item?.kind === 'draft' && !node.draft && !node.pendingProposal)
              throw new Error('草稿已处理');
            if (
              node &&
              target.item?.kind === 'wait' &&
              node.kind === 'wait' &&
              node.waitArm.status !== 'armed'
            )
              throw new Error('等待已结束');
            if (!node && !target.globalAssistant && (!target.branch || target.nodeId))
              throw new Error('找不到目标节点');
            if (
              node &&
              (node.status === 'archived' || node.status === 'superseded' || node.status === 'cancelled')
            )
              throw new Error('目标节点已失效');
            if (seq !== navigationSequence.current) return;
            openPlan(target.planId);
            setActivePlan(res.value);
            setHomeFocus(target);
          } else if (target.kind === 'work') {
            const res = await c.getWork(target.workId);
            if (!res.ok) throw new Error('无法打开工作');
            if (seq !== navigationSequence.current) return;
            openWork(target.workId);
            setActiveWork(res.value);
            setHomeFocus(target);
          } else {
            const res = await c.getRun(target.runId);
            if (!res.ok || res.value.status === 'closed') throw new Error('无法打开单聊');
            if (seq !== navigationSequence.current) return;
            openChatRun(target.runId);
          }
        },
        pendingLockFocus,
        consumeLockFocus,
        navigateToLockParticipant: async (target) => {
          const missing = '目标任务或节点已不存在';
          const failed = '无法加载目标，请重试';
          if (target.kind === 'external') return null;
          if (target.kind === 'unavailable') return target.reason === 'deleted' ? missing : failed;
          const c = clientRef.current;
          if (!c) return failed;
          try {
            const isCurrentCanvas =
              target.kind === 'plan_node' &&
              viewState === 'work' &&
              activeTask?.kind === 'plan' &&
              activeTask.id === target.planId;
            const validated = await validateLockDestination(c, target);
            if (validated) return validated;
            if (!config?.workspaces.some((workspace) => workspace.id === target.workspaceId)) return missing;
            if (
              !isCurrentCanvas &&
              target.workspaceId !== activeWorkspaceId &&
              !(await selectWorkspace(target.workspaceId))
            )
              return '无法切换到目标工作区，请重试';
            switch (target.kind) {
              case 'plan_node':
                if (!isCurrentCanvas) openPlan(target.planId);
                setPendingLockFocus({ planId: target.planId, nodeId: target.planNodeId });
                break;
              case 'chat':
                openChatRun(target.runId);
                break;
              case 'work':
                openWork(target.workId);
                break;
            }
            return null;
          } catch {
            return failed;
          }
        },
        config,
        engines,
        engineError,
        enginesLoading,
        federation,
        activeWorkspaceId,
        activeRunId,
        activePlanId,
        activeWorkId,
        activeLeaseId,
        activePlan,
        activeWork,
        pendingAssistantPlanId,
        consumePendingAssistantPlanId,
        activeTask,
        fromPlanId,
        settingsSubTab,
        agentsSubTab,
        focusWorkspaceSettingsId,
        ...navigation,
        registerNavigationGuard,
        clearFocusWorkspaceSettings,
        activeTheme: resolvedTheme.theme,
        activeThemeSource: resolvedTheme.source,
        ...(resolvedTheme.fallbackReason !== undefined
          ? { activeThemeFallbackReason: resolvedTheme.fallbackReason }
          : {}),
        systemPrefersDark,
        requestedCanvas: initialRoute.rawView === 'canvas',
        view: viewState,
        setAgentsSubTab,
        selectWorkspace,
        selectRun: setActiveRunId,
        selectPlan: setActivePlanId,
        selectWork: setActiveWorkId,
        selectLease: setActiveLeaseId,
        dispatch,
        dispatchResult,
        deleteRun,
        deleteWork,
        deletePlan,
        forceReleaseLock: async (req) => {
          const c = clientRef.current;
          if (!c) {
            return {
              ok: false,
              error: { code: 'STORE_UNAVAILABLE', message: '客户端未就绪', retryable: true },
            };
          }
          return c.forceReleaseLock(req);
        },
        probeEngines,
        refreshEngineModels,
        reloadConfig,
        refresh,
        loginWithToken,
      }}
    >
      {children}
    </StudioContext.Provider>
  );
}

/** Asked before the user leaves the current view. Pass null while there is nothing to protect. */
export function useNavigationGuard(guard: NavigationGuard | null): void {
  const { registerNavigationGuard } = useStudio();
  const latest = useRef(guard);
  latest.current = guard;
  useEffect(() => registerNavigationGuard((go) => latest.current?.(go) ?? true), [registerNavigationGuard]);
}

export function useStudio(): StudioContextValue {
  const ctx = useContext(StudioContext);
  if (!ctx) throw new Error('useStudio must be used inside StudioProvider');
  return ctx;
}

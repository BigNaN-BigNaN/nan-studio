import { RemoteStudioClient } from '@nan-studio/client';
import type {
  AnyCommand,
  CaseId,
  CaseState,
  CaseSummary,
  CommandResult,
  ConfigSnapshotPublic,
  DispatchAck,
  EngineId,
  EngineModelsResult,
  EngineStatus,
  FederationStatus,
  HelloResponse,
  InboxItem,
  LeaseId,
  LeaseSummary,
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
import { asCaseId, asRunId, asWorkId, asWorkspaceId, resolveActiveTheme } from '@nan-studio/protocol';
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
import { buildStatusGroupedSidebar, buildUnifiedTaskItems } from './taskSidebarModel.js';
import {
  applyThemeToDocument,
  getSystemPrefersDark,
  saveThemeCache,
  subscribeSystemColorScheme,
} from './themeRuntime.js';

export type StudioViewId = 'home' | 'work' | 'agents' | 'settings' | 'federation';

export type StudioNavTarget = StudioViewId | 'workspaces' | 'assistant' | 'chat' | 'overview' | 'canvas';

export type SettingsSubTab = 'workspaces' | 'engines' | 'appearance' | 'advanced';
export type AgentsSubTab = 'agents' | 'assets' | 'flows' | 'assistant';

export type ActiveTaskSelection =
  | { readonly kind: 'case'; readonly id: CaseId }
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
  readonly caseId: CaseId | null;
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
      caseId: null,
      workId: null,
      runId: null,
      workspaceId: null,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawView = params.get('view');
  const rawCase = params.get('case')?.trim();
  const rawWork = params.get('work')?.trim();
  const rawRun = params.get('run')?.trim();
  const rawWs = params.get('workspace')?.trim();

  const caseId = rawCase ? asCaseId(rawCase) : null;
  const workId = rawWork ? asWorkId(rawWork) : null;
  const runId = rawRun ? asRunId(rawRun) : null;

  let view: StudioViewId = 'home';
  let settingsSubTab: SettingsSubTab = 'workspaces';
  let agentsSubTab: AgentsSubTab = 'agents';
  let activeTask: ActiveTaskSelection = null;
  let hasExplicitView = false;

  if (rawView === 'home' || rawView === 'overview' || rawView === 'desk') {
    view = 'home';
    hasExplicitView = true;
  } else if (rawView === 'workspaces') {
    view = 'settings';
    settingsSubTab = 'workspaces';
    hasExplicitView = true;
  } else if (rawView === 'settings') {
    view = 'settings';
    settingsSubTab = 'engines';
    hasExplicitView = true;
  } else if (rawView === 'agents') {
    view = 'agents';
    agentsSubTab = 'agents';
    hasExplicitView = true;
  } else if (rawView === 'assistant') {
    view = 'agents';
    agentsSubTab = 'assistant';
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
    if (caseId) activeTask = { kind: 'case', id: caseId };
    else if (workId) activeTask = { kind: 'work', id: workId };
    hasExplicitView = true;
  } else if (caseId) {
    view = 'work';
    activeTask = { kind: 'case', id: caseId };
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
    caseId,
    workId,
    runId,
    workspaceId: rawWs ? asWorkspaceId(rawWs) : null,
  };
}

export interface StudioContextValue {
  readonly client: RemoteStudioClient;
  readonly authRequired: boolean;
  readonly authError: string | null;
  readonly hello: HelloResponse | null;
  readonly works: readonly WorkSummary[];
  readonly runs: readonly RunSummary[];
  readonly leases: readonly LeaseSummary[];
  readonly cases: readonly CaseSummary[];
  readonly inbox: readonly InboxItem[];
  readonly config: ConfigSnapshotPublic | null;
  readonly engines: readonly EngineStatus[];
  readonly enginesLoading: boolean;
  readonly federation: FederationStatus | null;
  readonly activeWorkspaceId: WorkspaceId | null;
  readonly activeRunId: RunId | null;
  readonly activeCaseId: CaseId | null;
  readonly activeWorkId: WorkId | null;
  readonly activeLeaseId: LeaseId | null;
  readonly activeCase: CaseState | null;
  readonly activeWork: WorkState | null;
  readonly pendingRootChatCaseId: CaseId | null;
  readonly consumePendingRootChatCaseId: () => void;
  readonly activeTask: ActiveTaskSelection;
  readonly fromCaseId: CaseId | null;
  readonly settingsSubTab: SettingsSubTab;
  readonly agentsSubTab: AgentsSubTab;
  readonly activeTheme: ThemeConfig;
  readonly activeThemeSource: ThemeLayer;
  readonly activeThemeFallbackReason?: string;
  readonly systemPrefersDark: boolean;
  readonly view: StudioViewId;
  setView(view: StudioNavTarget): void;
  setSettingsSubTab(tab: SettingsSubTab): void;
  setAgentsSubTab(tab: AgentsSubTab): void;
  selectWorkspace(workspaceId: WorkspaceId | null): Promise<boolean>;
  selectRun(runId: RunId | null): void;
  openTask(task: ActiveTaskSelection): void;
  openCase(caseId: CaseId, opts?: { readonly openRootChat?: boolean }): void;
  openWork(workId: WorkId, opts?: { readonly fromCaseId?: CaseId | null }): void;
  openChatRun(runId?: RunId | null): void;
  selectCase(caseId: CaseId | null): void;
  selectWork(workId: WorkId | null): void;
  selectLease(leaseId: LeaseId | null): void;
  openInCanvas(opts: {
    readonly caseId?: CaseId;
    readonly workId?: WorkId;
    readonly leaseId?: LeaseId;
  }): void;
  dispatch(cmd: AnyCommand): Promise<boolean>;
  dispatchResult(cmd: AnyCommand): Promise<CommandResult<DispatchAck>>;
  deleteRun(runId: RunId): Promise<CommandResult<void>>;
  deleteWork(workId: WorkId): Promise<CommandResult<void>>;
  deleteCase(caseId: CaseId): Promise<CommandResult<void>>;
  probeEngines(force?: boolean): Promise<readonly EngineStatus[]>;
  refreshEngineModels(engineId: EngineId): Promise<EngineModelsResult | null>;
  reloadConfig(): Promise<void>;
  refresh(): Promise<void>;
  loginWithToken(token: string): Promise<void>;
}

const StudioContext = createContext<StudioContextValue | null>(null);

export function StudioProvider({ children }: { readonly children: ReactNode }) {
  const [tokenOverride, setTokenOverride] = useState<string | undefined>(undefined);
  const clientRef = useRef<RemoteStudioClient | null>(null);
  if (!clientRef.current) {
    clientRef.current = new RemoteStudioClient({ baseUrl: window.location.origin });
  }

  const initialRoute = useRef(parseInitialRoute()).current;
  const explicitRouteRef = useRef(initialRoute.hasExplicitView);
  const appliedRawViewTaskRef = useRef(false);

  const [authRequired, setAuthRequired] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [hello, setHello] = useState<HelloResponse | null>(null);
  const [works, setWorks] = useState<readonly WorkSummary[]>([]);
  const [runs, setRuns] = useState<readonly RunSummary[]>([]);
  const [leases, setLeases] = useState<readonly LeaseSummary[]>([]);
  const [cases, setCases] = useState<readonly CaseSummary[]>([]);
  const [inbox, setInbox] = useState<readonly InboxItem[]>([]);
  const [config, setConfig] = useState<ConfigSnapshotPublic | null>(null);
  const [engines, setEngines] = useState<readonly EngineStatus[]>([]);
  const [enginesLoading, setEnginesLoading] = useState(false);
  const [federation, setFederation] = useState<FederationStatus | null>(null);

  const [viewState, setViewState] = useState<StudioViewId>(initialRoute.view);
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>(initialRoute.settingsSubTab);
  const [agentsSubTab, setAgentsSubTab] = useState<AgentsSubTab>(initialRoute.agentsSubTab);
  const [activeTask, setActiveTask] = useState<ActiveTaskSelection>(initialRoute.activeTask);
  const [fromCaseId, setFromCaseId] = useState<CaseId | null>(null);

  const [activeWorkspaceId, setActiveWorkspaceId] = useState<WorkspaceId | null>(initialRoute.workspaceId);
  const [activeRunId, setActiveRunId] = useState<RunId | null>(initialRoute.runId);
  const [activeCaseId, setActiveCaseId] = useState<CaseId | null>(initialRoute.caseId);
  const [activeWorkId, setActiveWorkId] = useState<WorkId | null>(initialRoute.workId);
  const [activeLeaseId, setActiveLeaseId] = useState<LeaseId | null>(null);
  const [activeCase, setActiveCase] = useState<CaseState | null>(null);
  const [activeWork, setActiveWork] = useState<WorkState | null>(null);
  const [pendingRootChatCaseId, setPendingRootChatCaseId] = useState<CaseId | null>(null);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());
  const worksFetchSeqRef = useRef(0);
  const runsFetchSeqRef = useRef(0);
  const casesFetchSeqRef = useRef(0);
  const activeCaseIdRef = useRef<CaseId | null>(activeCaseId);
  activeCaseIdRef.current = activeCaseId;
  const activeWorkIdRef = useRef<WorkId | null>(activeWorkId);
  activeWorkIdRef.current = activeWorkId;
  const activeCaseFetchSeqRef = useRef(0);
  const activeWorkFetchSeqRef = useRef(0);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshQueuedRef = useRef(false);

  const consumePendingRootChatCaseId = useCallback(() => {
    setPendingRootChatCaseId(null);
  }, []);

  const openTask = useCallback((task: ActiveTaskSelection) => {
    explicitRouteRef.current = true;
    setActiveTask(task);
    setFromCaseId(null);
    if (task?.kind === 'case') {
      activeCaseIdRef.current = task.id;
      activeCaseFetchSeqRef.current += 1;
      setActiveCaseId(task.id);
    } else if (task?.kind === 'work') {
      activeWorkIdRef.current = task.id;
      activeWorkFetchSeqRef.current += 1;
      setActiveWorkId(task.id);
    } else if (task?.kind === 'chat') {
      setActiveRunId(task.id);
    }
    setViewState('work');
  }, []);

  const openCase = useCallback(
    (caseId: CaseId, opts?: { readonly openRootChat?: boolean }) => {
      if (opts?.openRootChat) {
        setPendingRootChatCaseId(caseId);
      }
      openTask({ kind: 'case', id: caseId });
    },
    [openTask],
  );

  const openWork = useCallback((workId: WorkId, opts?: { readonly fromCaseId?: CaseId | null }) => {
    explicitRouteRef.current = true;
    activeWorkIdRef.current = workId;
    activeWorkFetchSeqRef.current += 1;
    setActiveWorkId(workId);
    setFromCaseId(opts?.fromCaseId ?? null);
    setActiveTask({ kind: 'work', id: workId });
    setViewState('work');
  }, []);

  const openChatRun = useCallback(
    (runId?: RunId | null) => {
      explicitRouteRef.current = true;
      setFromCaseId(null);
      if (runId) {
        setActiveRunId(runId);
        setActiveTask({ kind: 'chat', id: runId });
      } else if (activeRunId) {
        setActiveTask({ kind: 'chat', id: activeRunId });
      }
      setViewState('work');
    },
    [activeRunId],
  );

  const setView = useCallback(
    (target: StudioNavTarget) => {
      explicitRouteRef.current = true;
      if (target === 'home' || target === 'overview') {
        setViewState('home');
        return;
      }
      if (target === 'workspaces') {
        setSettingsSubTab('workspaces');
        setViewState('settings');
        return;
      }
      if (target === 'settings') {
        setViewState('settings');
        return;
      }
      if (target === 'assistant') {
        setAgentsSubTab('assistant');
        setViewState('agents');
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
        if (activeCaseId) setActiveTask({ kind: 'case', id: activeCaseId });
        else if (activeWorkId) setActiveTask({ kind: 'work', id: activeWorkId });
        setViewState('work');
        return;
      }
      setViewState(target);
    },
    [activeRunId, activeCaseId, activeWorkId],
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
    applyThemeToDocument(resolvedTheme.theme);
    if (config) {
      saveThemeCache(resolvedTheme.theme);
    }
  }, [config, resolvedTheme.theme]);

  const loadSnapshot = useCallback(
    async (c: RemoteStudioClient) => {
      const h = await c.hello();
      if (!h.ok) {
        if (h.error.code === 'UNAUTHENTICATED') {
          setAuthRequired(true);
          setAuthError(h.error.message);
        }
        return;
      }
      setAuthRequired(false);
      setAuthError(null);
      setHello(h.value);

      const wSeq = ++worksFetchSeqRef.current;
      const rSeq = ++runsFetchSeqRef.current;
      const cSeq = ++casesFetchSeqRef.current;
      const [wRes, rRes, lRes, cRes, iRes, cfgRes, engRes] = await Promise.all([
        c.listWorks(),
        c.listRuns(),
        c.listLeases(),
        c.listCases(),
        c.getInbox(),
        c.getConfigSnapshot(),
        c.listEngines(false),
      ]);

      const nextWorks = wRes.ok ? wRes.value : [];
      const nextRuns = rRes.ok ? rRes.value : [];
      const nextLeases = lRes.ok ? lRes.value : [];
      const nextCases = cRes.ok ? cRes.value : [];
      const nextInbox = iRes.ok ? iRes.value : [];

      if (wRes.ok && wSeq === worksFetchSeqRef.current) {
        setWorks(nextWorks);
        setActiveWorkId((prev) => prev ?? nextWorks[0]?.id ?? null);
      }
      if (rRes.ok && rSeq === runsFetchSeqRef.current) {
        setRuns(nextRuns);
        setActiveRunId((prev) =>
          prev && nextRuns.some((r) => r.id === prev)
            ? prev
            : (nextRuns.find((r) => r.origin.kind === 'chat')?.id ?? nextRuns[0]?.id ?? null),
        );
      }
      if (lRes.ok) {
        setLeases(nextLeases);
        setActiveLeaseId((prev) =>
          prev && nextLeases.some((l) => l.id === prev) ? prev : (nextLeases[0]?.id ?? null),
        );
      }
      if (cRes.ok && cSeq === casesFetchSeqRef.current) {
        setCases(nextCases);
        const preferredCase = nextCases.find((cs) => cs.status === 'active') ?? nextCases[0];
        setActiveCaseId((prev) =>
          prev && nextCases.some((cs) => cs.id === prev) ? prev : (preferredCase?.id ?? null),
        );
      }
      if (iRes.ok) setInbox(nextInbox);
      if (cfgRes.ok) {
        setConfig(cfgRes.value);
        const nextWsId = cfgRes.value.activeWorkspaceId ?? cfgRes.value.workspaces[0]?.id ?? null;
        setActiveWorkspaceId((prev) => {
          if (prev && cfgRes.value.workspaces.some((w) => w.id === prev)) return prev;
          return nextWsId;
        });

        // Default landing route:
        // 1. No workspaces -> Settings -> 工作区 onboarding
        // 2. Otherwise -> Home (工作台), while pre-selecting top waiting/active task for 工作 view
        if (!explicitRouteRef.current) {
          explicitRouteRef.current = true;
          if (cfgRes.value.workspaces.length === 0) {
            setSettingsSubTab('workspaces');
            setViewState('settings');
          } else {
            const unified = buildUnifiedTaskItems({
              cases: nextCases,
              works: nextWorks,
              runs: nextRuns,
              inbox: nextInbox,
              leases: nextLeases,
            });
            const grouped = buildStatusGroupedSidebar(unified, { showCompleted: false });
            const firstLanding =
              grouped.waiting[0] ?? grouped.pinned[0] ?? grouped.active[0] ?? grouped.waitingRule[0] ?? null;
            setViewState('home');
            if (firstLanding) {
              if (firstLanding.kind === 'case') {
                setActiveCaseId(firstLanding.id);
                setActiveTask({ kind: 'case', id: firstLanding.id });
              } else if (firstLanding.kind === 'work') {
                setActiveWorkId(firstLanding.id);
                setActiveTask({ kind: 'work', id: firstLanding.id });
              } else {
                setActiveRunId(firstLanding.id);
                setActiveTask({ kind: 'chat', id: firstLanding.id });
              }
            }
          }
        } else if (!appliedRawViewTaskRef.current && !initialRoute.activeTask) {
          appliedRawViewTaskRef.current = true;
          if (initialRoute.rawView === 'canvas') {
            const preferredCase = nextCases.find((cs) => cs.status === 'active') ?? nextCases[0];
            if (preferredCase) {
              setActiveCaseId(preferredCase.id);
              setActiveTask({ kind: 'case', id: preferredCase.id });
            }
          } else if (initialRoute.rawView === 'chat') {
            const preferredChat = nextRuns.find((r) => r.origin.kind === 'chat') ?? nextRuns[0];
            if (preferredChat) {
              setActiveRunId(preferredChat.id);
              setActiveTask({ kind: 'chat', id: preferredChat.id });
            }
          }
        }
      }
      if (engRes.ok) {
        setEngines(engRes.value);
      }

      if (h.value.federationEnabled) {
        const fRes = await c.getFederationStatus();
        if (fRes.ok) setFederation(fRes.value);
      } else {
        setFederation(null);
        setViewState((prev) => (prev === 'federation' ? 'home' : prev));
      }
    },
    [initialRoute],
  );

  const refreshActiveDetails = useCallback(
    async (c: RemoteStudioClient, cid: CaseId | null, wid: WorkId | null) => {
      const caseTask = (async () => {
        const seq = ++activeCaseFetchSeqRef.current;
        if (!cid) {
          setActiveCase(null);
          return;
        }
        const cr = await c.getCase(cid);
        if (seq !== activeCaseFetchSeqRef.current || activeCaseIdRef.current !== cid) return;
        setActiveCase(cr.ok ? cr.value : null);
      })();

      const workTask = (async () => {
        const seq = ++activeWorkFetchSeqRef.current;
        if (!wid) {
          setActiveWork(null);
          return;
        }
        const wr = await c.getWork(wid);
        if (seq !== activeWorkFetchSeqRef.current || activeWorkIdRef.current !== wid) return;
        setActiveWork(wr.ok ? wr.value : null);
      })();

      await Promise.all([caseTask, workTask]);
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
          await refreshActiveDetails(c, activeCaseIdRef.current, activeWorkIdRef.current);
        } while (refreshQueuedRef.current);
      } finally {
        refreshInFlightRef.current = null;
      }
    })();
    refreshInFlightRef.current = run;
    return run;
  }, [loadSnapshot, refreshActiveDetails]);

  useEffect(() => {
    clientRef.current?.dispose();
    const c = new RemoteStudioClient({
      baseUrl: window.location.origin,
      ...(tokenOverride ? { token: tokenOverride } : {}),
    });
    clientRef.current = c;

    let cancelled = false;
    const unsubs: Unsubscribe[] = [];

    void (async () => {
      await loadSnapshot(c);
      if (cancelled) return;
      unsubs.push(
        c.subscribeList('works', () => {
          const wSeq = ++worksFetchSeqRef.current;
          void c.listWorks().then((r) => {
            if (!cancelled && r.ok && wSeq === worksFetchSeqRef.current) setWorks(r.value);
          });
        }),
      );
      unsubs.push(
        c.subscribeList('runs', () => {
          const rSeq = ++runsFetchSeqRef.current;
          void c.listRuns().then((r) => {
            if (!cancelled && r.ok && rSeq === runsFetchSeqRef.current) {
              setRuns(r.value);
              setActiveRunId((prev) =>
                prev && r.value.some((item) => item.id === prev)
                  ? prev
                  : (r.value.find((item) => item.origin.kind === 'chat')?.id ?? r.value[0]?.id ?? null),
              );
            }
          });
        }),
      );
      unsubs.push(
        c.subscribeList('leases', () => {
          void c.listLeases().then((r) => {
            if (!cancelled && r.ok) setLeases(r.value);
          });
        }),
      );
      unsubs.push(
        c.subscribeList('cases', () => {
          const cSeq = ++casesFetchSeqRef.current;
          void c.listCases().then((r) => {
            if (!cancelled && r.ok && cSeq === casesFetchSeqRef.current) {
              setCases(r.value);
              const preferred = r.value.find((cs) => cs.status === 'active') ?? r.value[0];
              setActiveCaseId((prev) =>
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
  }, [tokenOverride, loadSnapshot]);

  useEffect(() => {
    const c = clientRef.current;
    if (!c || authRequired) return;
    void refreshActiveDetails(c, activeCaseId, activeWorkId);
  }, [activeCaseId, activeWorkId, authRequired, refreshActiveDetails]);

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
          setActiveRunId((cur) =>
            cur === runId
              ? (remaining.find((r) => r.origin.kind === 'chat')?.id ?? remaining[0]?.id ?? null)
              : cur,
          );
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
        return { ok: false, error: { code: 'STORE_UNAVAILABLE', message: '当前客户端不支持删除轻度流' } };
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

  const deleteCase = useCallback(
    async (caseId: CaseId): Promise<CommandResult<void>> => {
      const c = clientRef.current;
      if (!c?.deleteCase) {
        return { ok: false, error: { code: 'STORE_UNAVAILABLE', message: '当前客户端不支持删除规划图' } };
      }
      const res = await c.deleteCase(caseId);
      if (res.ok) {
        setCases((prev) => {
          const remaining = prev.filter((cs) => cs.id !== caseId);
          const preferred = remaining.find((cs) => cs.status === 'active') ?? remaining[0];
          setActiveCaseId((cur) => (cur === caseId ? (preferred?.id ?? null) : cur));
          return remaining;
        });
        setActiveCase((cur) => (cur?.id === caseId ? null : cur));
        setActiveTask((cur) => (cur?.kind === 'case' && cur.id === caseId ? null : cur));
        if (activeCase?.id === caseId) {
          setActiveWork((cur) => (cur && activeCase.workIds.includes(cur.id) ? null : cur));
          setActiveWorkId((cur) => (cur && activeCase.workIds.includes(cur) ? null : cur));
        }
        await refresh();
      }
      return res;
    },
    [activeCase, refresh],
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
        setEngines(res.value);
        return res.value;
      }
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
              models: data.models,
              modelOptions: data.modelOptions,
              ...(data.defaultModel !== undefined ? { defaultModel: data.defaultModel } : {}),
            }
          : e,
      ),
    );
    return data;
  }, []);

  const reloadConfig = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    const res = await c.reloadConfig();
    if (res.ok) {
      setConfig(res.value);
      setActiveWorkspaceId(res.value.activeWorkspaceId ?? res.value.workspaces[0]?.id ?? null);
    }
  }, []);

  const openInCanvas = useCallback(
    (opts: { readonly caseId?: CaseId; readonly workId?: WorkId; readonly leaseId?: LeaseId }) => {
      explicitRouteRef.current = true;
      setFromCaseId(null);
      if (opts.caseId !== undefined) {
        activeCaseIdRef.current = opts.caseId;
        activeCaseFetchSeqRef.current += 1;
        setActiveCaseId(opts.caseId);
        setActiveTask({ kind: 'case', id: opts.caseId });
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

  const loginWithToken = useCallback(async (token: string) => {
    setTokenOverride(token.trim() || undefined);
  }, []);

  return (
    <StudioContext.Provider
      value={{
        client: clientRef.current,
        authRequired,
        authError,
        hello,
        works,
        runs,
        leases,
        cases,
        inbox,
        config,
        engines,
        enginesLoading,
        federation,
        activeWorkspaceId,
        activeRunId,
        activeCaseId,
        activeWorkId,
        activeLeaseId,
        activeCase,
        activeWork,
        pendingRootChatCaseId,
        consumePendingRootChatCaseId,
        activeTask,
        fromCaseId,
        settingsSubTab,
        agentsSubTab,
        activeTheme: resolvedTheme.theme,
        activeThemeSource: resolvedTheme.source,
        ...(resolvedTheme.fallbackReason !== undefined
          ? { activeThemeFallbackReason: resolvedTheme.fallbackReason }
          : {}),
        systemPrefersDark,
        view: viewState,
        setView,
        setSettingsSubTab,
        setAgentsSubTab,
        selectWorkspace,
        selectRun: setActiveRunId,
        openTask,
        openCase,
        openWork,
        openChatRun,
        selectCase: setActiveCaseId,
        selectWork: setActiveWorkId,
        selectLease: setActiveLeaseId,
        openInCanvas,
        dispatch,
        dispatchResult,
        deleteRun,
        deleteWork,
        deleteCase,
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

export function useStudio(): StudioContextValue {
  const ctx = useContext(StudioContext);
  if (!ctx) throw new Error('useStudio must be used inside StudioProvider');
  return ctx;
}

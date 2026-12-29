import type {
  BrowserSessionResult,
  CommandResult,
  ConfigSnapshotPublic,
  EngineStatus,
  FederationStatus,
  HelloResponse,
  InboxItem,
  LeaseSummary,
  PlanSummary,
  RunSummary,
  ThemeConfig,
  WorkSummary,
} from '@nan-studio/protocol';

export interface SnapshotSyncClient {
  hello(): Promise<CommandResult<HelloResponse>>;
  listWorks(): Promise<CommandResult<readonly WorkSummary[]>>;
  listRuns(): Promise<CommandResult<readonly RunSummary[]>>;
  listLeases(): Promise<CommandResult<readonly LeaseSummary[]>>;
  listPlans(): Promise<CommandResult<readonly PlanSummary[]>>;
  getInbox(): Promise<CommandResult<readonly InboxItem[]>>;
  getConfigSnapshot(): Promise<CommandResult<ConfigSnapshotPublic>>;
  listEngines(force?: boolean): Promise<CommandResult<readonly EngineStatus[]>>;
  getFederationStatus(): Promise<CommandResult<FederationStatus>>;
}

export interface BrowserSessionClient {
  createBrowserSession(token?: string): Promise<CommandResult<BrowserSessionResult>>;
}

export interface ProgressiveSnapshotHandlers {
  readonly isCancelled?: () => boolean;
  readonly onHello: (hello: HelloResponse) => void;
  readonly onUnauthenticated: (message: string) => void;
  readonly onWorks: (works: readonly WorkSummary[]) => void;
  readonly onRuns: (runs: readonly RunSummary[]) => void;
  readonly onLeases: (leases: readonly LeaseSummary[]) => void;
  readonly onPlans: (plans: readonly PlanSummary[]) => void;
  readonly onInbox: (inbox: readonly InboxItem[]) => void;
  readonly onConfig: (config: ConfigSnapshotPublic) => void;
  readonly onEnginesStart?: () => void;
  readonly onEngines: (engines: readonly EngineStatus[]) => void;
  readonly onEnginesError?: () => void;
  readonly onEnginesEnd?: () => void;
  readonly onFederation: (status: FederationStatus | null) => void;
}

export interface CoreSnapshotResult {
  readonly ok: boolean;
  readonly hello: HelloResponse | null;
  readonly works: readonly WorkSummary[];
  readonly runs: readonly RunSummary[];
  readonly leases: readonly LeaseSummary[];
  readonly plans: readonly PlanSummary[];
  readonly inbox: readonly InboxItem[];
  readonly incomplete?: boolean;
  readonly config: ConfigSnapshotPublic | null;
}

/**
 * Only apply and persist theme from StudioContext once config has loaded,
 * preserving the cached theme applied early by applyCachedThemeEarly().
 */
export function syncThemeFromConfig(
  config: ConfigSnapshotPublic | null,
  theme: ThemeConfig,
  applyTheme: (theme: ThemeConfig) => void,
  saveCache: (theme: ThemeConfig) => void,
): boolean {
  if (!config) return false;
  applyTheme(theme);
  saveCache(theme);
  return true;
}

export async function exchangeTokenForBrowserSession(
  client: BrowserSessionClient,
  rawToken: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  const trimmed = rawToken.trim();
  if (!trimmed) {
    return { ok: false, message: '请输入访问令牌' };
  }
  const res = await client.createBrowserSession(trimmed);
  if (!res.ok) {
    if (res.error.code === 'UNAUTHENTICATED') {
      return { ok: false, message: '访问令牌无效，请检查后重试' };
    }
    if (res.error.code === 'FORBIDDEN') {
      return { ok: false, message: '该令牌权限不足，无法登录工作台' };
    }
    return { ok: false, message: res.error.message || '登录失败，请稍后重试' };
  }
  return { ok: true };
}

export async function runProgressiveSnapshot(
  client: SnapshotSyncClient,
  handlers: ProgressiveSnapshotHandlers,
): Promise<CoreSnapshotResult> {
  let accessRevoked = false;
  const cancelled = () => accessRevoked || (handlers.isCancelled?.() ?? false);
  const empty: CoreSnapshotResult = {
    ok: false,
    hello: null,
    works: [],
    runs: [],
    leases: [],
    plans: [],
    inbox: [],
    config: null,
  };
  const h = await client.hello();
  if (cancelled()) return empty;
  if (!h.ok) {
    if (h.error.code === 'UNAUTHENTICATED' || h.error.code === 'FORBIDDEN') {
      handlers.onUnauthenticated(h.error.message);
    }
    return empty;
  }

  handlers.onHello(h.value);

  let incomplete = false;
  const failed = (res: CommandResult<unknown>) => {
    incomplete = true;
    if (!cancelled() && !res.ok && (res.error.code === 'UNAUTHENTICATED' || res.error.code === 'FORBIDDEN')) {
      accessRevoked = true;
      handlers.onUnauthenticated('访问权限已变化，请重新登录');
    }
  };
  const worksPromise = client.listWorks().then((res) => {
    if (!cancelled() && res.ok) {
      handlers.onWorks(res.value);
      return res.value;
    }
    failed(res);
    return [] as readonly WorkSummary[];
  });

  const runsPromise = client.listRuns().then((res) => {
    if (!cancelled() && res.ok) {
      handlers.onRuns(res.value);
      return res.value;
    }
    failed(res);
    return [] as readonly RunSummary[];
  });

  const leasesPromise = client.listLeases().then((res) => {
    if (!cancelled() && res.ok) {
      handlers.onLeases(res.value);
      return res.value;
    }
    failed(res);
    return [] as readonly LeaseSummary[];
  });

  const plansPromise = client.listPlans().then((res) => {
    if (!cancelled() && res.ok) {
      handlers.onPlans(res.value);
      return res.value;
    }
    failed(res);
    return [] as readonly PlanSummary[];
  });

  const inboxPromise = client.getInbox().then((res) => {
    if (!cancelled() && res.ok) {
      handlers.onInbox(res.value);
      return res.value;
    }
    failed(res);
    return [] as readonly InboxItem[];
  });

  const configPromise = client.getConfigSnapshot().then((res) => {
    if (!cancelled() && res.ok) {
      handlers.onConfig(res.value);
      return res.value;
    }
    failed(res);
    return null;
  });

  // Slow/secondary probes run concurrently without blocking core snapshot readiness.
  handlers.onEnginesStart?.();
  void client
    .listEngines(false)
    .then(
      (res) => {
        if (!cancelled() && res.ok) {
          handlers.onEngines(res.value);
        } else if (!cancelled()) {
          handlers.onEnginesError?.();
        }
      },
      () => {
        if (!cancelled()) handlers.onEnginesError?.();
      },
    )
    .finally(() => {
      if (!cancelled()) {
        handlers.onEnginesEnd?.();
      }
    });

  if (h.value.federationEnabled) {
    void client.getFederationStatus().then((res) => {
      if (!cancelled() && res.ok) {
        handlers.onFederation(res.value);
      }
    });
  } else {
    handlers.onFederation(null);
  }

  const [works, runs, leases, plans, inbox, config] = await Promise.all([
    worksPromise,
    runsPromise,
    leasesPromise,
    plansPromise,
    inboxPromise,
    configPromise,
  ]);

  if (cancelled()) return empty;
  return {
    ok: true,
    ...(incomplete ? { incomplete } : {}),
    hello: h.value,
    works,
    runs,
    leases,
    plans,
    inbox,
    config,
  };
}

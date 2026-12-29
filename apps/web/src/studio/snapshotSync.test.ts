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
import { asAgentId, asRunId, asWorkspaceId, BUILTIN_THEMES, ok } from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  type BrowserSessionClient,
  exchangeTokenForBrowserSession,
  runProgressiveSnapshot,
  type SnapshotSyncClient,
  syncThemeFromConfig,
} from './snapshotSync.js';

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const sampleHello: HelloResponse = {
  instanceId: 'inst-1',
  build: {
    version: '0.1.0',
    buildId: '0.1.0-abc1234',
    channel: 'dev',
    protocol: { major: 1, minor: 0 },
  },
  busy: {
    runningNodes: [],
    runningRuns: [],
  },
  federationEnabled: false,
};

const sampleConfig: ConfigSnapshotPublic = {
  generation: 1,
  loadedAtMs: 1000,
  settingsEtag: 's1',
  workspacesEtag: 'w1',
  activeWorkspaceId: asWorkspaceId('ws-1'),
  workspaces: [],
  agents: [],
  flows: [],
  workTypes: [],
  assets: [],
  diagnostics: [],
  settings: {
    schemaVersion: 1,
    timeouts: { idleSec: 300, hardSec: null },
    engines: {},
    logging: { streamRetentionDays: 7, serverRetentionDays: 7 },
    channels: [],
    theme: { mode: 'system' },
  },
};

describe('exchangeTokenForBrowserSession', () => {
  it('rejects empty or whitespace token without calling client', async () => {
    const createBrowserSession = vi.fn<BrowserSessionClient['createBrowserSession']>();
    const res = await exchangeTokenForBrowserSession({ createBrowserSession }, '   ');
    expect(res).toEqual({ ok: false, message: '请输入访问令牌' });
    expect(createBrowserSession).not.toHaveBeenCalled();
  });

  it('trims token and succeeds when session is created', async () => {
    const session: BrowserSessionResult = {
      ok: true,
      expiresAtMs: Date.now() + 86_400_000,
    };
    const createBrowserSession = vi
      .fn<BrowserSessionClient['createBrowserSession']>()
      .mockResolvedValue(ok(session));
    const res = await exchangeTokenForBrowserSession({ createBrowserSession }, '  secret-token  ');
    expect(res).toEqual({ ok: true });
    expect(createBrowserSession).toHaveBeenCalledWith('secret-token');
  });

  it('maps UNAUTHENTICATED and FORBIDDEN errors to Simplified Chinese messages', async () => {
    const unauthClient: BrowserSessionClient = {
      createBrowserSession: async () => ({
        ok: false,
        error: { code: 'UNAUTHENTICATED', message: 'Invalid token' },
      }),
    };
    expect(await exchangeTokenForBrowserSession(unauthClient, 'bad')).toEqual({
      ok: false,
      message: '访问令牌无效，请检查后重试',
    });

    const forbiddenClient: BrowserSessionClient = {
      createBrowserSession: async () => ({
        ok: false,
        error: { code: 'FORBIDDEN', message: 'Forbidden' },
      }),
    };
    expect(await exchangeTokenForBrowserSession(forbiddenClient, 'agent-tok')).toEqual({
      ok: false,
      message: '该令牌权限不足，无法登录工作台',
    });
  });
});

describe('syncThemeFromConfig', () => {
  it('does not overwrite cached theme when config is null', () => {
    const applyTheme = vi.fn<(t: ThemeConfig) => void>();
    const saveCache = vi.fn<(t: ThemeConfig) => void>();
    const applied = syncThemeFromConfig(null, BUILTIN_THEMES[0]!, applyTheme, saveCache);
    expect(applied).toBe(false);
    expect(applyTheme).not.toHaveBeenCalled();
    expect(saveCache).not.toHaveBeenCalled();
  });

  it('applies and caches theme once config is available', () => {
    const applyTheme = vi.fn<(t: ThemeConfig) => void>();
    const saveCache = vi.fn<(t: ThemeConfig) => void>();
    const theme = BUILTIN_THEMES[0]!;
    const applied = syncThemeFromConfig(sampleConfig, theme, applyTheme, saveCache);
    expect(applied).toBe(true);
    expect(applyTheme).toHaveBeenCalledWith(theme);
    expect(saveCache).toHaveBeenCalledWith(theme);
  });
});

describe('runProgressiveSnapshot', () => {
  it('stops on UNAUTHENTICATED hello without fetching snapshot endpoints', async () => {
    const listWorks = vi.fn();
    const listConfig = vi.fn();
    const onUnauthenticated = vi.fn();
    const client: SnapshotSyncClient = {
      hello: async () => ({
        ok: false,
        error: { code: 'UNAUTHENTICATED', message: 'Auth required' },
      }),
      listWorks,
      listRuns: vi.fn(),
      listLeases: vi.fn(),
      listPlans: vi.fn(),
      getInbox: vi.fn(),
      getConfigSnapshot: listConfig,
      listEngines: vi.fn(),
      getFederationStatus: vi.fn(),
    };

    const res = await runProgressiveSnapshot(client, {
      onHello: vi.fn(),
      onUnauthenticated,
      onWorks: vi.fn(),
      onRuns: vi.fn(),
      onLeases: vi.fn(),
      onPlans: vi.fn(),
      onInbox: vi.fn(),
      onConfig: vi.fn(),
      onEngines: vi.fn(),
      onFederation: vi.fn(),
    });

    expect(res.ok).toBe(false);
    expect(onUnauthenticated).toHaveBeenCalledWith('Auth required');
    expect(listWorks).not.toHaveBeenCalled();
    expect(listConfig).not.toHaveBeenCalled();
  });

  it('[WEB-N09] [AC-14] discards late snapshot responses after access is revoked', async () => {
    const onUnauthenticated = vi.fn();
    const onRuns = vi.fn();
    const runs = makeDeferred<CommandResult<readonly RunSummary[]>>();
    const pending = runProgressiveSnapshot(
      {
        hello: async () => ok(sampleHello),
        listWorks: async () => ok([]),
        listRuns: () => runs.promise,
        listLeases: async () => ok([]),
        listPlans: async () => ({ ok: false, error: { code: 'FORBIDDEN', message: '无权查看' } }),
        getInbox: async () => ok([]),
        getConfigSnapshot: async () => ok(sampleConfig),
        listEngines: async () => ok([]),
        getFederationStatus: vi.fn(),
      },
      {
        onHello: vi.fn(),
        onUnauthenticated,
        onWorks: vi.fn(),
        onRuns,
        onLeases: vi.fn(),
        onPlans: vi.fn(),
        onInbox: vi.fn(),
        onConfig: vi.fn(),
        onEngines: vi.fn(),
        onFederation: vi.fn(),
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    runs.resolve(ok([]));
    expect((await pending).ok).toBe(false);
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    expect(onRuns).not.toHaveBeenCalled();
  });

  it('updates fast endpoints immediately and resolves core snapshot without waiting for slow listEngines', async () => {
    const worksDef = makeDeferred<CommandResult<readonly WorkSummary[]>>();
    const runsDef = makeDeferred<CommandResult<readonly RunSummary[]>>();
    const leasesDef = makeDeferred<CommandResult<readonly LeaseSummary[]>>();
    const plansDef = makeDeferred<CommandResult<readonly PlanSummary[]>>();
    const inboxDef = makeDeferred<CommandResult<readonly InboxItem[]>>();
    const configDef = makeDeferred<CommandResult<ConfigSnapshotPublic>>();
    const enginesDef = makeDeferred<CommandResult<readonly EngineStatus[]>>();

    const events: string[] = [];

    const client: SnapshotSyncClient = {
      hello: async () => ok(sampleHello),
      listWorks: () => worksDef.promise,
      listRuns: () => runsDef.promise,
      listLeases: () => leasesDef.promise,
      listPlans: () => plansDef.promise,
      getInbox: () => inboxDef.promise,
      getConfigSnapshot: () => configDef.promise,
      listEngines: () => enginesDef.promise,
      getFederationStatus: async () => ok({ enabled: false } as FederationStatus),
    };

    const snapshotPromise = runProgressiveSnapshot(client, {
      onHello: () => events.push('hello'),
      onUnauthenticated: vi.fn(),
      onWorks: () => events.push('works'),
      onRuns: () => events.push('runs'),
      onLeases: () => events.push('leases'),
      onPlans: () => events.push('plans'),
      onInbox: () => events.push('inbox'),
      onConfig: () => events.push('config'),
      onEnginesStart: () => events.push('engines:start'),
      onEngines: () => events.push('engines:done'),
      onEnginesEnd: () => events.push('engines:end'),
      onFederation: () => events.push('federation'),
    });

    // Resolve config first, then runs — callbacks must fire immediately before other endpoints resolve.
    await Promise.resolve();
    configDef.resolve(ok(sampleConfig));
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toContain('config');
    expect(events).not.toContain('runs');

    const runSummary: RunSummary = {
      id: asRunId('run-1'),
      title: '测试对话',
      engine: 'native',
      status: 'idle',
      origin: { kind: 'chat', agentId: asAgentId('agent-1'), workspaceId: asWorkspaceId('ws-1') },
      turnCount: 1,
      lastSeq: 1,
      updatedAtMs: 1000,
    };
    runsDef.resolve(ok([runSummary]));
    worksDef.resolve(ok([]));
    leasesDef.resolve(ok([]));
    plansDef.resolve(ok([]));
    inboxDef.resolve(ok([]));

    // Notice enginesDef is STILL unresolved! Core snapshot must complete without blocking on it.
    const core = await snapshotPromise;
    expect(core.ok).toBe(true);
    expect(core.runs).toHaveLength(1);
    expect(core.config).toEqual(sampleConfig);
    expect(events).not.toContain('engines:done');

    // Now resolve engines later
    enginesDef.resolve(ok([]));
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toContain('engines:done');
    expect(events).toContain('engines:end');
  });
});

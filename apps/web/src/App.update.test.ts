import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateCheckResponse, UpdateHint } from './studio/updateCheck.js';

interface HookHarness {
  states: unknown[];
  refs: Array<{ current: unknown }>;
  memos: Array<{ deps: unknown[] | undefined; value: unknown }>;
  effects: Array<{
    deps: unknown[] | undefined;
    effect: () => undefined | (() => void);
    cleanup?: (() => void) | undefined;
    ran: boolean;
  }>;
  cursor: number;
  resetCursor(): void;
  resetAll(): void;
  flushEffects(): void;
  cleanupAll(): void;
}

function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  return prev.some((v, i) => !Object.is(v, next[i]));
}

const hookHarness: HookHarness = {
  states: [],
  refs: [],
  memos: [],
  effects: [],
  cursor: 0,
  resetCursor() {
    this.cursor = 0;
  },
  resetAll() {
    this.cleanupAll();
    this.states = [];
    this.refs = [];
    this.memos = [];
    this.effects = [];
    this.cursor = 0;
  },
  flushEffects() {
    for (const slot of this.effects) {
      if (!slot || slot.ran) continue;
      slot.cleanup?.();
      const cleanup = slot.effect();
      slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
      slot.ran = true;
    }
  },
  cleanupAll() {
    for (const slot of this.effects) {
      if (!slot) continue;
      slot.cleanup?.();
      slot.cleanup = undefined;
    }
  },
};

const showToastMock = vi.fn<(message: string) => void>();
const broadcastUpdateHintMock = vi.fn<(hint: UpdateHint | null) => void>();
const fetchUpdateCheckMock =
  vi.fn<
    (opts?: {
      readonly force?: boolean;
      readonly signal?: AbortSignal;
    }) => Promise<UpdateCheckResponse | null>
  >();
let activeChannel: 'prod' | 'dev' | 'test' = 'prod';

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      const idx = hookHarness.cursor++;
      if (!(idx in hookHarness.states)) {
        hookHarness.states[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = hookHarness.states[idx] as T;
        hookHarness.states[idx] = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      };
      return [hookHarness.states[idx] as T, setState] as const;
    },
    useRef<T>(initial: T) {
      const idx = hookHarness.cursor++;
      if (!(idx in hookHarness.refs)) {
        hookHarness.refs[idx] = { current: initial };
      }
      return hookHarness.refs[idx] as { current: T };
    },
    useMemo<T>(factory: () => T, deps: unknown[]) {
      const idx = hookHarness.cursor++;
      const existing = hookHarness.memos[idx];
      if (!existing || depsChanged(existing.deps, deps)) {
        hookHarness.memos[idx] = { deps, value: factory() };
      }
      return hookHarness.memos[idx]?.value as T;
    },
    useEffect(effect: () => undefined | (() => void), deps?: unknown[]) {
      const idx = hookHarness.cursor++;
      const existing = hookHarness.effects[idx];
      if (!existing || depsChanged(existing.deps, deps)) {
        existing?.cleanup?.();
        hookHarness.effects[idx] = { deps, effect, cleanup: undefined, ran: false };
      }
    },
  };
});

vi.mock('./studio/StudioContext.js', () => ({
  useStudio: () => ({
    authRequired: false,
    authError: '',
    authSubmitting: false,
    initialLoading: false,
    hello: {
      build: {
        version: '1.3.9999',
        channel: activeChannel,
        buildId: '1.3.9999',
        protocol: { major: 1, minor: 0 },
      },
      federationEnabled: false,
    },
    config: { workspaces: [] },
    plans: [],
    activePlan: null,
    works: [],
    runs: [],
    inbox: [],
    leases: [],
    agentsSubTab: 'agents',
    settingsSubTab: 'appearance',
    setAgentsSubTab: vi.fn(),
    activeWorkspaceId: null,
    activeTask: null,
    view: 'home',
    setView: vi.fn(),
    openPlan: vi.fn(),
    openWork: vi.fn(),
    openChatRun: vi.fn(),
    openTask: vi.fn(),
    refresh: vi.fn(),
    loginWithToken: vi.fn(),
  }),
}));

vi.mock('./interaction/InteractionContext.js', () => ({
  useRegisterActionHandlers: vi.fn(),
  useInteraction: () => ({
    prefs: { version: 1, preset: 'hybrid', overrides: {} },
    isMac: false,
    pendingChord: null,
    toast: null,
    openPalette: vi.fn(),
    executeAction: vi.fn(),
    showToast: showToastMock,
  }),
}));

vi.mock('./studio/updateCheck.js', async () => {
  const actual = await vi.importActual<typeof import('./studio/updateCheck.js')>('./studio/updateCheck.js');
  return {
    ...actual,
    broadcastUpdateHint: (hint: UpdateHint | null) => broadcastUpdateHintMock(hint),
    fetchUpdateCheck: (opts?: { readonly force?: boolean; readonly signal?: AbortSignal }) =>
      fetchUpdateCheckMock(opts),
    subscribeUpdateHint: () => () => {},
    subscribeOpenUpdateModal: () => () => {},
  };
});

import { App } from './App.js';
import { SelfUpdateModal } from './components/interaction/SelfUpdateModal.js';
import { StatusBar } from './components/interaction/StatusBar.js';

interface ElementProps {
  children?: ReactNode;
  onClick?: () => void;
  hint?: UpdateHint | null;
  [key: string]: unknown;
}

function isElement(node: unknown): node is ReactElement<ElementProps> {
  return typeof node === 'object' && node !== null && 'type' in node && 'props' in node;
}

function collectElements(node: ReactNode, out: Array<ReactElement<ElementProps>> = []) {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, out);
    }
    return out;
  }
  if (isElement(node)) {
    out.push(node);
    collectElements(node.props.children, out);
  }
  return out;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function renderApp() {
  hookHarness.resetCursor();
  const tree = App();
  hookHarness.flushEffects();
  return tree;
}

function renderAppOnly() {
  hookHarness.resetCursor();
  return App();
}

const scenario2ManualResponse: UpdateCheckResponse = {
  available: true,
  currentVersion: '1.3.9999',
  currentIsStable: true,
  latestVersion: '1.4.8',
  latestStableVersion: null,
  latestUnstableVersion: '1.4.8',
  recommendedVersion: '1.4.8',
  availableVersions: [
    {
      version: '1.4.8',
      stability: 'unstable',
      isRecommended: true,
      updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
    },
  ],
  autoAvailable: false,
  manualAvailable: true,
  canUpdate: true,
  runningTaskCount: 0,
  updating: false,
};

const scenario2AutoResponse: UpdateCheckResponse = {
  available: false,
  currentVersion: '1.3.9999',
  currentIsStable: true,
  latestVersion: '1.3.9999',
  latestStableVersion: null,
  latestUnstableVersion: '1.4.8',
  recommendedVersion: '1.4.8',
  availableVersions: [
    {
      version: '1.4.8',
      stability: 'unstable',
      isRecommended: true,
      updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
    },
  ],
  autoAvailable: false,
  manualAvailable: true,
  canUpdate: false,
  runningTaskCount: 0,
  updating: false,
};

describe('App & StatusBar update entry behavior [REL-U05]', () => {
  const originalLocalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;

  beforeEach(() => {
    hookHarness.resetAll();
    showToastMock.mockReset();
    broadcastUpdateHintMock.mockReset();
    fetchUpdateCheckMock.mockReset();
    activeChannel = 'prod';

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        innerWidth: 1440,
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
      },
    });
  });

  afterEach(() => {
    hookHarness.cleanupAll();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: originalLocalStorage,
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
  });

  it('[REL-U05] shows topbar update button on auto and manual checks without auto-opening modal, and opens modal only on click', async () => {
    fetchUpdateCheckMock.mockResolvedValueOnce(scenario2ManualResponse);

    renderApp();
    expect(fetchUpdateCheckMock).toHaveBeenCalledTimes(1);
    expect(fetchUpdateCheckMock.mock.calls[0]?.[0]?.force).toBeUndefined();
    expect(fetchUpdateCheckMock.mock.calls[0]?.[0]?.signal).toBeInstanceOf(AbortSignal);

    await Promise.resolve();
    await Promise.resolve();

    const afterAutoElements = collectElements(renderAppOnly());
    const topbarUpdateBtn = afterAutoElements.find((el) => el.props['data-testid'] === 'topbar-update-btn');
    const modalAfterAuto = afterAutoElements.find((el) => el.type === SelfUpdateModal);
    expect(topbarUpdateBtn).toBeDefined();
    expect(modalAfterAuto?.props.hint).toBeNull();

    // StatusBar must not render any duplicate update button
    const statusBarElements = collectElements(StatusBar());
    expect(
      statusBarElements.find((el) => el.props['data-testid'] === 'statusbar-update-hint'),
    ).toBeUndefined();

    // Manual refresh also keeps modal closed until user clicks topbar-update-btn
    fetchUpdateCheckMock.mockResolvedValueOnce(scenario2ManualResponse);
    const versionBtn = afterAutoElements.find((el) => el.props['data-testid'] === 'topbar-version-btn');
    versionBtn?.props.onClick?.();
    await Promise.resolve();
    await Promise.resolve();

    const afterManualElements = collectElements(renderAppOnly());
    const modalAfterManual = afterManualElements.find((el) => el.type === SelfUpdateModal);
    expect(modalAfterManual?.props.hint).toBeNull();

    // Clicking the dedicated topbar "更新" button opens the modal
    const btnAfterManual = afterManualElements.find((el) => el.props['data-testid'] === 'topbar-update-btn');
    expect(btnAfterManual).toBeDefined();
    btnAfterManual?.props.onClick?.();

    const afterClickElements = collectElements(renderAppOnly());
    const modalAfterClick = afterClickElements.find((el) => el.type === SelfUpdateModal);
    expect(modalAfterClick?.props.hint?.recommendedVersion).toBe('1.4.8');
  });

  it('[REL-U05] aborts and ignores stale auto-check response when manual force refresh finishes first', async () => {
    const autoDeferred = createDeferred<UpdateCheckResponse | null>();
    const manualDeferred = createDeferred<UpdateCheckResponse | null>();

    fetchUpdateCheckMock
      .mockImplementationOnce(() => autoDeferred.promise)
      .mockImplementationOnce(() => manualDeferred.promise);

    const initialTree = renderApp();
    const autoSignal = fetchUpdateCheckMock.mock.calls[0]?.[0]?.signal;
    expect(autoSignal?.aborted).toBe(false);

    // User clicks version badge to force refresh while auto-check is still in-flight
    const versionBtn = collectElements(initialTree).find(
      (el) => el.props['data-testid'] === 'topbar-version-btn',
    );
    versionBtn?.props.onClick?.();
    expect(autoSignal?.aborted).toBe(true);
    expect(fetchUpdateCheckMock.mock.calls[1]?.[0]?.force).toBe(true);

    // Manual refresh resolves FIRST with unstable 1.4.8
    manualDeferred.resolve(scenario2ManualResponse);
    await Promise.resolve();
    await Promise.resolve();

    const afterManualTree = renderAppOnly();
    expect(
      collectElements(afterManualTree).find((el) => el.props['data-testid'] === 'topbar-update-btn'),
    ).toBeDefined();
    expect(broadcastUpdateHintMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ recommendedVersion: '1.4.8' }),
    );

    // Stale auto-check resolves AFTER manual refresh with available: false
    autoDeferred.resolve(scenario2AutoResponse);
    await Promise.resolve();
    await Promise.resolve();

    const afterStaleAutoTree = renderAppOnly();
    expect(
      collectElements(afterStaleAutoTree).find((el) => el.props['data-testid'] === 'topbar-update-btn'),
    ).toBeDefined();
    expect(broadcastUpdateHintMock).not.toHaveBeenCalledWith(null);
  });

  it('[REL-U05] does not run startup auto-check outside prod channel', () => {
    activeChannel = 'test';
    renderApp();
    expect(fetchUpdateCheckMock).not.toHaveBeenCalled();
  });
});

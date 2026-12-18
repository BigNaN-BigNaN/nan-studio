import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateHint } from '../../studio/updateCheck.js';

interface HookHarness {
  states: unknown[];
  refs: Array<{ current: unknown }>;
  callbacks: Array<{ deps: unknown[] | undefined; fn: unknown }>;
  cursor: number;
  resetCursor(): void;
  resetAll(): void;
}

const hookHarness: HookHarness = {
  states: [],
  refs: [],
  callbacks: [],
  cursor: 0,
  resetCursor() {
    this.cursor = 0;
  },
  resetAll() {
    this.states = [];
    this.refs = [];
    this.callbacks = [];
    this.cursor = 0;
  },
};

const showToastMock = vi.fn<(message: string) => void>();
const broadcastUpdateHintMock = vi.fn<(hint: UpdateHint | null) => void>();
const fetchUpdateCheckMock = vi.fn<() => Promise<null>>();
const triggerWebSelfUpdateMock = vi.fn();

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
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: unknown[]) {
      const idx = hookHarness.cursor++;
      const existing = hookHarness.callbacks[idx];
      if (
        !existing?.deps ||
        existing.deps.length !== deps.length ||
        existing.deps.some((d, i) => !Object.is(d, deps[i]))
      ) {
        hookHarness.callbacks[idx] = { deps, fn };
      }
      return hookHarness.callbacks[idx]?.fn as T;
    },
    useEffect() {
      // No-op in synchronous element harness; cleanup not triggered between renders unless unmounted.
    },
  };
});

vi.mock('../../interaction/InteractionContext.js', () => ({
  useInteraction: () => ({
    showToast: showToastMock,
  }),
}));

vi.mock('../../studio/updateCheck.js', () => ({
  broadcastUpdateHint: (hint: UpdateHint | null) => broadcastUpdateHintMock(hint),
  fetchUpdateCheck: () => fetchUpdateCheckMock(),
  triggerWebSelfUpdate: (opts: { version: string }) => triggerWebSelfUpdateMock(opts),
}));

import { SelfUpdateModal } from './SelfUpdateModal.js';

interface ElementProps {
  className?: string;
  type?: string;
  disabled?: boolean;
  onClick?: () => void;
  style?: Record<string, unknown>;
  children?: ReactNode;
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

function textContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(textContent).join('');
  }
  if (isElement(node)) {
    return textContent(node.props.children);
  }
  return '';
}

function renderModal(hint: UpdateHint | null, onClose: () => void, initialBuildId?: string) {
  hookHarness.resetCursor();
  return SelfUpdateModal(
    initialBuildId !== undefined ? { hint, onClose, initialBuildId } : { hint, onClose },
  );
}

const sampleHint: UpdateHint = {
  currentVersion: '0.1.6',
  latestVersion: '0.1.7',
  canUpdate: true,
  updateCommand: 'npm install -g @nan-studio/cli@0.1.7 --prefer-online',
  runningTaskCount: 0,
  updating: false,
};

describe('SelfUpdateModal', () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    hookHarness.resetAll();
    showToastMock.mockReset();
    broadcastUpdateHintMock.mockReset();
    fetchUpdateCheckMock.mockReset();
    fetchUpdateCheckMock.mockResolvedValue(null);
    triggerWebSelfUpdateMock.mockReset();

    const reloadMock = vi.fn();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        setInterval: globalThis.setInterval.bind(globalThis),
        clearInterval: globalThis.clearInterval.bind(globalThis),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        location: {
          reload: reloadMock,
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
    globalThis.fetch = originalFetch;
  });

  it('renders .modal-scrim-btn before the elevated dialog card and closes only when idle', () => {
    const onClose = vi.fn();
    const tree = renderModal(sampleHint, onClose);
    expect(isElement(tree)).toBe(true);
    if (!isElement(tree)) return;

    expect(tree.props.className).toBe('modal-backdrop');
    const children = Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children];
    const scrimBtn = children[0];
    const dialogCard = children[1];

    expect(isElement(scrimBtn)).toBe(true);
    expect(isElement(dialogCard)).toBe(true);
    if (!isElement(scrimBtn) || !isElement(dialogCard)) return;

    expect(scrimBtn.type).toBe('button');
    expect(scrimBtn.props.type).toBe('button');
    expect(scrimBtn.props.className).toBe('modal-scrim-btn');
    expect(scrimBtn.props['aria-label']).toBe('关闭弹窗');
    expect(scrimBtn.props.disabled).toBe(false);

    expect(dialogCard.props['data-testid']).toBe('self-update-modal');
    expect(dialogCard.props.style).toMatchObject({ position: 'relative', zIndex: 1 });

    // Clicking scrim when idle invokes onClose
    scrimBtn.props.onClick?.();
    expect(onClose).toHaveBeenCalledTimes(1);

    // Trigger update to enter busy (submitting) state
    triggerWebSelfUpdateMock.mockImplementation(() => new Promise(() => {}));
    const elements = collectElements(tree);
    const confirmBtn = elements.find((el) => el.props['data-testid'] === 'self-update-confirm-btn');
    expect(confirmBtn).toBeDefined();
    confirmBtn?.props.onClick?.();

    const busyTree = renderModal(sampleHint, onClose);
    const busyElements = collectElements(busyTree);
    const busyScrim = busyElements.find((el) => el.props.className === 'modal-scrim-btn');
    expect(busyScrim?.props.disabled).toBe(true);

    busyScrim?.props.onClick?.();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stops polling, enters reloading state, clears hint, and reloads when /api/hello returns 401', async () => {
    const onClose = vi.fn();
    triggerWebSelfUpdateMock.mockResolvedValue({
      ok: true,
      data: {
        status: 'scheduled',
        fromVersion: '0.1.6',
        toVersion: '0.1.7',
        command: 'npm install -g @nan-studio/cli@0.1.7 --prefer-online',
        startedAtMs: 1_000,
      },
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const initialTree = renderModal(sampleHint, onClose, 'build-old');
    const confirmBtn = collectElements(initialTree).find(
      (el) => el.props['data-testid'] === 'self-update-confirm-btn',
    );
    expect(confirmBtn).toBeDefined();

    // Start update -> resolves triggerWebSelfUpdate -> enters 'installing' and starts interval polling
    confirmBtn?.props.onClick?.();
    await vi.advanceTimersByTimeAsync(0);

    const installingTree = renderModal(sampleHint, onClose, 'build-old');
    const installingProgress = collectElements(installingTree).find(
      (el) => el.props['data-testid'] === 'self-update-progress',
    );
    expect(textContent(installingProgress)).toContain('正在后台下载并安装');

    // First poll tick at 1500ms hits /api/hello -> 401
    await vi.advanceTimersByTimeAsync(1500);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/hello', { cache: 'no-store' });
    expect(fetchUpdateCheckMock).not.toHaveBeenCalled();
    expect(broadcastUpdateHintMock).toHaveBeenCalledWith(null);
    expect(showToastMock).toHaveBeenCalledWith('新版本服务已重启，正在刷新页面…');

    // Reloading state is active and busy blocks scrim close
    const reloadingTree = renderModal(sampleHint, onClose, 'build-old');
    const reloadingElements = collectElements(reloadingTree);
    const reloadingProgress = reloadingElements.find(
      (el) => el.props['data-testid'] === 'self-update-progress',
    );
    expect(textContent(reloadingProgress)).toContain('正在刷新页面…');
    const reloadingScrim = reloadingElements.find((el) => el.props.className === 'modal-scrim-btn');
    expect(reloadingScrim?.props.disabled).toBe(true);

    // Not reloaded before 600ms delay, reloads at 600ms, and polling has stopped
    expect(window.location.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    expect(window.location.reload).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

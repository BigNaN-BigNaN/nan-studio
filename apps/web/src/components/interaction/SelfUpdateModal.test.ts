import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toUpdateHint, type UpdateHint } from '../../studio/updateCheck.js';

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

vi.mock('../../studio/updateCheck.js', async () => {
  const actual = await vi.importActual<typeof import('../../studio/updateCheck.js')>(
    '../../studio/updateCheck.js',
  );
  return {
    ...actual,
    broadcastUpdateHint: (hint: UpdateHint | null) => broadcastUpdateHintMock(hint),
    fetchUpdateCheck: () => fetchUpdateCheckMock(),
    triggerWebSelfUpdate: (opts: { version: string }) => triggerWebSelfUpdateMock(opts),
  };
});

import { SelfUpdateModal } from './SelfUpdateModal.js';

interface ElementProps {
  className?: string;
  type?: string;
  disabled?: boolean;
  checked?: boolean;
  onClick?: () => void;
  onChange?: () => void;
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
  currentVersion: '1.4.8',
  latestVersion: '1.4.9999',
  recommendedVersion: '1.4.9999',
  latestStableVersion: '1.4.9999',
  latestUnstableVersion: null,
  availableVersions: [
    {
      version: '1.4.9999',
      stability: 'stable',
      isRecommended: true,
      updateCommand: 'npm install -g nan-studio@1.4.9999 --prefer-online',
    },
  ],
  canUpdate: true,
  updateCommand: 'npm install -g nan-studio@1.4.9999 --prefer-online',
  runningTaskCount: 0,
  updating: false,
};

const dualOptionHint: UpdateHint = {
  currentVersion: '1.3.8',
  latestVersion: '1.3.9999',
  recommendedVersion: '1.3.9999',
  latestStableVersion: '1.3.9999',
  latestUnstableVersion: '1.4.8',
  availableVersions: [
    {
      version: '1.3.9999',
      stability: 'stable',
      isRecommended: true,
      updateCommand: 'npm install -g nan-studio@1.3.9999 --prefer-online',
    },
    {
      version: '1.4.8',
      stability: 'unstable',
      isRecommended: false,
      updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
    },
  ],
  canUpdate: true,
  updateCommand: 'npm install -g nan-studio@1.3.9999 --prefer-online',
  runningTaskCount: 0,
  updating: false,
};

const unstableOnlyHint: UpdateHint = {
  currentVersion: '1.4.7',
  latestVersion: '1.4.8',
  recommendedVersion: '1.4.8',
  latestStableVersion: null,
  latestUnstableVersion: '1.4.8',
  availableVersions: [
    {
      version: '1.4.8',
      stability: 'unstable',
      isRecommended: true,
      updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
    },
  ],
  canUpdate: true,
  updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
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

    const children = Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children];
    const primaryBackdrop = children[0];
    expect(isElement(primaryBackdrop)).toBe(true);
    if (!isElement(primaryBackdrop)) return;

    expect(primaryBackdrop.props.className).toBe('modal-backdrop');
    const backdropChildren = Array.isArray(primaryBackdrop.props.children)
      ? primaryBackdrop.props.children
      : [primaryBackdrop.props.children];
    const scrimBtn = backdropChildren[0];
    const dialogCard = backdropChildren[1];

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

  it('[REL-U06] defaults to stable version, allows switching to unstable, and requires secondary confirmation', async () => {
    const onClose = vi.fn();
    triggerWebSelfUpdateMock.mockResolvedValue({
      ok: true,
      data: {
        status: 'scheduled',
        fromVersion: '1.3.8',
        toVersion: '1.4.8',
        command: 'npm install -g nan-studio@1.4.8 --prefer-online',
        startedAtMs: 2_000,
      },
    });

    const initialTree = renderModal(dualOptionHint, onClose);
    const initialElements = collectElements(initialTree);
    const stableLabel = initialElements.find((el) => el.props['data-testid'] === 'self-update-option-stable');
    const unstableLabel = initialElements.find(
      (el) => el.props['data-testid'] === 'self-update-option-unstable',
    );
    const stableRadio = collectElements(stableLabel).find((el) => el.type === 'input');
    const unstableRadio = collectElements(unstableLabel).find((el) => el.type === 'input');
    expect(stableRadio?.props.checked).toBe(true);
    expect(unstableRadio?.props.checked).toBe(false);
    expect(textContent(initialTree)).toContain('发现新版本 v1.3.9999');
    expect(
      initialElements.find((el) => el.props['data-testid'] === 'self-update-unstable-risk'),
    ).toBeUndefined();
    expect(textContent(initialTree)).not.toContain('更新渠道');

    // Switch to unstable option
    unstableRadio?.props.onChange?.();
    const unstableSelectedTree = renderModal(dualOptionHint, onClose);
    const unstableSelectedElements = collectElements(unstableSelectedTree);
    const selectedUnstableLabel = unstableSelectedElements.find(
      (el) => el.props['data-testid'] === 'self-update-option-unstable',
    );
    expect(collectElements(selectedUnstableLabel).find((el) => el.type === 'input')?.props.checked).toBe(
      true,
    );
    expect(textContent(unstableSelectedTree)).toContain('npm install -g nan-studio@1.4.8 --prefer-online');

    // Clicking primary update button opens secondary confirmation without calling API
    const confirmBtn = unstableSelectedElements.find(
      (el) => el.props['data-testid'] === 'self-update-confirm-btn',
    );
    confirmBtn?.props.onClick?.();
    expect(triggerWebSelfUpdateMock).not.toHaveBeenCalled();

    const confirmDialogTree = renderModal(dualOptionHint, onClose);
    const confirmDialogElements = collectElements(confirmDialogTree);
    const secondaryDialog = confirmDialogElements.find(
      (el) => el.props['data-testid'] === 'self-update-unstable-confirm',
    );
    expect(secondaryDialog).toBeDefined();
    expect(textContent(secondaryDialog)).toContain(
      '当前选择的是非稳定版本，可能存在功能缺陷或兼容性问题，是否继续更新？',
    );

    const cancelBtn = confirmDialogElements.find(
      (el) => el.props['data-testid'] === 'self-update-unstable-cancel-btn',
    );
    const continueBtn = confirmDialogElements.find(
      (el) => el.props['data-testid'] === 'self-update-unstable-continue-btn',
    );
    expect(textContent(cancelBtn)).toBe('取消');
    expect(textContent(continueBtn)).toBe('继续更新');

    // Clicking Cancel dismisses secondary confirmation without invoking update
    cancelBtn?.props.onClick?.();
    const afterCancelTree = renderModal(dualOptionHint, onClose);
    expect(
      collectElements(afterCancelTree).find(
        (el) => el.props['data-testid'] === 'self-update-unstable-confirm',
      ),
    ).toBeUndefined();
    expect(triggerWebSelfUpdateMock).not.toHaveBeenCalled();

    // Open secondary confirmation again and click Continue
    collectElements(afterCancelTree)
      .find((el) => el.props['data-testid'] === 'self-update-confirm-btn')
      ?.props.onClick?.();
    const reopenedConfirmTree = renderModal(dualOptionHint, onClose);
    collectElements(reopenedConfirmTree)
      .find((el) => el.props['data-testid'] === 'self-update-unstable-continue-btn')
      ?.props.onClick?.();
    await vi.advanceTimersByTimeAsync(0);

    expect(triggerWebSelfUpdateMock).toHaveBeenCalledTimes(1);
    expect(triggerWebSelfUpdateMock).toHaveBeenCalledWith({ version: '1.4.8' });
  });

  it('[REL-U06] selects unstable by default with risk notice when only unstable is available', () => {
    const onClose = vi.fn();
    const tree = renderModal(unstableOnlyHint, onClose);
    const elements = collectElements(tree);

    const unstableLabel = elements.find((el) => el.props['data-testid'] === 'self-update-option-unstable');
    expect(collectElements(unstableLabel).find((el) => el.type === 'input')?.props.checked).toBe(true);
    expect(elements.find((el) => el.props['data-testid'] === 'self-update-option-stable')).toBeUndefined();
    const riskBanner = elements.find((el) => el.props['data-testid'] === 'self-update-unstable-risk');
    expect(riskBanner).toBeDefined();
    expect(textContent(riskBanner)).toContain('非稳定版');

    // Clicking confirm still requires secondary confirmation
    elements.find((el) => el.props['data-testid'] === 'self-update-confirm-btn')?.props.onClick?.();
    expect(triggerWebSelfUpdateMock).not.toHaveBeenCalled();
    const afterClickTree = renderModal(unstableOnlyHint, onClose);
    expect(
      collectElements(afterClickTree).find(
        (el) => el.props['data-testid'] === 'self-update-unstable-confirm',
      ),
    ).toBeDefined();
  });

  it('[REL-U06] updates stable-only option directly without secondary confirmation', async () => {
    const onClose = vi.fn();
    triggerWebSelfUpdateMock.mockResolvedValue({
      ok: true,
      data: {
        status: 'scheduled',
        fromVersion: '1.4.8',
        toVersion: '1.4.9999',
        command: 'npm install -g nan-studio@1.4.9999 --prefer-online',
        startedAtMs: 3_000,
      },
    });

    const tree = renderModal(sampleHint, onClose);
    const elements = collectElements(tree);
    const stableLabel = elements.find((el) => el.props['data-testid'] === 'self-update-option-stable');
    expect(collectElements(stableLabel).find((el) => el.type === 'input')?.props.checked).toBe(true);
    expect(elements.find((el) => el.props['data-testid'] === 'self-update-unstable-risk')).toBeUndefined();

    elements.find((el) => el.props['data-testid'] === 'self-update-confirm-btn')?.props.onClick?.();
    await vi.advanceTimersByTimeAsync(0);

    expect(triggerWebSelfUpdateMock).toHaveBeenCalledTimes(1);
    expect(triggerWebSelfUpdateMock).toHaveBeenCalledWith({ version: '1.4.9999' });
  });

  it('[REL-U06] requires risk notice and secondary confirmation for legacy payload missing stability metadata', () => {
    const onClose = vi.fn();
    const legacyHint = toUpdateHint({
      available: true,
      currentVersion: '1.3.8',
      latestVersion: '1.4.8',
      canUpdate: true,
      updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
      runningTaskCount: 0,
      updating: false,
    });
    expect(legacyHint).not.toBeNull();

    const tree = renderModal(legacyHint, onClose);
    const elements = collectElements(tree);
    expect(elements.find((el) => el.props['data-testid'] === 'self-update-unstable-risk')).toBeDefined();

    elements.find((el) => el.props['data-testid'] === 'self-update-confirm-btn')?.props.onClick?.();
    expect(triggerWebSelfUpdateMock).not.toHaveBeenCalled();

    const afterClickTree = renderModal(legacyHint, onClose);
    expect(
      collectElements(afterClickTree).find(
        (el) => el.props['data-testid'] === 'self-update-unstable-confirm',
      ),
    ).toBeDefined();
  });
});

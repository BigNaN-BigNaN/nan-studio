import type { LeaseSummary } from '@nan-studio/protocol';
import { asLeaseId, asWorkId, asWorkspaceId } from '@nan-studio/protocol';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface HookHarness {
  states: unknown[];
  memos: Array<{ deps: unknown[] | undefined; value: unknown }>;
  cursor: number;
  resetCursor(): void;
  resetAll(): void;
}

const hookHarness: HookHarness = {
  states: [],
  memos: [],
  cursor: 0,
  resetCursor() {
    this.cursor = 0;
  },
  resetAll() {
    this.states = [];
    this.memos = [];
    this.cursor = 0;
  },
};

const getLeaseMock = vi.fn();
const getWorkspaceBranchesMock = vi.fn();
const dispatchResultMock = vi.fn();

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
    useMemo<T>(factory: () => T, deps: unknown[]) {
      const idx = hookHarness.cursor++;
      const existing = hookHarness.memos[idx];
      if (
        !existing?.deps ||
        existing.deps.length !== deps.length ||
        existing.deps.some((d, i) => !Object.is(d, deps[i]))
      ) {
        hookHarness.memos[idx] = { deps, value: factory() };
      }
      return hookHarness.memos[idx]?.value as T;
    },
    useEffect() {
      // No-op in synchronous element harness.
    },
  };
});

vi.mock('../../studio/StudioContext.js', () => ({
  useStudio: () => ({
    client: {
      getLease: getLeaseMock,
      getWorkspaceBranches: getWorkspaceBranchesMock,
    },
    dispatchResult: dispatchResultMock,
  }),
}));

import { BranchMergeModal } from './BranchActionModals.js';

interface ElementProps {
  children?: ReactNode;
  onClick?: () => unknown;
  onChange?: (event: { target: { value: string } }) => void;
  value?: string;
  placeholder?: string;
  'data-testid'?: string;
  'aria-pressed'?: boolean;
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

function findByTestId(root: ReactNode, testId: string): ReactElement<ElementProps> {
  const found = collectElements(root).find((el) => el.props['data-testid'] === testId);
  if (!found) {
    throw new Error(`Element with data-testid="${testId}" not found`);
  }
  return found;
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

const sampleLease: LeaseSummary = {
  id: asLeaseId('lease-1'),
  owner: { kind: 'work', workId: asWorkId('work-1') },
  workspaceId: asWorkspaceId('ws-1'),
  strategy: 'worktree',
  status: 'mounted',
  branchName: 'work/demo-feature',
  targetBranch: 'main',
  lastSeq: 3,
  updatedAtMs: 1_700_000_000_000,
};

function renderMergeModal(onMerged = vi.fn(), onClose = vi.fn()) {
  hookHarness.resetCursor();
  return BranchMergeModal({
    open: true,
    lease: sampleLease,
    onMerged,
    onClose,
  });
}

describe('BranchMergeModal', () => {
  beforeEach(() => {
    hookHarness.resetAll();
    getLeaseMock.mockReset();
    getWorkspaceBranchesMock.mockReset();
    dispatchResultMock.mockReset();
    getLeaseMock.mockResolvedValue({ ok: true, value: { ...sampleLease, lastSeq: 5 } });
    dispatchResultMock.mockResolvedValue({ ok: true, value: {} });
  });

  it('defaults to squash merge and omits blank commitMessage', async () => {
    const tree = renderMergeModal();
    const squashBtn = findByTestId(tree, 'branch-merge-style-squash');
    const mergeBtn = findByTestId(tree, 'branch-merge-style-merge');
    const policyNotice = findByTestId(tree, 'branch-merge-policy-notice');
    const commitInput = findByTestId(tree, 'branch-merge-commit-message');

    expect(textContent(squashBtn)).toBe('压缩合并（推荐）');
    expect(squashBtn.props['aria-pressed']).toBe(true);
    expect(textContent(mergeBtn)).toBe('保留分支合并');
    expect(mergeBtn.props['aria-pressed']).toBe(false);
    expect(textContent(policyNotice)).toContain('压缩合并并自动清理工作分支');
    expect(commitInput.props.placeholder).toContain('留空');

    commitInput.props.onChange?.({ target: { value: '   \n  ' } });
    const rerendered = renderMergeModal();
    const confirmBtn = findByTestId(rerendered, 'branch-merge-confirm-btn');
    confirmBtn.props.onClick?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dispatchResultMock).toHaveBeenCalledWith({
      type: 'lease.land',
      leaseId: sampleLease.id,
      seenSeq: 5,
      style: 'squash',
      releaseAfter: true,
      targetBranch: 'main',
    });
  });

  it('allows switching to merge style and passes trimmed commitMessage', async () => {
    const onMerged = vi.fn();
    const onClose = vi.fn();
    const tree = renderMergeModal(onMerged, onClose);

    findByTestId(tree, 'branch-merge-style-merge').props.onClick?.();
    findByTestId(tree, 'branch-merge-commit-message').props.onChange?.({
      target: { value: '  feat: optimize lease land commit  ' },
    });

    const rerendered = renderMergeModal(onMerged, onClose);
    const squashBtn = findByTestId(rerendered, 'branch-merge-style-squash');
    const mergeBtn = findByTestId(rerendered, 'branch-merge-style-merge');
    const policyNotice = findByTestId(rerendered, 'branch-merge-policy-notice');

    expect(squashBtn.props['aria-pressed']).toBe(false);
    expect(mergeBtn.props['aria-pressed']).toBe(true);
    expect(textContent(policyNotice)).toContain('保留分支提交记录并自动清理工作分支');

    findByTestId(rerendered, 'branch-merge-confirm-btn').props.onClick?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dispatchResultMock).toHaveBeenCalledWith({
      type: 'lease.land',
      leaseId: sampleLease.id,
      seenSeq: 5,
      style: 'merge',
      releaseAfter: true,
      targetBranch: 'main',
      commitMessage: 'feat: optimize lease land commit',
    });
    expect(onMerged).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

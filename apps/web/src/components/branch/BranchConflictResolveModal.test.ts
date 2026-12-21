import type {
  AgentCatalogEntry,
  LeaseSummary,
  ResolveLeaseConflictInput,
  ResolveLeaseConflictResult,
} from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  asAgentId,
  asLeaseId,
  asRunId,
  asWorkId,
  asWorkspaceId,
  makeStreamId,
  ok,
} from '@nan-studio/protocol';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface HookHarness {
  states: unknown[];
  cursor: number;
  resetCursor(): void;
  resetAll(): void;
}

const hookHarness: HookHarness = {
  states: [],
  cursor: 0,
  resetCursor() {
    this.cursor = 0;
  },
  resetAll() {
    this.states = [];
    this.cursor = 0;
  },
};

const resolveLeaseConflictMock =
  vi.fn<
    (
      leaseId: ReturnType<typeof asLeaseId>,
      input?: ResolveLeaseConflictInput,
    ) => Promise<ReturnType<typeof ok<ResolveLeaseConflictResult>>>
  >();
const dispatchResultMock = vi.fn();

let mockAgents: readonly AgentCatalogEntry[] = [];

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
    useMemo<T>(factory: () => T) {
      return factory();
    },
    useEffect() {
      // No-op in synchronous element-tree test harness
    },
  };
});

vi.mock('../../studio/StudioContext.js', () => ({
  useStudio: () => ({
    client: {
      resolveLeaseConflict: resolveLeaseConflictMock,
      getLease: vi.fn(),
      getWorkspaceBranches: vi.fn(),
    },
    config: {
      agents: mockAgents,
    },
    dispatchResult: dispatchResultMock,
  }),
}));

vi.mock('../canvas/NodeConversationModal.js', () => ({
  NodeConversationModal: (props: Record<string, unknown>) => ({
    type: 'MockNodeConversationModal',
    props,
  }),
}));

import { BranchConflictResolveModal, filterConflictAgents } from './BranchConflictResolveModal.js';
import { BranchStatusBar } from './BranchStatusBar.js';

function collectElements(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (!node || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectElements(item, out);
    return out;
  }
  const el = node as ReactElement<{ children?: ReactNode; [key: string]: unknown }>;
  if (typeof el === 'object' && 'type' in el && 'props' in el) {
    out.push(el);
    if (el.props?.children !== undefined) {
      collectElements(el.props.children, out);
    }
  }
  return out;
}

function findByTestId(root: ReactNode, testId: string): ReactElement<{ [key: string]: unknown }> | undefined {
  return collectElements(root).find(
    (el) => (el.props as Record<string, unknown>)['data-testid'] === testId,
  ) as ReactElement<{ [key: string]: unknown }> | undefined;
}

function findByTypeName(root: ReactNode, name: string): ReactElement<{ [key: string]: unknown }> | undefined {
  return collectElements(root).find((el) => {
    if (typeof el.type === 'function') return el.type.name === name;
    return el.type === name;
  }) as ReactElement<{ [key: string]: unknown }> | undefined;
}

function makeAgentEntry(
  id: string,
  name: string,
  mode: 'auto' | 'ask' | 'read_only',
  status: 'valid' | 'invalid' = 'valid',
): AgentCatalogEntry {
  return {
    id: asAgentId(id),
    status,
    layer: 'workspace',
    etag: 'etag-1',
    diagnostics: [],
    config: {
      schemaVersion: 1,
      id: asAgentId(id),
      name,
      engine: 'codex',
      permission: { mode },
      timeouts: { idleSec: 60, hardSec: null },
      studioAccess: [],
      requiredLocks: [],
      persona: '',
      personaRef: { sha256: 'inline', size: 0, mime: 'text/markdown' },
      layer: 'workspace',
    },
  };
}

function makeConflictLease(overrides: Partial<LeaseSummary> = {}): LeaseSummary {
  return {
    id: asLeaseId('lease-conflict-1'),
    owner: { kind: 'work', workId: asWorkId('work-1') },
    workspaceId: asWorkspaceId('ws-1'),
    strategy: 'worktree',
    status: 'conflict',
    branchName: 'work/fix-a',
    targetBranch: 'main',
    effectiveCwd: '/tmp/wt-1',
    conflictFiles: ['src/a.ts', 'src/b.ts'],
    lastSeq: 5,
    updatedAtMs: 1000,
    ...overrides,
  };
}

describe('filterConflictAgents', () => {
  it('excludes assistant, invalid, and read_only agents', () => {
    const agents = [
      makeAgentEntry(ASSISTANT_AGENT_ID, '统筹助理', 'auto'),
      makeAgentEntry('reviewer', '只读审查', 'read_only'),
      makeAgentEntry('broken', '无效智能体', 'auto', 'invalid'),
      makeAgentEntry('coder', '开发智能体', 'auto'),
      makeAgentEntry('helper', '协作智能体', 'ask'),
    ];
    const filtered = filterConflictAgents(agents);
    expect(filtered.map((a) => a.id)).toEqual([asAgentId('coder'), asAgentId('helper')]);
  });
});

describe('BranchStatusBar & BranchConflictResolveModal', () => {
  beforeEach(() => {
    hookHarness.resetAll();
    resolveLeaseConflictMock.mockReset();
    dispatchResultMock.mockReset();
    mockAgents = [
      makeAgentEntry('reviewer', '只读审查', 'read_only'),
      makeAgentEntry('coder', '开发智能体', 'auto'),
    ];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders resolve conflict button and progress button in conflict banner', () => {
    const lease = makeConflictLease({ conflictResolveRunId: asRunId('run-resolve-9') });
    const renderBar = () => {
      hookHarness.resetCursor();
      return BranchStatusBar({
        lease,
        workspace: null,
      });
    };

    const tree1 = renderBar();
    const resolveBtn = findByTestId(tree1, 'branch-resolve-conflict-btn');
    const progressBtn = findByTestId(tree1, 'branch-resolve-progress-btn');
    const continueBtn = findByTestId(tree1, 'branch-continue-merge-btn');
    expect(resolveBtn).toBeDefined();
    expect(progressBtn).toBeDefined();
    expect(continueBtn).toBeDefined();

    // Clicking progress button opens NodeConversationModal with directRunId
    (progressBtn!.props['onClick'] as () => void)();
    const tree2 = renderBar();
    const convModal = findByTypeName(tree2, 'NodeConversationModal');
    expect(convModal?.props['open']).toBe(true);
    expect(convModal?.props['directRunId']).toBe(asRunId('run-resolve-9'));
    expect(dispatchResultMock).not.toHaveBeenCalled();
  });

  it('submits resolveLeaseConflict with selected agent and prompt without triggering merge', async () => {
    const lease = makeConflictLease();
    const onStarted = vi.fn();
    const onClose = vi.fn();

    resolveLeaseConflictMock.mockResolvedValue(
      ok({
        leaseId: lease.id,
        runId: asRunId('run-resolve-1'),
        agentId: asAgentId('coder'),
        effectiveCwd: '/tmp/wt-1',
        conflictFiles: ['src/a.ts', 'src/b.ts'],
        ack: { ok: true, fromSeq: 5, toSeq: 6, streamId: makeStreamId('lease', 'lease-conflict-1') },
      }),
    );

    const renderModal = () => {
      hookHarness.resetCursor();
      return BranchConflictResolveModal({
        open: true,
        lease,
        onStarted,
        onClose,
      });
    };

    const tree1 = renderModal();
    expect(findByTestId(tree1, 'branch-conflict-files-list')).toBeDefined();
    const select = findByTestId(tree1, 'branch-conflict-agent-select');
    const promptInput = findByTestId(tree1, 'branch-conflict-prompt-input');
    expect(select).toBeDefined();
    expect(promptInput).toBeDefined();

    (select!.props['onChange'] as (e: { target: { value: string } }) => void)({
      target: { value: 'coder' },
    });
    (promptInput!.props['onChange'] as (e: { target: { value: string } }) => void)({
      target: { value: '保留两边接口' },
    });

    const tree2 = renderModal();
    const confirmBtn = findByTestId(tree2, 'branch-conflict-resolve-confirm-btn');
    await (confirmBtn!.props['onClick'] as () => Promise<void>)();

    expect(resolveLeaseConflictMock).toHaveBeenCalledWith(lease.id, {
      agentId: asAgentId('coder'),
      prompt: '保留两边接口',
      seenSeq: 5,
    });
    expect(onStarted).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: asRunId('run-resolve-1'),
      }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dispatchResultMock).not.toHaveBeenCalled();
  });

  it('shows warning and disables submit when only read_only agents exist', () => {
    mockAgents = [makeAgentEntry('reviewer', '只读审查', 'read_only')];
    hookHarness.resetCursor();
    const tree = BranchConflictResolveModal({
      open: true,
      lease: makeConflictLease(),
      onStarted: vi.fn(),
      onClose: vi.fn(),
    });
    expect(findByTestId(tree, 'branch-conflict-no-agent-warn')).toBeDefined();
    const confirmBtn = findByTestId(tree, 'branch-conflict-resolve-confirm-btn');
    expect(confirmBtn?.props['disabled']).toBe(true);
  });

  it('one-click resolves conflict directly with autoContinue for locked child branch without modal', async () => {
    const lockedLease = makeConflictLease({
      targetBranch: 'plan/v019',
      parentBranch: 'plan/v019',
      targetBranchLocked: true,
    });
    resolveLeaseConflictMock.mockResolvedValue(
      ok({
        leaseId: lockedLease.id,
        runId: asRunId('run-quick-1'),
        agentId: asAgentId('coder'),
        effectiveCwd: '/tmp/wt-1',
        conflictFiles: ['src/a.ts'],
        ack: { ok: true, fromSeq: 5, toSeq: 6, streamId: makeStreamId('lease', 'lease-conflict-1') },
      }),
    );

    hookHarness.resetCursor();
    const tree = BranchStatusBar({
      lease: lockedLease,
      workspace: null,
    });
    const quickBtn = findByTestId(tree, 'branch-resolve-conflict-btn');
    expect(quickBtn).toBeDefined();
    expect(findByTestId(tree, 'branch-resolve-conflict-custom-btn')).toBeDefined();

    await (quickBtn!.props['onClick'] as () => Promise<void>)();
    expect(resolveLeaseConflictMock).toHaveBeenCalledWith(lockedLease.id, {
      autoContinue: true,
      seenSeq: 5,
    });
  });

  it('hides resolve trigger and highlights progress/continue buttons during resolving and resolved states', () => {
    const resolvingLease = makeConflictLease({
      conflictResolveStatus: 'running',
      conflictResolveRunId: asRunId('run-res-1'),
    });
    hookHarness.resetCursor();
    const resolvingTree = BranchStatusBar({ lease: resolvingLease, workspace: null });
    expect(findByTestId(resolvingTree, 'branch-resolve-conflict-btn')).toBeUndefined();
    expect(findByTestId(resolvingTree, 'branch-resolve-progress-btn')).toBeDefined();
    expect(findByTestId(resolvingTree, 'branch-continue-merge-btn')?.props['disabled']).toBe(true);

    hookHarness.resetAll();
    const resolvedLease = makeConflictLease({
      conflictResolveStatus: 'resolved',
      conflictResolveRunId: asRunId('run-res-1'),
    });
    hookHarness.resetCursor();
    const resolvedTree = BranchStatusBar({ lease: resolvedLease, workspace: null });
    expect(findByTestId(resolvedTree, 'branch-resolve-conflict-btn')).toBeUndefined();
    expect(findByTestId(resolvedTree, 'branch-continue-merge-btn')?.props['disabled']).toBe(false);
  });

  it('renders blocked banner with blockedError details and recovery actions when lease is blocked', async () => {
    const blockedLease = makeConflictLease({
      status: 'blocked',
      branchName: 'plan/mxwngvgu',
      targetBranch: 'main',
      blockedError: {
        code: 'LANDING_BLOCKED_DIRTY',
        message: '目标分支 "main" 所在工作目录存在未提交修改，请先提交或清理后再合并',
      },
    });
    dispatchResultMock.mockResolvedValue({ ok: true, value: {} });

    hookHarness.resetCursor();
    const tree = BranchStatusBar({ lease: blockedLease, workspace: null });
    const banner = findByTestId(tree, 'branch-blocked-banner');
    expect(banner).toBeDefined();
    expect(JSON.stringify(banner)).toContain('所在工作目录存在未提交修改');
    expect(JSON.stringify(banner)).toContain('请先在目标分支 main 所在工作目录提交、暂存或清理未提交改动');
    expect(findByTestId(tree, 'branch-blocked-retry-merge-btn')).toBeDefined();
    expect(findByTestId(tree, 'branch-sync-btn')?.props['disabled']).toBe(false);

    const clearBtn = findByTestId(tree, 'branch-blocked-clear-btn');
    expect(clearBtn).toBeDefined();
    await (clearBtn!.props['onClick'] as () => Promise<void>)();
    expect(dispatchResultMock).toHaveBeenCalledWith({
      type: 'lease.abort_landing',
      leaseId: blockedLease.id,
      seenSeq: 5,
    });
  });
});

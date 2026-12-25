import type {
  AgentCatalogEntry,
  CanvasMaterialNode,
  PlanNode,
  PlanState,
  RunId,
  TurnId,
  WorkState,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asLeaseId,
  asNodeId,
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  initialPlanState,
  STUDIO_GUIDE_AGENT_ID,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildDerivedNodeContextPrompt,
  buildQuickCreateMenuEntries,
  buildSelectableBranchOptions,
  canvasBranchLeases,
  canvasForkSources,
  combineContextAndPrompt,
  conversationPlannerInput,
  getFirstSelectableIndex,
  moveQuickCreateSelection,
  resolveQuickCreateBranchDefaults,
} from './canvasQuickCreateModel.js';

it('[PLAN-C11] 单聊规划只提交已引用轮次和选填要求', () => {
  const id = asPlanNodeId('run-source');
  const turnId = asTurnId('completed');
  const source = { id, title: '讨论', latestCompletedReply: { turnId, preview: '结论' } };
  const input = { kind: 'conversation', sourceNodeId: id, turnId };
  expect(conversationPlannerInput(source, '  ')).toEqual(input);
  expect(conversationPlannerInput(source, ' 限制范围 ')).toEqual({ ...input, supplement: '限制范围' });
  const failed = { id, title: '讨论', deliverySummary: '启动失败' };
  expect(conversationPlannerInput(failed, '  ')).toEqual({ kind: 'manual' });
  expect(conversationPlannerInput(failed, '新要求')).toEqual({ kind: 'manual', supplement: '新要求' });
});

function makeAgent(id: string, name: string, status: 'valid' | 'invalid' = 'valid'): AgentCatalogEntry {
  return {
    id: asAgentId(id),
    layer: 'workspace',
    status,
    etag: `e-${id}`,
    diagnostics: [],
    config:
      status === 'valid'
        ? {
            schemaVersion: 1,
            id: asAgentId(id),
            name,
            description: `${name} 描述`,
            engine: 'native',
            model: 'fake',
            permission: { mode: 'ask' },
            timeouts: { idleSec: 60, hardSec: null },
            studioAccess: [],
            requiredLocks: [],
            persona: 'p',
            personaRef: { sha256: 'x', size: 1, mime: 'text/plain' },
            layer: 'workspace',
          }
        : undefined,
  } as AgentCatalogEntry;
}

describe('canvasQuickCreateModel', () => {
  const agents = [
    makeAgent('core-dev', '核心开发'),
    makeAgent(STUDIO_GUIDE_AGENT_ID, '向导'),
    makeAgent('broken-agent', '损坏智能体', 'invalid'),
    makeAgent('qa-agent', '测试专家'),
  ];

  it('[PLAN-C01] [PLAN-C02] [PLAN-C06] orders menu: pinned assistant -> valid worker agents -> separator -> system nodes', () => {
    const entries = buildQuickCreateMenuEntries(agents);
    expect(entries.map((e) => (e.kind === 'separator' ? '---' : e.itemType))).toEqual([
      'assistant',
      'agent',
      'agent',
      '---',
      'branch_fork',
      'branch_merge',
      'lock_acquire',
      'lock_release',
    ]);
    expect(entries[0]?.kind === 'item' ? entries[0].badge : '').toBe('置顶');
    expect(entries.some((e) => e.kind === 'item' && e.agentId === STUDIO_GUIDE_AGENT_ID)).toBe(false);
    expect(entries.some((e) => e.kind === 'item' && e.agentId === 'broken-agent')).toBe(false);
  });

  it('[PLAN-C01] wraps Up/Down navigation while skipping separator', () => {
    const entries = buildQuickCreateMenuEntries(agents);
    expect(getFirstSelectableIndex(entries)).toBe(0);
    // 0 (assistant) -> 1 (core-dev) -> 2 (qa-agent) -> skips 3 (sep) -> 4 (fork) -> 5 (merge) -> 6 (lock_acquire) -> 7 (lock_release) -> 0
    expect(moveQuickCreateSelection(entries, 2, 1)).toBe(4);
    expect(moveQuickCreateSelection(entries, 4, -1)).toBe(2);
    expect(moveQuickCreateSelection(entries, 7, 1)).toBe(0);
    expect(moveQuickCreateSelection(entries, 0, -1)).toBe(7);
  });

  it('[PLAN-C03] deterministically formats pinned materials, run output, and lite-flow step summaries', () => {
    const material: CanvasMaterialNode = {
      id: 'mat_1',
      x: 10,
      y: 20,
      width: 256,
      height: 136,
      title: '设计约束',
      createdAtMs: 1700000000000,
      source: {
        kind: 'turn',
        runId: 'run_1' as RunId,
        turnId: 'turn_1' as TurnId,
        turnIndex: 1,
        snapshotHash: 'abcdef0123456789abcdef0123456789',
      },
      snapshot: {
        kind: 'turn',
        userPrompt: '确认约束',
        assistantText: '必须兼容离线场景与单机默认模式',
        partCount: 1,
        truncated: false,
      },
    };
    const runNode: PlanNode = {
      id: asPlanNodeId('n_run'),
      kind: 'run',
      title: '接口讨论',
      draft: false,
      status: 'completed',
      deliverySummary: '已确定 REST 接口字段',
    };
    const workId = asWorkId('w_1');
    const workNode: PlanNode = {
      id: asPlanNodeId('n_work'),
      kind: 'work',
      title: '旧版轻度流',
      draft: false,
      status: 'completed',
      folded: true,
      workId,
      stepProgress: '1/1',
    };
    const ws = {
      id: workId,
      plan: { nodes: [{ id: asNodeId('s1'), name: '执行修复', kind: 'task' }] },
      nodes: { s1: { status: 'completed', output: { summary: '修复了空指针异常' } } },
    } as unknown as WorkState;

    const ctx = buildDerivedNodeContextPrompt({
      selectedNodes: [runNode, workNode],
      selectedMaterials: [material],
      workStatesById: { [workId]: ws },
    });
    expect(ctx).toContain('### 引用固定素材（1）');
    expect(ctx).toContain('【轮次结论 · 设计约束 #abcdef01】');
    expect(ctx).toContain('必须兼容离线场景与单机默认模式');
    expect(ctx).toContain('### 引用节点（2）');
    expect(ctx).toContain('已确定 REST 接口字段');
    expect(ctx).toContain('步骤「执行修复」：修复了空指针异常');

    expect(combineContextAndPrompt(ctx, '请总结下一步')).toBe(`${ctx}\n\n---\n请总结下一步`);
    expect(combineContextAndPrompt('', '纯提示词')).toBe('纯提示词');
  });

  it('[PLAN-C05] derives fork base and merge target defaults from upstream branch_fork chain and deduplicates branch options', () => {
    const rootId = asPlanNodeId('root');
    const fork1Id = asPlanNodeId('fork_1');
    const fork2Id = asPlanNodeId('fork_2');
    const plan: PlanState = {
      ...initialPlanState,
      id: asPlanId('p_branch'),
      nodes: [
        { id: rootId, kind: 'root', title: 'Root', draft: false, status: 'completed' },
        {
          id: fork1Id,
          kind: 'branch_fork',
          title: 'Fork 1',
          draft: false,
          status: 'completed',
          branchName: 'plan/a',
          baseBranch: 'main',
          targetBranch: 'main',
        },
        {
          id: fork2Id,
          kind: 'branch_fork',
          title: 'Fork 2',
          draft: false,
          status: 'completed',
          branchName: 'plan/b',
          baseBranch: 'plan/a',
          targetBranch: 'plan/a',
        },
      ],
      edges: [
        { id: asPlanEdgeId('e1'), from: rootId, to: fork1Id, kind: 'sys', draft: false },
        { id: asPlanEdgeId('e2'), from: fork1Id, to: fork2Id, kind: 'sys', draft: false },
      ],
    };

    // [PLAN-P10][PLAN-C05] Plan baseline exists even without a legacy card.
    expect(canvasForkSources({ ...plan, nodes: [], edges: [] }, [], 'main')).toEqual([
      { kind: 'plan', name: 'main', label: 'main · 当前画布根分支' },
    ]);
    expect(canvasForkSources(plan, [], 'main').map((s) => [s.name, s.parentNodeId])).toEqual([
      ['main', rootId],
    ]);
    const lease = {
      id: asLeaseId('l'),
      workspaceId: asWorkspaceId('ws'),
      owner: { kind: 'plan', planId: plan.id },
      strategy: 'worktree',
      status: 'mounted',
      branchName: 'plan/live',
      lastSeq: 1,
      updatedAtMs: 1,
    } as const;
    const linked = {
      ...plan,
      nodes: plan.nodes.map((n) =>
        n.kind === 'branch_fork' ? { ...n, leaseId: lease.id, draft: n.id === fork2Id } : n,
      ),
    };
    const rootLease = { ...lease, id: asLeaseId('rootLease'), branchName: 'plan/root' };
    const otherFork = { ...lease, id: asLeaseId('second'), branchName: 'plan/second' };
    const withBoth = {
      ...linked,
      nodes: linked.nodes.map((n) => (n.id === fork2Id ? { ...n, leaseId: otherFork.id, draft: false } : n)),
    };
    expect(canvasBranchLeases(withBoth, [lease, otherFork, rootLease])).toEqual({
      planLease: rootLease,
      planMountedLeases: [lease, otherFork],
    });
    expect(canvasBranchLeases(linked, [lease]).planLease).toBeNull();
    expect(
      canvasForkSources(linked, [lease], 'main', lease.workspaceId).map((s) => [s.name, s.parentNodeId]),
    ).toEqual([
      ['main', rootId],
      ['plan/live', fork1Id],
    ]);
    expect(
      canvasForkSources(linked, [{ ...lease, status: 'released' }], 'main', lease.workspaceId),
    ).toHaveLength(1);
    expect(
      canvasForkSources(
        linked,
        [{ ...lease, owner: { kind: 'plan', planId: asPlanId('other') } }],
        'main',
        lease.workspaceId,
      ),
    ).toHaveLength(1);

    expect(
      canvasForkSources(linked, [{ ...lease, branchName: '  ' }], 'main', lease.workspaceId),
    ).toHaveLength(1);
    expect(canvasForkSources(linked, [lease], 'main', 'another')).toHaveLength(1);
    expect(
      canvasForkSources(plan, [lease], 'main', lease.workspaceId).filter((s) => s.kind === 'branch'),
    ).toEqual([]);
    const fromFork2 = resolveQuickCreateBranchDefaults({
      plan,
      sourceNodeId: fork2Id,
      defaultWorkspaceBaseBranch: 'main',
    });
    expect(fromFork2.forkBaseBranch).toBe('plan/b');
    expect(fromFork2.mergeTargetBranch).toBe('plan/a');
    expect(fromFork2.canvasActiveBranches).toEqual(['plan/a', 'plan/b']);

    const fromFork1 = resolveQuickCreateBranchDefaults({
      plan,
      sourceNodeId: fork1Id,
      defaultWorkspaceBaseBranch: 'main',
    });
    expect(fromFork1.forkBaseBranch).toBe('plan/a');
    expect(fromFork1.mergeTargetBranch).toBe('main');

    const detached = resolveQuickCreateBranchDefaults({
      plan,
      defaultWorkspaceBaseBranch: 'main',
    });
    expect(detached.forkBaseBranch).toBe('main');
    expect(detached.mergeTargetBranch).toBe('main');

    const opts = buildSelectableBranchOptions({
      workspaceBranches: [
        { name: 'main', commit: 'aaa', current: true, remote: false },
        { name: 'develop', commit: 'bbb', current: false, remote: false },
        { name: 'plan/a', commit: 'ccc', current: false, remote: false },
      ],
      canvasActiveBranches: ['plan/a', 'plan/b'],
      preferredBranch: 'release/v1',
      defaultBranch: 'main',
    });
    expect(opts.map((o) => o.name)).toEqual(['release/v1', 'plan/a', 'plan/b', 'main', 'develop']);
    expect(opts[1]?.label).toContain('画布分支');
    expect(opts[3]?.label).toContain('当前');
    expect(opts[3]?.label).toContain('默认');
  });

  it('[GIT-M11] [PLAN-C05] disables branch_fork when workspace worktree is disabled and formats branchPrefix', () => {
    // [PLAN-C01][PLAN-B28] No worker catalog is needed for the built-in conversation.
    const entries = buildQuickCreateMenuEntries([], {
      worktreeEnabled: false,
      resourceLocksEnabled: false,
    });
    expect(entries[1]).toMatchObject({ itemType: 'agent', agentId: STUDIO_GUIDE_AGENT_ID });
    const forkEntry = entries.find((e) => e.kind === 'item' && e.itemType === 'branch_fork');
    expect(forkEntry?.kind === 'item' && forkEntry.disabled).toBe(true);
    expect(forkEntry?.kind === 'item' && forkEntry.disabledReason).toContain('未开启 Git 独立工作树');

    const lockEntry = entries.find((e) => e.kind === 'item' && e.itemType === 'lock_acquire');
    expect(lockEntry?.kind === 'item' && lockEntry.subtitle).toContain('未启用资源锁');

    // moveQuickCreateSelection skips disabled branch_fork
    const forkIdx = entries.findIndex((e) => e.kind === 'item' && e.itemType === 'branch_fork');
    const prevIdx = moveQuickCreateSelection(entries, forkIdx - 2, 1);
    expect(prevIdx).not.toBe(forkIdx);

    const defaults = resolveQuickCreateBranchDefaults({
      plan: null,
      workspace: {
        id: 'ws_1' as never,
        title: 'WS',
        rootPath: '/repo',
        isolation: 'worktree',
        worktree: { branchPrefix: 'feat/demo', defaultBaseBranch: 'develop' },
      },
      defaultWorkspaceBaseBranch: 'main',
    });
    expect(defaults.forkBaseBranch).toBe('develop');
    expect(defaults.suggestedBranchName.startsWith('feat/demo/')).toBe(true);
  });
});

import {
  asAgentId,
  asLeaseId,
  asNodeId,
  asPlanId,
  asPlanNodeId,
  asRequestId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  type InboxItem,
  type LeaseSummary,
  type PlanState,
  type PlanSummary,
  type RunSummary,
  type WorkSummary,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildPlanRunIdSet,
  buildPlanWorkLinkMap,
  buildStatusGroupedSidebar,
  buildUnifiedTaskItems,
  buildWorkspaceGroupedSidebar,
  collectUnifiedTags,
  DEFAULT_SIDEBAR_PREFS,
  filterTasksByTag,
  resolveChatSelection,
  shouldApplyRunDetailResponse,
} from './taskSidebarModel.js';

describe('taskSidebarModel', () => {
  const ws1: WorkspaceConfig = {
    id: asWorkspaceId('ws-alpha'),
    title: 'nan-studio-repo',
    alias: '主仓别名',
    rootPath: 'D:/repo',
    isolation: 'worktree',
  };
  const ws2: WorkspaceConfig = {
    id: asWorkspaceId('ws-beta'),
    title: 'docs-repo',
    rootPath: 'D:/docs',
    isolation: 'serial',
  };

  const samplePlans: readonly PlanSummary[] = [
    {
      id: asPlanId('plan-wait'),
      title: '规划图待拍板',
      status: 'active',
      workspaceId: ws1.id,
      canvasIsolation: 'parallel',
      nodeCount: 3,
      draftCount: 1,
      pendingAttentionCount: 1,
      lastSeq: 5,
      updatedAtMs: 1000,
    },
    {
      id: asPlanId('plan-done-pinned'),
      title: '已完成但置顶的规划图',
      status: 'done',
      workspaceId: ws2.id,
      canvasIsolation: 'direct',
      nodeCount: 2,
      draftCount: 0,
      pinned: true,
      pinnedAtMs: 900,
      tags: ['发布'],
      lastSeq: 4,
      updatedAtMs: 900,
    },
  ];

  const sampleWorks: readonly WorkSummary[] = [
    {
      id: asWorkId('work-child-in-plan'),
      title: '规划图内部子子规划（不应出现在侧栏）',
      status: 'running',
      workspaceId: ws1.id,
      planId: asPlanId('plan-wait'),
      flowProfile: 'lite',
      activeNodeNames: ['step1'],
      lastSeq: 2,
      updatedAtMs: 5000,
    },
    {
      id: asWorkId('work-standalone-done'),
      title: '已完成独立子规划',
      status: 'completed',
      workspaceId: ws1.id,
      flowProfile: 'lite',
      activeNodeNames: [],
      tags: ['排障'],
      lastSeq: 4,
      updatedAtMs: 4000,
    },
    {
      id: asWorkId('work-standalone-active'),
      title: '运行中独立子规划',
      status: 'running',
      workspaceId: ws2.id,
      flowProfile: 'lite',
      activeNodeNames: ['build'],
      lastSeq: 3,
      updatedAtMs: 3500,
    },
  ];

  const sampleRuns: readonly RunSummary[] = [
    {
      id: asRunId('run-chat-1'),
      title: '单聊最新回复',
      origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws2.id },
      status: 'idle',
      engine: 'codex',
      turnCount: 2,
      lastSeq: 6,
      lastReplyAtMs: 4500,
      updatedAtMs: 4200,
      tags: ['排障'],
    },
    {
      id: asRunId('run-chat-older'),
      title: '较早单聊',
      origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws1.id },
      status: 'idle',
      engine: 'codex',
      turnCount: 1,
      lastSeq: 3,
      lastReplyAtMs: 1200,
      updatedAtMs: 1200,
    },
  ];

  it('[WEB-N09] shows a pinned plan with a pending receipt only once and keeps completed items out of attention', () => {
    const items = buildUnifiedTaskItems({
      plans: samplePlans.map((p) => ({
        ...p,
        pinned: true,
        draftCount: 0,
        pendingAttentionCount: 0,
        completion: { completedWorks: 1, locks: [], issues: [{ attention: true, reason: '等待交付' }] },
      })),
      works: [],
      runs: [],
      inbox: [],
      leases: [],
    });
    const group = buildStatusGroupedSidebar(items, { showCompleted: true });
    expect(group.waiting).toHaveLength(0);
    expect(group.waitingTotalCount).toBe(1);
    expect(group.pinned.map((i) => i.id)).toEqual(['plan-wait']);
    expect(group.history.map((i) => i.id)).toEqual(['plan-done-pinned']);
    expect(group.history[0]?.pinned).toBe(true);
  });
  it('[WEB-N02] [AC-08] hides child works and collapses all completed records including pinned items', () => {
    expect(DEFAULT_SIDEBAR_PREFS).toEqual({ groupBy: 'status', showCompleted: false });

    const items = buildUnifiedTaskItems({
      plans: samplePlans,
      works: sampleWorks,
      runs: sampleRuns,
      inbox: [],
      leases: [],
    });

    // Child work inside plan MUST be excluded
    expect(items.some((i) => i.id === 'work-child-in-plan')).toBe(false);

    const statusHidden = buildStatusGroupedSidebar(items, { showCompleted: false });
    expect(statusHidden.pinned).toEqual([]);
    expect(statusHidden.waiting.map((i) => i.id)).toEqual(['plan-wait']);
    expect(statusHidden.active.map((i) => i.id)).toEqual(['work-standalone-active']);
    // Newest reply/progress floats to top
    expect(statusHidden.waitingRule.map((i) => i.id)).toEqual(['run-chat-1', 'run-chat-older']);
    // Completed unpinned work hidden when showCompleted=false
    expect(statusHidden.history).toEqual([]);
    expect(statusHidden.historyTotalCount).toBe(2);

    const statusShown = buildStatusGroupedSidebar(items, { showCompleted: true });
    expect(statusShown.history.map((i) => i.id)).toEqual(['work-standalone-done', 'plan-done-pinned']);
  });

  it('groups by workspace with alias display, cross-workspace waiting, and per-card pinned+waiting hoisted', () => {
    const items = buildUnifiedTaskItems({
      plans: samplePlans,
      works: sampleWorks,
      runs: sampleRuns,
      inbox: [],
      leases: [],
    });

    const grouped = buildWorkspaceGroupedSidebar(items, [ws2, ws1]);
    expect(grouped.waitingAll.map((i) => i.id)).toEqual(['plan-wait']);
    // ws1 has waiting task so it moves above ws2 even though ws2 was passed first
    expect(grouped.groups[0]?.displayName).toBe('主仓别名');
    expect(grouped.groups[0]?.hasWaiting).toBe(true);
    expect(grouped.groups[0]?.items.map((i) => i.id)).toEqual(['plan-wait', 'run-chat-older']);
    // All workspaces share the separate completed section.
    expect(grouped.groups[1]?.displayName).toBe('docs-repo');
    expect(grouped.groups[1]?.items.map((i) => i.id)).toEqual(['work-standalone-active', 'run-chat-1']);
  });

  it('[WEB-N09] [AC-02] [AC-03] [AC-06] deduplicates mixed issues, retains pinned tasks and prioritizes failures', () => {
    const plan = samplePlans[0]!;
    const nodeId = asPlanNodeId('failed');
    const issues = [
      { nodeId: asPlanNodeId('approval'), reason: '待审批', attention: true },
      { nodeId: asPlanNodeId('receipt'), reason: '等待交付', attention: true },
      { nodeId, reason: '执行失败', attention: true },
    ];
    for (const n of [3, 2, 0]) {
      const p: PlanSummary = {
        ...plan,
        pinned: true,
        draftCount: 0,
        pendingAttentionCount: n ? 2 : 0,
        completion: { completedWorks: 0, locks: [], issues: issues.slice(0, n) },
        attentionNodes: n === 3 ? [{ nodeId, kind: 'failed', title: '检查', reason: '执行失败' }] : [],
      };
      const tasks = buildUnifiedTaskItems({
        plans: [
          p,
          p,
          {
            ...plan,
            id: asPlanId('other'),
            pinned: true,
            draftCount: 0,
            pendingAttentionCount: 0,
            updatedAtMs: 2000,
          },
        ],
        runs: [],
        leases: [],
        works: [],
        inbox: [],
      });
      const group = buildStatusGroupedSidebar(tasks, { showCompleted: false });
      expect(group.pinned).toHaveLength(2);
      expect(group.waiting).toHaveLength(0);
      expect(group.waitingTotalCount).toBe(n ? 1 : 0);
      expect(tasks[0]?.attentionCount).toBe(n);
      expect(tasks[0]?.actions).toHaveLength(n);
      if (n) expect(group.pinned[0]?.id).toEqual(plan.id);
      if (n === 3) expect(tasks[0]?.actions.map((a) => a.reason)).toEqual(['执行失败', '待审批', '等待交付']);
    }
  });
  it('[WEB-N09] [AC-09] [AC-10] [AC-16] sorts completed tasks across dates and workspaces stably and excludes snapshots from pending', () => {
    const p = samplePlans[1]!;
    const items = buildUnifiedTaskItems({
      plans: [
        p,
        { ...p, id: asPlanId('older'), updatedAtMs: 0 },
        { ...p, id: asPlanId('newer'), workspaceId: ws1.id, updatedAtMs: 14 * 86400000 },
        { ...p, id: asPlanId('tie') },
        { ...samplePlans[0]!, importedMode: 'feedback' },
      ],
      works: [],
      runs: [],
      leases: [],
      inbox: [],
    });
    const group = buildStatusGroupedSidebar(items, { showCompleted: true });
    expect(group.history.map((i) => i.id)).toEqual(['newer', p.id, 'tie', 'older']);
    expect(group.waitingTotalCount).toBe(0);
    expect(
      buildWorkspaceGroupedSidebar(items.slice(0, 4), [ws1, ws2]).groups.flatMap((g) => g.items),
    ).toHaveLength(0);
  });

  it('collects and filters unified tags across all task kinds', () => {
    const items = buildUnifiedTaskItems({
      plans: samplePlans,
      works: sampleWorks,
      runs: sampleRuns,
      inbox: [],
      leases: [],
    });

    const tags = collectUnifiedTags(items);
    expect(tags).toEqual([
      { tag: '排障', count: 2 },
      { tag: '发布', count: 1 },
    ]);
    expect(filterTasksByTag(items, '排障').map((i) => i.id)).toEqual(['work-standalone-done', 'run-chat-1']);
  });

  it('surfaces descriptive attentionText for Plan child mounted leases and pending gates', () => {
    const activePlan: PlanSummary = {
      id: asPlanId('plan-leases'),
      title: '双分支已完成待合回',
      status: 'active',
      workspaceId: ws1.id,
      canvasIsolation: 'parallel',
      nodeCount: 3,
      draftCount: 0,
      lastSeq: 10,
      updatedAtMs: 5000,
    };
    const childDoneWork: WorkSummary = {
      id: asWorkId('work-child-done'),
      title: 'UI 优化分支',
      status: 'completed',
      workspaceId: ws1.id,
      planId: activePlan.id,
      flowProfile: 'lite',
      activeNodeNames: [],
      lastSeq: 6,
      updatedAtMs: 4900,
    };
    const mountedLease: LeaseSummary = {
      id: asLeaseId('lease-child-1'),
      owner: { kind: 'work', workId: childDoneWork.id },
      workspaceId: ws1.id,
      strategy: 'worktree',
      status: 'mounted',
      lastSeq: 2,
      updatedAtMs: 4900,
    };

    const items = buildUnifiedTaskItems({
      plans: [activePlan],
      works: [childDoneWork],
      runs: [],
      inbox: [],
      leases: [mountedLease],
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.bucket).toBe('waiting');
    expect(items[0]?.attentionText).toBe('1 个分支待合并');
    expect(items[0]?.attentionCount).toBe(1);
  });

  it('excludes child works via extraPlanWorkMap and deduplicates child gate + permission + lease counts on Plan', () => {
    const cid = asPlanId('plan-agg');
    const childWorkId = asWorkId('work-child-no-planid');
    const standaloneWorkId = asWorkId('work-standalone-perm');
    const cSum: PlanSummary = {
      id: cid,
      title: '聚合提醒规划图',
      status: 'active',
      workspaceId: ws1.id,
      canvasIsolation: 'parallel',
      nodeCount: 2,
      draftCount: 0,
      pendingAttentionCount: 1, // reflects the awaiting_approval child work node
      lastSeq: 5,
      updatedAtMs: 6000,
    };
    const activePlanObj = {
      id: cid,
      workIds: [childWorkId],
      nodes: [
        {
          id: asPlanNodeId('root'),
          kind: 'root',
          title: 'Root',
          draft: false,
          status: 'running',
        },
        {
          id: asPlanNodeId('n1'),
          kind: 'work',
          title: 'Child',
          draft: false,
          status: 'awaiting_approval',
          folded: true,
          workId: childWorkId,
        },
      ],
    } as unknown as PlanState;

    const worksList: readonly WorkSummary[] = [
      {
        id: childWorkId,
        title: '未带 planId 的子子规划',
        status: 'awaiting_approval',
        workspaceId: ws1.id,
        activeNodeNames: ['Gate A'],
        lastSeq: 3,
        updatedAtMs: 5900,
      },
      {
        id: standaloneWorkId,
        title: '需授权的独立子规划',
        status: 'running',
        workspaceId: ws2.id,
        activeNodeNames: ['Impl'],
        lastSeq: 2,
        updatedAtMs: 5800,
      },
    ];
    const runsList: readonly RunSummary[] = [
      {
        id: asRunId('run-child-perm'),
        title: '子工作 Run',
        origin: { kind: 'work', workId: childWorkId, nodeId: asNodeId('step1') },
        status: 'awaiting_permission',
        engine: 'codex',
        turnCount: 1,
        lastSeq: 2,
        updatedAtMs: 5900,
      },
      {
        id: asRunId('run-standalone-perm'),
        title: '独立工作 Run',
        origin: { kind: 'work', workId: standaloneWorkId, nodeId: asNodeId('impl') },
        status: 'awaiting_permission',
        engine: 'codex',
        turnCount: 1,
        lastSeq: 2,
        updatedAtMs: 5800,
      },
    ];
    const inboxList: readonly InboxItem[] = [
      {
        kind: 'gate',
        id: 'gate-1',
        workId: childWorkId,
        workTitle: '未带 planId 的子子规划',
        nodeId: asNodeId('gate1'),
        nodeName: 'Gate A',
        attempt: 1,
        createdAtMs: 5900,
      },
      {
        kind: 'permission',
        id: 'perm-1',
        runId: asRunId('run-child-perm'),
        turnId: asTurnId('t1'),
        requestId: asRequestId('req-1'),
        tool: 'shell',
        category: 'shell',
        summary: 'Run tests',
        createdAtMs: 5900,
      },
    ];
    const leasesList: readonly LeaseSummary[] = [
      {
        id: asLeaseId('lease-agg-1'),
        owner: { kind: 'work', workId: childWorkId },
        workspaceId: ws1.id,
        strategy: 'worktree',
        status: 'mounted',
        lastSeq: 1,
        updatedAtMs: 5900,
      },
    ];

    const extraPlanWorkMap = buildPlanWorkLinkMap(activePlanObj);
    const items = buildUnifiedTaskItems({
      plans: [cSum],
      works: worksList,
      runs: runsList,
      inbox: inboxList,
      leases: leasesList,
      extraPlanWorkMap,
    });

    // Child work excluded even without WorkSummary.planId thanks to extraPlanWorkMap
    expect(items.some((i) => i.id === childWorkId)).toBe(false);
    expect(items.map((i) => i.id)).toEqual([cid, standaloneWorkId]);

    // Plan deduplicates: 1 gate (pendingAttentionCount=1 & gateCount=1 -> max 1) + 1 permission = 2.
    // Mounted lease on awaiting_approval child work is NOT counted as pending merge.
    const planItem = items.find((i) => i.id === cid);
    expect(planItem?.bucket).toBe('waiting');
    expect(planItem?.attentionCount).toBe(2);
    expect(planItem?.attentionText).toContain('1 项门禁待审批');
    expect(planItem?.attentionText).toContain('1 项授权待确认');
    expect(planItem?.attentionText).not.toContain('分支待合并');

    // Standalone work surfaces awaiting_permission run cleanly
    const standaloneItem = items.find((i) => i.id === standaloneWorkId);
    expect(standaloneItem?.bucket).toBe('waiting');
    expect(standaloneItem?.statusLabel).toBe('待授权');
    expect(standaloneItem?.attentionCount).toBe(1);
  });

  it('keeps active Plan with +0 ahead own lease and running child work in active with attentionCount=0', () => {
    const cid = asPlanId('plan-active-clean');
    const childWorkId = asWorkId('work-child-running');
    const activePlan: PlanSummary = {
      id: cid,
      title: '活跃推进中规划图',
      status: 'active',
      workspaceId: ws1.id,
      canvasIsolation: 'parallel',
      nodeCount: 2,
      draftCount: 0,
      lastSeq: 5,
      updatedAtMs: 7000,
    };
    const runningChild: WorkSummary = {
      id: childWorkId,
      title: '执行中子工作',
      status: 'running',
      workspaceId: ws1.id,
      planId: cid,
      flowProfile: 'lite',
      activeNodeNames: ['implement'],
      lastSeq: 3,
      updatedAtMs: 7000,
    };
    const leasesList: readonly LeaseSummary[] = [
      {
        id: asLeaseId('lease-plan-clean'),
        owner: { kind: 'plan', planId: cid },
        workspaceId: ws1.id,
        strategy: 'worktree',
        status: 'mounted',
        ahead: 0,
        dirty: false,
        lastSeq: 1,
        updatedAtMs: 7000,
      },
      {
        id: asLeaseId('lease-child-running'),
        owner: { kind: 'work', workId: childWorkId },
        workspaceId: ws1.id,
        strategy: 'worktree',
        status: 'mounted',
        ahead: 2,
        dirty: true,
        lastSeq: 2,
        updatedAtMs: 7000,
      },
    ];

    const items = buildUnifiedTaskItems({
      plans: [activePlan],
      works: [runningChild],
      runs: [],
      inbox: [],
      leases: leasesList,
    });

    expect(items).toHaveLength(1);
    expect(items[0]?.bucket).toBe('active');
    expect(items[0]?.statusLabel).toBe('推进中');
    expect(items[0]?.attentionCount).toBe(0);
    expect(items[0]?.attentionText).toBeUndefined();
  });

  it('distinguishes completed child work mergeable lease, conflict/blocked leases, and transient lease statuses', () => {
    const cidMerge = asPlanId('plan-child-merge');
    const cidConflict = asPlanId('plan-conflict');
    const cidTransient = asPlanId('plan-transient');
    const wDoneAhead = asWorkId('work-done-ahead');
    const wDoneClean = asWorkId('work-done-clean');
    const wRunningConflict = asWorkId('work-running-conflict');
    const wDoneTransient = asWorkId('work-done-transient');

    const items = buildUnifiedTaskItems({
      plans: [
        {
          id: cidMerge,
          title: '子工作已完成且领先',
          status: 'active',
          workspaceId: ws1.id,
          canvasIsolation: 'parallel',
          nodeCount: 2,
          draftCount: 0,
          lastSeq: 4,
          updatedAtMs: 8000,
        },
        {
          id: cidConflict,
          title: '存在冲突分支',
          status: 'active',
          workspaceId: ws1.id,
          canvasIsolation: 'parallel',
          nodeCount: 2,
          draftCount: 0,
          lastSeq: 4,
          updatedAtMs: 7900,
        },
        {
          id: cidTransient,
          title: '正在合回或释放中',
          status: 'active',
          workspaceId: ws1.id,
          canvasIsolation: 'parallel',
          nodeCount: 2,
          draftCount: 0,
          lastSeq: 4,
          updatedAtMs: 7800,
        },
      ],
      works: [
        {
          id: wDoneAhead,
          title: '子工作领先',
          status: 'completed',
          workspaceId: ws1.id,
          planId: cidMerge,
          activeNodeNames: [],
          lastSeq: 2,
          updatedAtMs: 8000,
        },
        {
          id: wDoneClean,
          title: '子工作干净无改动',
          status: 'completed',
          workspaceId: ws1.id,
          planId: cidMerge,
          activeNodeNames: [],
          lastSeq: 2,
          updatedAtMs: 8000,
        },
        {
          id: wRunningConflict,
          title: '运行中但分支冲突',
          status: 'running',
          workspaceId: ws1.id,
          planId: cidConflict,
          activeNodeNames: ['step'],
          lastSeq: 2,
          updatedAtMs: 7900,
        },
        {
          id: wDoneTransient,
          title: '已完成但正在 landing',
          status: 'completed',
          workspaceId: ws1.id,
          planId: cidTransient,
          activeNodeNames: [],
          lastSeq: 2,
          updatedAtMs: 7800,
        },
      ],
      runs: [],
      inbox: [],
      leases: [
        {
          id: asLeaseId('l-ahead'),
          owner: { kind: 'work', workId: wDoneAhead },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'mounted',
          ahead: 3,
          dirty: false,
          lastSeq: 1,
          updatedAtMs: 8000,
        },
        {
          id: asLeaseId('l-clean'),
          owner: { kind: 'work', workId: wDoneClean },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'mounted',
          ahead: 0,
          dirty: false,
          lastSeq: 1,
          updatedAtMs: 8000,
        },
        {
          id: asLeaseId('l-conflict'),
          owner: { kind: 'work', workId: wRunningConflict },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'conflict',
          lastSeq: 1,
          updatedAtMs: 7900,
        },
        {
          id: asLeaseId('l-blocked'),
          owner: { kind: 'plan', planId: cidConflict },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'blocked',
          lastSeq: 1,
          updatedAtMs: 7900,
        },
        {
          id: asLeaseId('l-landing'),
          owner: { kind: 'work', workId: wDoneTransient },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'landing',
          ahead: 2,
          lastSeq: 1,
          updatedAtMs: 7800,
        },
        {
          id: asLeaseId('l-syncing'),
          owner: { kind: 'plan', planId: cidTransient },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'syncing',
          ahead: 1,
          lastSeq: 1,
          updatedAtMs: 7800,
        },
      ],
    });

    const mergePlan = items.find((i) => i.id === cidMerge);
    expect(mergePlan?.bucket).toBe('waiting');
    expect(mergePlan?.attentionCount).toBe(1);
    expect(mergePlan?.attentionText).toBe('1 个分支待合并');

    const conflictPlan = items.find((i) => i.id === cidConflict);
    expect(conflictPlan?.bucket).toBe('waiting');
    expect(conflictPlan?.attentionCount).toBe(2);
    expect(conflictPlan?.attentionText).toBe('2 个分支冲突/受阻');

    const transientPlan = items.find((i) => i.id === cidTransient);
    expect(transientPlan?.bucket).toBe('active');
    expect(transientPlan?.attentionCount).toBe(0);
    expect(transientPlan?.attentionText).toBeUndefined();
  });

  it('does not flag running standalone work with mounted lease as waiting, and flags completed mergeable work', () => {
    const wRunningId = asWorkId('work-standalone-mounted-running');
    const wDoneDirtyId = asWorkId('work-standalone-mounted-done-dirty');
    const wDoneCleanId = asWorkId('work-standalone-mounted-done-clean');

    const items = buildUnifiedTaskItems({
      plans: [],
      works: [
        {
          id: wRunningId,
          title: '运行中挂载分支',
          status: 'running',
          workspaceId: ws1.id,
          flowProfile: 'lite',
          activeNodeNames: ['implement'],
          lastSeq: 2,
          updatedAtMs: 9000,
        },
        {
          id: wDoneDirtyId,
          title: '已完成有改动待合并',
          status: 'completed',
          workspaceId: ws1.id,
          flowProfile: 'lite',
          activeNodeNames: [],
          lastSeq: 3,
          updatedAtMs: 8900,
        },
        {
          id: wDoneCleanId,
          title: '已完成且分支干净',
          status: 'completed',
          workspaceId: ws1.id,
          flowProfile: 'lite',
          activeNodeNames: [],
          lastSeq: 3,
          updatedAtMs: 8800,
        },
      ],
      runs: [],
      inbox: [],
      leases: [
        {
          id: asLeaseId('l-standalone-run'),
          owner: { kind: 'work', workId: wRunningId },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'mounted',
          ahead: 2,
          dirty: true,
          lastSeq: 1,
          updatedAtMs: 9000,
        },
        {
          id: asLeaseId('l-standalone-done-dirty'),
          owner: { kind: 'work', workId: wDoneDirtyId },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'mounted',
          ahead: 1,
          dirty: false,
          lastSeq: 1,
          updatedAtMs: 8900,
        },
        {
          id: asLeaseId('l-standalone-done-clean'),
          owner: { kind: 'work', workId: wDoneCleanId },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'mounted',
          ahead: 0,
          dirty: false,
          lastSeq: 1,
          updatedAtMs: 8800,
        },
      ],
    });

    const runningItem = items.find((i) => i.id === wRunningId);
    expect(runningItem?.bucket).toBe('active');
    expect(runningItem?.statusLabel).toBe('执行中');
    expect(runningItem?.attentionCount).toBe(0);
    expect(runningItem?.attentionText).toBe('当前: implement');

    const doneDirtyItem = items.find((i) => i.id === wDoneDirtyId);
    expect(doneDirtyItem?.bucket).toBe('waiting');
    expect(doneDirtyItem?.statusLabel).toBe('待拍板');
    expect(doneDirtyItem?.attentionCount).toBe(1);
    expect(doneDirtyItem?.attentionText).toBe('分支待合并');

    const doneCleanItem = items.find((i) => i.id === wDoneCleanId);
    expect(doneCleanItem?.bucket).toBe('history');
    expect(doneCleanItem?.statusLabel).toBe('已完成');
    expect(doneCleanItem?.attentionCount).toBe(0);
  });

  it('surfaces Plan own mounted lease only when no child work is active and own lease has ahead/dirty changes', () => {
    const cid = asPlanId('plan-own-lease');
    const childWorkId = asWorkId('work-child-for-own');
    const planSum: PlanSummary = {
      id: cid,
      title: 'Plan 自身分支待合并',
      status: 'active',
      workspaceId: ws1.id,
      canvasIsolation: 'parallel',
      nodeCount: 2,
      draftCount: 0,
      lastSeq: 5,
      updatedAtMs: 9500,
    };
    const ownLease: LeaseSummary = {
      id: asLeaseId('lease-plan-own-ahead'),
      owner: { kind: 'plan', planId: cid },
      workspaceId: ws1.id,
      strategy: 'worktree',
      status: 'mounted',
      ahead: 2,
      dirty: false,
      lastSeq: 2,
      updatedAtMs: 9500,
    };

    const whileRunning = buildUnifiedTaskItems({
      plans: [planSum],
      works: [
        {
          id: childWorkId,
          title: '运行中子工作',
          status: 'running',
          workspaceId: ws1.id,
          planId: cid,
          activeNodeNames: ['step1'],
          lastSeq: 2,
          updatedAtMs: 9500,
        },
      ],
      runs: [],
      inbox: [],
      leases: [ownLease],
    });
    expect(whileRunning[0]?.bucket).toBe('active');
    expect(whileRunning[0]?.attentionCount).toBe(0);

    const afterDone = buildUnifiedTaskItems({
      plans: [planSum],
      works: [
        {
          id: childWorkId,
          title: '已结束子工作',
          status: 'completed',
          workspaceId: ws1.id,
          planId: cid,
          activeNodeNames: [],
          lastSeq: 3,
          updatedAtMs: 9500,
        },
      ],
      runs: [],
      inbox: [],
      leases: [ownLease],
    });
    expect(afterDone[0]?.bucket).toBe('waiting');
    expect(afterDone[0]?.attentionCount).toBe(1);
    expect(afterDone[0]?.attentionText).toBe('1 个分支待合并');
  });

  it('[PLAN-C01] hides canvas run nodes from top-level sidebar when extraPlanRunIds is passed', () => {
    const canvasRunId = asRunId('run-canvas-1');
    const standaloneRunId = asRunId('run-standalone-1');
    const planWithRun = {
      id: asPlanId('plan-runs'),
      title: 'Canvas Chat Plan',
      goal: 'goal',
      scope: { kind: 'workspace' as const, workspaceId: ws1.id },
      status: 'active' as const,
      canvasIsolation: 'parallel' as const,
      branchAssist: 'propose' as const,
      joinAssist: 'propose' as const,
      topologyEditAssist: 'off' as const,
      switchLatch: 'idle' as const,
      nodes: [
        {
          id: asPlanNodeId('n_run'),
          kind: 'run' as const,
          title: '画布对话',
          draft: false,
          status: 'running' as const,
          runId: canvasRunId,
        },
      ],
      edges: [],
      lastSeq: 1,
      updatedAtMs: 1000,
    } as unknown as PlanState;

    const extraPlanRunIds = buildPlanRunIdSet(planWithRun);
    expect(extraPlanRunIds.has(canvasRunId)).toBe(true);

    const runSummaries: readonly RunSummary[] = [
      {
        id: canvasRunId,
        origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws1.id },
        engine: 'native',
        title: '画布对话',
        status: 'running',
        turnCount: 1,
        lastSeq: 2,
        updatedAtMs: 2000,
      },
      {
        id: standaloneRunId,
        origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws1.id },
        engine: 'native',
        title: '独立对话',
        status: 'running',
        turnCount: 1,
        lastSeq: 2,
        updatedAtMs: 2000,
      },
    ];

    const items = buildUnifiedTaskItems({
      plans: [],
      works: [],
      runs: runSummaries,
      inbox: [],
      leases: [],
      extraPlanRunIds,
    });
    expect(items.map((i) => i.id)).toEqual([standaloneRunId]);
  });

  it('[WEB-N02] [PLAN-C01] hides plan-owned chat runs even without extraPlanRunIds and aggregates their permissions onto the owning Plan', () => {
    const ownedPlanId = asPlanId('plan-owned');
    const summaryLinkedRunId = asRunId('run-plan-summary');
    const originLinkedRunId = asRunId('run-plan-origin');
    const standaloneRunId = asRunId('run-standalone-2');

    const plans: readonly PlanSummary[] = [
      {
        id: ownedPlanId,
        title: '归属规划',
        status: 'active',
        workspaceId: ws1.id,
        canvasIsolation: 'parallel',
        nodeCount: 2,
        draftCount: 0,
        pendingAttentionCount: 0,
        lastSeq: 1,
        updatedAtMs: 3000,
      },
    ];

    const runs: readonly RunSummary[] = [
      {
        id: summaryLinkedRunId,
        origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws1.id },
        planId: ownedPlanId,
        planNodeId: asPlanNodeId('n_chat_1'),
        engine: 'native',
        title: '规划内对话（summary）',
        status: 'awaiting_permission',
        turnCount: 1,
        lastSeq: 2,
        updatedAtMs: 3500,
      },
      {
        id: originLinkedRunId,
        origin: {
          kind: 'chat',
          agentId: asAgentId('developer'),
          workspaceId: ws1.id,
          planId: ownedPlanId,
          planNodeId: asPlanNodeId('n_chat_2'),
        },
        engine: 'native',
        title: '规划内对话（origin）',
        status: 'running',
        turnCount: 1,
        lastSeq: 2,
        updatedAtMs: 3400,
      },
      {
        id: standaloneRunId,
        origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws1.id },
        engine: 'native',
        title: '独立单聊',
        status: 'idle',
        turnCount: 1,
        lastSeq: 2,
        updatedAtMs: 3300,
      },
    ];

    const inbox: readonly InboxItem[] = [
      {
        kind: 'permission',
        id: 'perm-plan-chat',
        runId: summaryLinkedRunId,
        turnId: asTurnId('t-1'),
        requestId: asRequestId('req-1'),
        tool: 'bash',
        category: 'shell',
        summary: 'Run command',
        createdAtMs: 3500,
      },
    ];

    const items = buildUnifiedTaskItems({
      plans,
      works: [],
      runs,
      inbox,
      leases: [],
    });

    expect(items.map((i) => i.id)).toEqual([ownedPlanId, standaloneRunId]);
    const planItem = items.find((i) => i.id === ownedPlanId);
    expect(planItem?.bucket).toBe('waiting');
    expect(planItem?.attentionCount).toBe(1);
    expect(planItem?.attentionText).toContain('1 项授权待确认');
  });

  it('[WEB-N02] redirects plan-owned run deep links to owning Plan and falls back only to standalone chats', () => {
    const ownedPlanId = asPlanId('plan-deeplink');
    const planChatRunId = asRunId('run-plan-deeplink');
    const standaloneRunId = asRunId('run-standalone-deeplink');
    const workRunId = asRunId('run-work-deeplink');

    const runs: readonly RunSummary[] = [
      {
        id: planChatRunId,
        origin: {
          kind: 'chat',
          agentId: asAgentId('developer'),
          workspaceId: ws1.id,
          planId: ownedPlanId,
        },
        planId: ownedPlanId,
        engine: 'native',
        title: '规划内对话',
        status: 'idle',
        turnCount: 1,
        lastSeq: 1,
        updatedAtMs: 5000,
      },
      {
        id: workRunId,
        origin: { kind: 'work', workId: asWorkId('work-1'), nodeId: asNodeId('n1') },
        engine: 'native',
        title: '工作执行',
        status: 'running',
        turnCount: 1,
        lastSeq: 1,
        updatedAtMs: 4500,
      },
      {
        id: standaloneRunId,
        origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws1.id },
        engine: 'native',
        title: '独立单聊',
        status: 'idle',
        turnCount: 1,
        lastSeq: 1,
        updatedAtMs: 4000,
      },
    ];

    expect(resolveChatSelection(runs, planChatRunId)).toEqual({
      kind: 'redirect-plan',
      planId: ownedPlanId,
      fallbackRunId: standaloneRunId,
    });
    expect(resolveChatSelection(runs, workRunId)).toEqual({
      kind: 'fallback-chat',
      runId: standaloneRunId,
    });
    expect(resolveChatSelection(runs, standaloneRunId)).toEqual({
      kind: 'keep-chat',
      runId: standaloneRunId,
    });
    expect(resolveChatSelection(runs, asRunId('missing-run'))).toEqual({
      kind: 'fallback-chat',
      runId: standaloneRunId,
    });
  });

  it('[WEB-N02] rejects stale, mismatched, or plan-owned async RunState detail responses', () => {
    const standaloneRunId = asRunId('run-standalone-detail');
    const otherRunId = asRunId('run-other-detail');
    const planOwnedRunId = asRunId('run-plan-detail');

    expect(
      shouldApplyRunDetailResponse({
        seq: 1,
        currentSeq: 2,
        targetRunId: standaloneRunId,
        fetchedRun: {
          id: standaloneRunId,
          origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws1.id },
        },
      }),
    ).toBe(false);

    expect(
      shouldApplyRunDetailResponse({
        seq: 2,
        currentSeq: 2,
        targetRunId: standaloneRunId,
        fetchedRun: {
          id: otherRunId,
          origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws1.id },
        },
      }),
    ).toBe(false);

    expect(
      shouldApplyRunDetailResponse({
        seq: 2,
        currentSeq: 2,
        targetRunId: planOwnedRunId,
        fetchedRun: {
          id: planOwnedRunId,
          origin: {
            kind: 'chat',
            agentId: asAgentId('developer'),
            workspaceId: ws1.id,
            planId: asPlanId('plan-1'),
          },
        },
      }),
    ).toBe(false);

    expect(
      shouldApplyRunDetailResponse({
        seq: 2,
        currentSeq: 2,
        targetRunId: standaloneRunId,
        fetchedRun: {
          id: standaloneRunId,
          origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: ws1.id },
        },
      }),
    ).toBe(true);
  });
});

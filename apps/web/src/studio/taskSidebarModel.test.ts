import {
  asAgentId,
  asCaseId,
  asCaseNodeId,
  asLeaseId,
  asNodeId,
  asRequestId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  type CaseState,
  type CaseSummary,
  type InboxItem,
  type LeaseSummary,
  type RunSummary,
  type WorkSummary,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildCaseWorkLinkMap,
  buildStatusGroupedSidebar,
  buildUnifiedTaskItems,
  buildWorkspaceGroupedSidebar,
  collectUnifiedTags,
  DEFAULT_SIDEBAR_PREFS,
  filterTasksByTag,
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

  const sampleCases: readonly CaseSummary[] = [
    {
      id: asCaseId('case-wait'),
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
      id: asCaseId('case-done-pinned'),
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
      id: asWorkId('work-child-in-case'),
      title: '规划图内部子轻度流（不应出现在侧栏）',
      status: 'running',
      workspaceId: ws1.id,
      caseId: asCaseId('case-wait'),
      flowProfile: 'lite',
      activeNodeNames: ['step1'],
      lastSeq: 2,
      updatedAtMs: 5000,
    },
    {
      id: asWorkId('work-standalone-done'),
      title: '已完成独立轻度流',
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
      title: '运行中独立轻度流',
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

  it('defaults to status grouping with showCompleted=false, hides child Works, and retains pinned completed items', () => {
    expect(DEFAULT_SIDEBAR_PREFS).toEqual({ groupBy: 'status', showCompleted: false });

    const items = buildUnifiedTaskItems({
      cases: sampleCases,
      works: sampleWorks,
      runs: sampleRuns,
      inbox: [],
      leases: [],
    });

    // Child work inside case MUST be excluded
    expect(items.some((i) => i.id === 'work-child-in-case')).toBe(false);

    const statusHidden = buildStatusGroupedSidebar(items, { showCompleted: false });
    expect(statusHidden.pinned.map((i) => i.id)).toEqual(['case-done-pinned']);
    expect(statusHidden.waiting.map((i) => i.id)).toEqual(['case-wait']);
    expect(statusHidden.active.map((i) => i.id)).toEqual(['work-standalone-active']);
    // Newest reply/progress floats to top
    expect(statusHidden.waitingRule.map((i) => i.id)).toEqual(['run-chat-1', 'run-chat-older']);
    // Completed unpinned work hidden when showCompleted=false
    expect(statusHidden.history).toEqual([]);
    expect(statusHidden.historyTotalCount).toBe(2);

    const statusShown = buildStatusGroupedSidebar(items, { showCompleted: true });
    expect(statusShown.history.map((i) => i.id)).toEqual(['work-standalone-done']);
  });

  it('groups by workspace with alias display, cross-workspace waiting, and per-card pinned+waiting hoisted', () => {
    const items = buildUnifiedTaskItems({
      cases: sampleCases,
      works: sampleWorks,
      runs: sampleRuns,
      inbox: [],
      leases: [],
    });

    const grouped = buildWorkspaceGroupedSidebar(items, [ws2, ws1], { showCompleted: false });
    expect(grouped.waitingAll.map((i) => i.id)).toEqual(['case-wait']);
    // ws1 has waiting task so it moves above ws2 even though ws2 was passed first
    expect(grouped.groups[0]?.displayName).toBe('主仓别名');
    expect(grouped.groups[0]?.hasWaiting).toBe(true);
    expect(grouped.groups[0]?.items.map((i) => i.id)).toEqual(['case-wait', 'run-chat-older']);
    // ws2 retains pinned completed item even when showCompleted=false
    expect(grouped.groups[1]?.displayName).toBe('docs-repo');
    expect(grouped.groups[1]?.items.map((i) => i.id)).toEqual([
      'case-done-pinned',
      'work-standalone-active',
      'run-chat-1',
    ]);
  });

  it('collects and filters unified tags across all task kinds', () => {
    const items = buildUnifiedTaskItems({
      cases: sampleCases,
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

  it('surfaces descriptive attentionText for Case child mounted leases and pending gates', () => {
    const activeCase: CaseSummary = {
      id: asCaseId('case-leases'),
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
      caseId: activeCase.id,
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
      cases: [activeCase],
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

  it('excludes child works via extraCaseWorkMap and deduplicates child gate + permission + lease counts on Case', () => {
    const cid = asCaseId('case-agg');
    const childWorkId = asWorkId('work-child-no-caseid');
    const standaloneWorkId = asWorkId('work-standalone-perm');
    const cSum: CaseSummary = {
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
    const activeCaseObj = {
      id: cid,
      workIds: [childWorkId],
      nodes: [
        {
          id: asCaseNodeId('root'),
          kind: 'root',
          title: 'Root',
          draft: false,
          status: 'running',
        },
        {
          id: asCaseNodeId('n1'),
          kind: 'work',
          title: 'Child',
          draft: false,
          status: 'awaiting_approval',
          folded: true,
          workId: childWorkId,
        },
      ],
    } as unknown as CaseState;

    const worksList: readonly WorkSummary[] = [
      {
        id: childWorkId,
        title: '未带 caseId 的子轻度流',
        status: 'awaiting_approval',
        workspaceId: ws1.id,
        activeNodeNames: ['Gate A'],
        lastSeq: 3,
        updatedAtMs: 5900,
      },
      {
        id: standaloneWorkId,
        title: '需授权的独立轻度流',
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
        workTitle: '未带 caseId 的子轻度流',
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

    const extraCaseWorkMap = buildCaseWorkLinkMap(activeCaseObj);
    const items = buildUnifiedTaskItems({
      cases: [cSum],
      works: worksList,
      runs: runsList,
      inbox: inboxList,
      leases: leasesList,
      extraCaseWorkMap,
    });

    // Child work excluded even without WorkSummary.caseId thanks to extraCaseWorkMap
    expect(items.some((i) => i.id === childWorkId)).toBe(false);
    expect(items.map((i) => i.id)).toEqual([cid, standaloneWorkId]);

    // Case deduplicates: 1 gate (pendingAttentionCount=1 & gateCount=1 -> max 1) + 1 permission = 2.
    // Mounted lease on awaiting_approval child work is NOT counted as pending merge.
    const caseItem = items.find((i) => i.id === cid);
    expect(caseItem?.bucket).toBe('waiting');
    expect(caseItem?.attentionCount).toBe(2);
    expect(caseItem?.attentionText).toContain('1 项门禁待审批');
    expect(caseItem?.attentionText).toContain('1 项授权待确认');
    expect(caseItem?.attentionText).not.toContain('分支待合并');

    // Standalone work surfaces awaiting_permission run cleanly
    const standaloneItem = items.find((i) => i.id === standaloneWorkId);
    expect(standaloneItem?.bucket).toBe('waiting');
    expect(standaloneItem?.statusLabel).toBe('待授权');
    expect(standaloneItem?.attentionCount).toBe(1);
  });

  it('keeps active Case with +0 ahead own lease and running child work in active with attentionCount=0', () => {
    const cid = asCaseId('case-active-clean');
    const childWorkId = asWorkId('work-child-running');
    const activeCase: CaseSummary = {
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
      caseId: cid,
      flowProfile: 'lite',
      activeNodeNames: ['implement'],
      lastSeq: 3,
      updatedAtMs: 7000,
    };
    const leasesList: readonly LeaseSummary[] = [
      {
        id: asLeaseId('lease-case-clean'),
        owner: { kind: 'case', caseId: cid },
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
      cases: [activeCase],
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
    const cidMerge = asCaseId('case-child-merge');
    const cidConflict = asCaseId('case-conflict');
    const cidTransient = asCaseId('case-transient');
    const wDoneAhead = asWorkId('work-done-ahead');
    const wDoneClean = asWorkId('work-done-clean');
    const wRunningConflict = asWorkId('work-running-conflict');
    const wDoneTransient = asWorkId('work-done-transient');

    const items = buildUnifiedTaskItems({
      cases: [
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
          caseId: cidMerge,
          activeNodeNames: [],
          lastSeq: 2,
          updatedAtMs: 8000,
        },
        {
          id: wDoneClean,
          title: '子工作干净无改动',
          status: 'completed',
          workspaceId: ws1.id,
          caseId: cidMerge,
          activeNodeNames: [],
          lastSeq: 2,
          updatedAtMs: 8000,
        },
        {
          id: wRunningConflict,
          title: '运行中但分支冲突',
          status: 'running',
          workspaceId: ws1.id,
          caseId: cidConflict,
          activeNodeNames: ['step'],
          lastSeq: 2,
          updatedAtMs: 7900,
        },
        {
          id: wDoneTransient,
          title: '已完成但正在 landing',
          status: 'completed',
          workspaceId: ws1.id,
          caseId: cidTransient,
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
          owner: { kind: 'case', caseId: cidConflict },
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
          owner: { kind: 'case', caseId: cidTransient },
          workspaceId: ws1.id,
          strategy: 'worktree',
          status: 'syncing',
          ahead: 1,
          lastSeq: 1,
          updatedAtMs: 7800,
        },
      ],
    });

    const mergeCase = items.find((i) => i.id === cidMerge);
    expect(mergeCase?.bucket).toBe('waiting');
    expect(mergeCase?.attentionCount).toBe(1);
    expect(mergeCase?.attentionText).toBe('1 个分支待合并');

    const conflictCase = items.find((i) => i.id === cidConflict);
    expect(conflictCase?.bucket).toBe('waiting');
    expect(conflictCase?.attentionCount).toBe(2);
    expect(conflictCase?.attentionText).toBe('2 个分支冲突/受阻');

    const transientCase = items.find((i) => i.id === cidTransient);
    expect(transientCase?.bucket).toBe('active');
    expect(transientCase?.attentionCount).toBe(0);
    expect(transientCase?.attentionText).toBeUndefined();
  });

  it('does not flag running standalone work with mounted lease as waiting, and flags completed mergeable work', () => {
    const wRunningId = asWorkId('work-standalone-mounted-running');
    const wDoneDirtyId = asWorkId('work-standalone-mounted-done-dirty');
    const wDoneCleanId = asWorkId('work-standalone-mounted-done-clean');

    const items = buildUnifiedTaskItems({
      cases: [],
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

  it('surfaces Case own mounted lease only when no child work is active and own lease has ahead/dirty changes', () => {
    const cid = asCaseId('case-own-lease');
    const childWorkId = asWorkId('work-child-for-own');
    const caseSum: CaseSummary = {
      id: cid,
      title: 'Case 自身分支待合并',
      status: 'active',
      workspaceId: ws1.id,
      canvasIsolation: 'parallel',
      nodeCount: 2,
      draftCount: 0,
      lastSeq: 5,
      updatedAtMs: 9500,
    };
    const ownLease: LeaseSummary = {
      id: asLeaseId('lease-case-own-ahead'),
      owner: { kind: 'case', caseId: cid },
      workspaceId: ws1.id,
      strategy: 'worktree',
      status: 'mounted',
      ahead: 2,
      dirty: false,
      lastSeq: 2,
      updatedAtMs: 9500,
    };

    const whileRunning = buildUnifiedTaskItems({
      cases: [caseSum],
      works: [
        {
          id: childWorkId,
          title: '运行中子工作',
          status: 'running',
          workspaceId: ws1.id,
          caseId: cid,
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
      cases: [caseSum],
      works: [
        {
          id: childWorkId,
          title: '已结束子工作',
          status: 'completed',
          workspaceId: ws1.id,
          caseId: cid,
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
});

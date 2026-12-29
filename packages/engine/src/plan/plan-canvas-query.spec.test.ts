import {
  asCanvasGroupId,
  asLeaseId,
  asLockBucketId,
  asNodeId,
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asWorkId,
  type CanvasViewScope,
  computeJoinProgress,
  createEmptyCanvasSidecar,
  initialPlanState,
  initialWorkState,
  type PlanNode,
  type PlanState,
  type WorkState,
} from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import { canvasDetails, canvasSummary } from './plan-canvas-query.js';

const id = (i: number) => asPlanNodeId(`n${i}`);
const groupId = asCanvasGroupId('group');
const nodes: PlanNode[] = Array.from({ length: 500 }, (_, i) => ({
  id: id(i),
  title: `任务${i}`,
  draft: false,
  status: i === 51 ? 'awaiting_approval' : i === 52 ? 'failed' : 'completed',
  goal: `BODY_${i}`,
  ...(i ? { kind: 'work', workId: asWorkId(`w${i}`), folded: false } : { kind: 'root' }),
  ...(i >= 50 ? { sourceRefs: { nodeIds: [id(1)], materialIds: [] } } : {}),
}));
const plan: PlanState = {
  ...initialPlanState,
  id: asPlanId('bench'),
  lastSeq: 8,
  nodes,
  edges: nodes.slice(1).map((node, j) => ({
    id: asPlanEdgeId(`edge${j}`),
    from: id(j),
    to: node.id,
    kind: 'branch',
    draft: false,
  })),
};
const snapshot = { state: createEmptyCanvasSidecar(), revision: 3 };
const scope = {
  showArchived: false,
  collapsedGroups: Array.from({ length: 5 }, (_, i) => ({
    groupId: i === 0 ? groupId : asCanvasGroupId(`g${i}`),
    memberIds: nodes.slice(50 + i * 90, 140 + i * 90).map((n) => n.id),
  })),
};
const expanded = { showArchived: false, collapsedGroups: [] };
const collapsed = { ...expanded, collapsedGroups: [{ groupId, memberIds: [id(1), id(2)] }] };
function project(input: PlanState, view: CanvasViewScope = expanded, display = snapshot) {
  const result = canvasSummary(input, display, view, () => undefined);
  if (!result.ok) throw Error(result.error.message);
  return result.value;
}
const stageId = asNodeId('task');
it('[PLAN-B31] updates the detail revision of the edited card only', () => {
  const before = project(plan);
  const after = project({
    ...plan,
    lastSeq: plan.lastSeq + 1,
    nodes: nodes.map((node, i) => (i === 1 ? { ...node, goal: 'changed' } : node)),
  });
  expect(before.cards[0]?.nodeRevision).toBeDefined();
  expect(after.cards[0]?.nodeRevision).toBe(before.cards[0]?.nodeRevision);
  expect(after.cards[1]?.nodeRevision).not.toBe(before.cards[1]?.nodeRevision);
});
const work: WorkState = {
  ...initialWorkState,
  id: asWorkId('w1'),
  lastSeq: 6,
  plan: {
    ...initialWorkState.plan,
    nodes: [{ id: stageId, name: '执行', kind: 'task', executor: { kind: 'simulated' } }],
  },
  nodes: {
    [stageId]: {
      id: stageId,
      status: 'completed',
      attempt: 2,
      stale: false,
      history: [
        {
          attempt: 1,
          turnId: null,
          runId: null,
          startedAtMs: 0,
          endedAtMs: 2,
          cause: 'initial',
          result: 'completed',
          comment: 'HISTORY_SECRET',
        },
      ],
    },
  },
};
const read = (wid: string) => (wid === work.id ? work : undefined);
function summary() {
  const result = canvasSummary(plan, snapshot, scope, read);
  if (!result.ok) throw Error(result.error.message);
  return result.value;
}
describe('[PLAN-B27] projected canvas', () => {
  it('[GIT-L06] 只向可见失败卡提供简短原因，普通阻塞不标作冲突', () => {
    const failed = { status: 'failed', draft: false, title: '合回', kind: 'branch_merge' } as const;
    const input: PlanState = {
      ...plan,
      edges: [],
      nodes: [
        {
          ...failed,
          id: id(1),
          mergeErrorMessage: '完整执行日志',
          mergeConflictFiles: ['fixture.txt', 'second.txt'],
        },
        { ...failed, id: id(2), kind: 'branch_fork', errorMessage: '来源已失效' },
        { ...failed, id: id(3), mergeErrorMessage: '目标已前移', mergeConflictFiles: [] },
        { ...failed, id: id(4), mergeErrorSummary: '旧记录的失败原因' },
        { ...failed, id: id(5), deliverySummary: '验证失败'.repeat(200) },
        { ...failed, id: id(6), status: 'completed', mergeErrorMessage: '历史失败' },
      ],
    };
    const { cards, nodeIndex } = project(input);
    expect(cards.map((c) => c.failureSummary)).toEqual([
      '冲突 2 个文件 · fixture.txt',
      '来源已失效',
      '目标已前移',
      '旧记录的失败原因',
      `${'验证失败'.repeat(60)}…`,
      undefined,
    ]);
    expect(JSON.stringify(nodeIndex)).not.toContain('failureSummary');
    expect(JSON.stringify(project(input, collapsed))).not.toMatch(/fixture.txt|来源已失效/);
  });

  it('[PLAN-B07] retains the conversation identity without loading the entire plan', () => {
    const runId = asRunId('existing-chat');
    const view = project({
      ...plan,
      edges: [],
      nodes: [{ id: id(1), title: '对话', kind: 'run', draft: false, status: 'completed', runId }],
    });
    expect(view.nodeIndex[0]?.runId).toBe(runId);
  });
  it('[PLAN-C05] preserves the lease needed to select a mounted fork', () => {
    const leaseId = asLeaseId('existing-fork');
    const view = project({
      ...plan,
      edges: [],
      nodes: [{ id: id(1), title: '来源', kind: 'branch_fork', draft: false, status: 'completed', leaseId }],
    });
    expect(view.nodeIndex[0]?.leaseId).toBe(leaseId);
  });
  it('[PLAN-B11] [GIT-M03] UX-06 拉出分支卡保留独立的来源，不用合回目标补写旧记录', () => {
    const fork = {
      kind: 'branch_fork',
      title: '拉出分支',
      draft: false,
      status: 'completed',
      targetBranch: 'main',
    } as const;
    const input: PlanState = {
      ...plan,
      edges: [],
      nodes: [
        { ...fork, id: id(1), branchName: 'feature/child', baseBranch: 'feature/root' },
        { ...fork, id: id(2), branchName: 'feature/legacy' },
      ],
    };
    const { version, cards } = project(input);
    const targets = cards.map(({ id, detailVersion }) => ({
      kind: 'card' as const,
      nodeId: id,
      detailVersion,
    }));
    const result = canvasDetails(input, snapshot, { version, scope: expanded, targets }, read);
    if (!result.ok) throw Error(result.error.message);
    expect(result.value[0]).toMatchObject({
      value: { branchName: 'feature/child', baseBranch: 'feature/root', targetBranch: 'main' },
    });
    expect(result.value[1]).toMatchObject({ value: { branchName: 'feature/legacy', targetBranch: 'main' } });
    expect(result.value[1]).not.toHaveProperty('value.baseBranch');
  });
  it('[PLAN-B09] [PLAN-B25] returns exactly 55 cards, counts references and isolates hidden topology', () => {
    const before = structuredClone(plan);
    const s = summary();
    expect(s.cards).toHaveLength(50);
    expect(s.groups).toHaveLength(5);
    expect(s.nodeIndex).toHaveLength(500);
    expect(s.groups[0]).toMatchObject({
      total: 90,
      completed: 88,
      attention: { kind: 'approval', count: 2, firstNodeId: id(51) },
    });
    expect(s.edges).toHaveLength(59);
    expect(s.edges).toContainEqual({
      from: { kind: 'node', id: id(1) },
      to: { kind: 'group', id: groupId },
      family: 'reference',
      pattern: 'reference',
      count: 90,
    });
    expect(JSON.stringify(s)).not.toMatch(/BODY_|HISTORY_|edge50"|"sourceRefs"|"history"/);
    expect(plan).toEqual(before);
    expect(
      canvasSummary(
        plan,
        snapshot,
        { ...scope, collapsedGroups: [...scope.collapsedGroups, scope.collapsedGroups[0]!] },
        read,
      ).ok,
    ).toBe(false);
  });
  it('[PLAN-B17] accepts legacy node-only, material-only and empty references without leaking content', () => {
    const material = {
      id: 'm',
      title: '素材',
      x: 1,
      y: 2,
      width: 100,
      height: 100,
      createdAtMs: 1,
      source: {
        kind: 'text' as const,
        snapshotHash: '1'.repeat(64),
        sourceRefs: JSON.parse('{"nodeIds":["n1"]}'),
      },
      snapshot: { kind: 'text' as const, text: 'SECRET' },
    };
    const legacy = {
      ...plan,
      nodes: nodes.slice(0, 5).map((n, i) => ({
        ...n,
        sourceRefs: JSON.parse(['{}', '{}', '{"nodeIds":["n1"]}', '{"materialIds":["m"]}', '{}'][i]!),
      })),
      edges: [],
    };
    const result = project(legacy, expanded, {
      ...snapshot,
      state: { ...snapshot.state, materials: [material] },
    });
    expect(result.edges.map((e) => [e.from.id, e.to.id])).toEqual([
      ['n1', 'n2'],
      ['m', 'n3'],
      ['n1', 'm'],
    ]);
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
  it('[PLAN-B14] projects wait blocks with the original direction, bundle priority and visibility', () => {
    const wait: PlanNode = {
      id: id(4),
      title: '等待',
      kind: 'wait',
      draft: false,
      status: 'waiting',
      waitArm: { waitId: 'time', label: '等待', reason: '输入', status: 'armed' },
      blocks: [id(1), id(2), id(3), id(3)],
    };
    const input: PlanState = {
      ...plan,
      nodes: [
        nodes[0]!,
        { ...nodes[1]!, status: 'pending' },
        { ...nodes[2]!, status: 'running' },
        { ...nodes[3]!, status: 'archived' },
        wait,
      ],
      edges: [],
    };
    const direct = project(input).edges;
    expect(direct).toHaveLength(2);
    expect(direct[0]).toEqual({
      from: { kind: 'node', id: id(4) },
      to: { kind: 'node', id: id(1) },
      family: 'topology',
      count: 1,
      edgeKind: 'wait_blocks',
      pattern: 'dashed',
    });
    expect(direct[1]?.pattern).toBe('flowing');
    expect(project({ ...input, nodes: [nodes[1]!, wait] }).edges[0]?.pattern).toBe('dashed');
    expect(project(input, collapsed).edges).toMatchObject([
      { to: { kind: 'group', id: groupId }, count: 2, pattern: 'flowing', edgeKind: 'wait_blocks' },
    ]);
    expect(project(input, { ...collapsed, showArchived: true }).edges).toHaveLength(2);
    expect(
      project(input, { ...expanded, collapsedGroups: [{ groupId, memberIds: [id(1), id(2), id(4)] }] }).edges,
    ).toEqual([]);
  });
  it('[PLAN-B17] counts authored join dependencies with partial and full upstream collapse', () => {
    const join: PlanNode = {
      kind: 'join',
      status: 'pending',
      draft: false,
      id: id(4),
      title: '汇合',
      dependsOn: [id(1), id(2), id(3)],
    };
    const input: PlanState = {
      ...plan,
      nodes: [nodes[0]!, nodes[1]!, { ...nodes[2]!, status: 'failed' }, nodes[3]!, join],
      edges: join.dependsOn.map((from, i) => ({
        id: asPlanEdgeId(String(i)),
        kind: 'join',
        from,
        to: join.id,
        draft: false,
      })),
    };
    expect(project({ ...input, edges: [] }).edges.filter((e) => e.edgeKind === 'join')).toHaveLength(3);
    for (const memberIds of [[id(1), id(2)], join.dependsOn]) {
      const result = project(input, { ...expanded, collapsedGroups: [{ groupId, memberIds }] });
      expect(result.cards.find((c) => c.id === join.id)?.join).toEqual({
        progress: computeJoinProgress(input, join),
        firstBlocker: expect.objectContaining({ id: id(2), ready: false }),
      });
      expect(result.cards.find((c) => c.id === join.id)?.join?.progress).toMatchObject({
        kind: 'blocked',
        completed: 2,
        total: 3,
      });
      expect(result.edges.find((e) => e.from.kind === 'group')?.count).toBe(memberIds.length);
    }
  });
  it('[PLAN-P12] exposes a bounded reason on a failed work card before any work was created', () => {
    const failure = '上游分支有未完成的合并。' + '详细原因'.repeat(200);
    const state = {
      ...plan,
      nodes: nodes.map((n) =>
        n.id === id(52)
          ? {
              id: n.id,
              kind: 'work' as const,
              title: n.title,
              folded: false,
              draft: false,
              status: 'failed' as const,
              deliverySummary: failure,
            }
          : n,
      ),
    };
    expect(project(state).cards.find((n) => n.id === id(52))?.deliverySummary).toBe(failure.slice(0, 500));
  });

  it('[PLAN-B24] separates card, body, steps and history and rejects hidden or stale targets', () => {
    const version = summary().version;
    const target = { nodeId: id(1), detailVersion: '6' };
    const lookup = vi.fn(read);
    const result = canvasDetails(
      plan,
      snapshot,
      {
        version,
        scope,
        targets: [
          { kind: 'card', ...target },
          { kind: 'body', ...target },
          { kind: 'stages', ...target },
          { kind: 'history', ...target, stageId },
          { kind: 'body', nodeId: id(50), detailVersion: '-' },
          { kind: 'body', nodeId: id(666), detailVersion: '-' },
          { kind: 'card', ...target, detailVersion: '5' },
        ],
      },
      lookup,
    );
    if (!result.ok) throw Error(result.error.message);
    expect(JSON.stringify(result.value[0])).not.toMatch(/BODY_|HISTORY_/);
    expect(result.value[1]).toMatchObject({ value: { goal: 'BODY_1' } });
    expect(result.value[2]).toMatchObject({ value: { stages: [{ historyCount: 1 }] } });
    expect(JSON.stringify(result.value[2])).not.toContain('HISTORY_SECRET');
    expect(JSON.stringify(result.value[3])).toContain('HISTORY_SECRET');
    expect(result.value.slice(4)).toMatchObject([
      { kind: 'failed' },
      { kind: 'failed' },
      { kind: 'failed', error: { code: 'STALE_VIEW' } },
    ]);
    expect(lookup.mock.calls.every(([wid]) => wid === work.id)).toBe(true);
    expect(
      canvasDetails(
        plan,
        snapshot,
        { version: { ...version, planSeq: 7 }, scope, targets: [{ kind: 'card', ...target }] },
        lookup,
      ),
    ).toMatchObject({ ok: false, error: { code: 'STALE_VIEW' } });
  });
  it('[PLAN-B27] scopes expansion to a single group and keeps the other four closed', () => {
    const expanded = { ...scope, collapsedGroups: scope.collapsedGroups.slice(1) };
    const result = canvasSummary(plan, snapshot, expanded, read);
    if (!result.ok) throw Error(result.error.message);
    expect(result.value.cards).toHaveLength(140);
    expect(result.value.groups).toHaveLength(4);
    expect(result.value.edges.find((e) => e.edgeId === 'edge50')).toMatchObject({
      from: { kind: 'node', id: id(50) },
      to: { kind: 'node', id: id(51) },
    });
    expect(JSON.stringify(result.value)).not.toContain('"edge140"');
    const targets = [50, 140].map((i) => ({ kind: 'body' as const, nodeId: id(i), detailVersion: '-' }));
    const resultDetails = canvasDetails(
      plan,
      snapshot,
      { version: result.value.version, scope: expanded, targets },
      read,
    );
    expect(resultDetails).toMatchObject({
      ok: true,
      value: [{ kind: 'loaded', value: { goal: 'BODY_50' } }, { kind: 'failed' }],
    });
    expect(
      canvasDetails(
        plan,
        { ...snapshot, revision: 4 },
        { version: result.value.version, scope: expanded, targets },
        read,
      ),
    ).toMatchObject({ ok: false, error: { code: 'STALE_VIEW' } });
  });
  it('[PLAN-B23] refreshes lock and gate summaries from work state without a plan event', () => {
    const revised = {
      ...plan,
      nodes: nodes.map((n) =>
        n.id === id(51) || n.id === id(52) ? { ...n, status: 'running' as const } : n,
      ),
    };
    const current = { ...work, status: 'awaiting_approval' as const, lastSeq: 9 };
    const result = canvasSummary(revised, snapshot, scope, (w) => (w === 'w53' ? current : undefined));
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw Error(result.error.message);
    expect(result.value.groups[0]?.attention).toEqual({ kind: 'approval', count: 1, firstNodeId: id(53) });
    expect(result.value.nodeIndex[53]?.detailVersion).toBe('9');
    expect(result.value.version.planSeq).toBe(plan.lastSeq);
    const blocked = {
      ...work,
      lastSeq: 10,
      nodes: {
        [stageId]: {
          id: stageId,
          attempt: 1,
          stale: false,
          status: 'queued' as const,
          since: 1,
          waitingFor: [{ kind: 'lock' as const, bucket: asLockBucketId('shared') }],
          history: [],
        },
      },
    };
    const next = canvasSummary(revised, snapshot, scope, (w) => (w === 'w53' ? blocked : undefined));
    expect(next.ok && next.value.groups[0]?.attention).toEqual({
      kind: 'resource-lock',
      count: 1,
      firstNodeId: id(53),
    });
    expect(next.ok && next.value.groups[0]?.completed).toEqual(88);
    expect(next.ok && next.value.cards.some((c) => c.id === id(53))).toBe(false);
    expect(blocked.nodes[stageId]?.waitingFor).toEqual([{ kind: 'lock', bucket: 'shared' }]);
  });
});

it('[PLAN-B33] exposes work timing in the index without fetching history', () => {
  const timing = { accumulatedActiveMs: 4000, activeSegmentStartedAtMs: 30000 };
  const result = canvasSummary(plan, snapshot, collapsed, (wid) =>
    wid === work.id ? { ...work, timing } : undefined,
  );
  if (!result.ok) throw Error(result.error.message);
  expect(result.value.nodeIndex.find((n) => n.id === id(1))?.workTiming).toEqual(timing);
  expect(result.value.nodeIndex.find((n) => n.id === id(2))?.workTiming).toBeUndefined();
  expect(JSON.stringify(result.value)).not.toContain('HISTORY_SECRET');
});

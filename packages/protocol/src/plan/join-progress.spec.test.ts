import { describe, expect, it } from 'vitest';
import {
  asEventId,
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  asStreamId,
  computeJoinDependencyDetails,
  computeJoinProgress,
  evolvePlan,
  initialPlanState,
  type PlanEvent,
  type PlanNode,
  type PlanState,
} from '../index.js';

function makePlanWithNodes(nodes: readonly PlanNode[]): PlanState {
  return {
    ...initialPlanState,
    id: asPlanId('p-join-prog'),
    status: 'active',
    nodes,
    lastSeq: 1,
  };
}

describe('Join progress & planner progress projection [PLAN-B17]', () => {
  it('[PLAN-B17] computes empty, invalid, priority-ordered blocked, ready, and completed JoinProgress', () => {
    const aId = asPlanNodeId('n-a');
    const bId = asPlanNodeId('n-b');
    const cId = asPlanNodeId('n-c');
    const jId = asPlanNodeId('n-j');

    const emptyJoin: Extract<PlanNode, { kind: 'join' }> = {
      id: jId,
      kind: 'join',
      title: '空汇合',
      draft: false,
      status: 'pending',
      dependsOn: [],
    };
    expect(computeJoinProgress(makePlanWithNodes([emptyJoin]), emptyJoin)).toEqual({ kind: 'empty' });

    // Missing dependency -> invalid
    const invalidMissing: Extract<PlanNode, { kind: 'join' }> = {
      ...emptyJoin,
      dependsOn: [aId],
    };
    expect(computeJoinProgress(makePlanWithNodes([invalidMissing]), invalidMissing)).toMatchObject({
      kind: 'invalid',
    });

    // Archived dependency -> invalid
    const archivedDep: PlanNode = {
      id: aId,
      kind: 'work',
      title: '已归档任务',
      draft: false,
      status: 'archived',
      folded: true,
    };
    expect(
      computeJoinProgress(makePlanWithNodes([archivedDep, invalidMissing]), invalidMissing),
    ).toMatchObject({
      kind: 'invalid',
    });

    // Priority: conflict > failed > cancelled > merging > waiting
    const nodeCompleted: PlanNode = {
      id: aId,
      kind: 'work',
      title: 'A 完成',
      draft: false,
      status: 'completed',
      folded: true,
    };
    const nodeWaiting: PlanNode = {
      id: bId,
      kind: 'work',
      title: 'B 执行中',
      draft: false,
      status: 'running',
      folded: true,
    };
    const nodeFailed: PlanNode = {
      id: cId,
      kind: 'work',
      title: 'C 失败',
      draft: false,
      status: 'failed',
      folded: true,
    };
    const join3: Extract<PlanNode, { kind: 'join' }> = {
      ...emptyJoin,
      dependsOn: [aId, bId, cId],
    };

    const stFailed = makePlanWithNodes([nodeCompleted, nodeWaiting, nodeFailed, join3]);
    expect(computeJoinProgress(stFailed, join3)).toEqual({
      kind: 'blocked',
      completed: 1,
      total: 3,
      reason: 'failed',
    });

    const nodeConflict: PlanNode = {
      ...nodeCompleted,
      id: bId,
      title: 'B 冲突',
      mergeStatus: 'conflict',
    };
    const stConflict = makePlanWithNodes([nodeCompleted, nodeConflict, nodeFailed, join3]);
    expect(computeJoinProgress(stConflict, join3)).toEqual({
      kind: 'blocked',
      completed: 1,
      total: 3,
      reason: 'conflict',
    });

    const nodeCancelled: PlanNode = {
      id: bId,
      kind: 'work',
      title: 'B 取消',
      draft: false,
      status: 'cancelled',
      folded: true,
    };
    const nodeMerging: PlanNode = {
      id: cId,
      kind: 'work',
      title: 'C 合入中',
      draft: false,
      status: 'completed',
      mergeStatus: 'merging',
      folded: true,
    };
    const stCancelled = makePlanWithNodes([nodeCompleted, nodeCancelled, nodeMerging, join3]);
    expect(computeJoinProgress(stCancelled, join3)).toEqual({
      kind: 'blocked',
      completed: 1,
      total: 3,
      reason: 'cancelled',
    });

    const details = computeJoinDependencyDetails(stCancelled, join3);
    expect(details.map((d) => [d.id, d.ready, d.blockReason, d.statusLabel])).toEqual([
      [aId, true, undefined, '已完成'],
      [bId, false, 'cancelled', '已取消'],
      [cId, false, 'merging', '合入中'],
    ]);

    const nodeBReady: PlanNode = { ...nodeCompleted, id: bId, title: 'B 完成', mergeStatus: 'merged' };
    const nodeCReady: PlanNode = { ...nodeCompleted, id: cId, title: 'C 完成' };
    const stReady = makePlanWithNodes([nodeCompleted, nodeBReady, nodeCReady, join3]);
    expect(computeJoinProgress(stReady, join3)).toEqual({
      kind: 'ready',
      completed: 3,
      total: 3,
    });

    const completedJoin: Extract<PlanNode, { kind: 'join' }> = {
      ...join3,
      status: 'completed',
    };
    expect(
      computeJoinProgress(
        makePlanWithNodes([nodeCompleted, nodeBReady, nodeCReady, completedJoin]),
        completedJoin,
      ),
    ).toEqual({
      kind: 'completed',
      completed: 3,
      total: 3,
    });
  });

  it('[PLAN-C02] evolves plan.planner_progress_changed and persists clarifying/correcting/reset states', () => {
    const planId = asPlanId('p-prog');
    const rootId = asPlanNodeId('root-1');
    const plannerId = asPlanNodeId('planner-1');
    const sid = asStreamId(`plan:${planId}`);
    let seq = 1;
    const apply = (st: PlanState, ev: PlanEvent): PlanState =>
      evolvePlan(st, {
        streamId: sid,
        seq: seq++,
        eventId: asEventId(`e_${seq}`),
        occurredAtMs: 1000 + seq,
        type: ev.type,
        payload: ev.payload,
      });

    let s = apply(initialPlanState, {
      type: 'plan.created',
      payload: {
        planId,
        scope: { kind: 'global' },
        brief: { title: 'Test', goal: 'Test', revision: 1 },
        rootNodeId: rootId,
        canvasIsolation: 'parallel',
        branchAssist: 'propose',
        joinAssist: 'propose',
      },
    });
    s = apply(s, {
      type: 'plan.branch_added',
      payload: {
        node: {
          id: plannerId,
          kind: 'planner',
          title: '规划任务',
          draft: false,
          status: 'running',
          plannerProgress: { kind: 'planning' },
        },
        edge: { id: asPlanEdgeId('edge-1'), from: rootId, to: plannerId, kind: 'branch', draft: false },
        by: 'human',
      },
    });
    expect(s.plannerProgressByAnchor?.[plannerId]).toEqual({ kind: 'planning' });

    s = apply(s, {
      type: 'plan.planner_progress_changed',
      payload: {
        anchorNodeId: plannerId,
        roundId: '2',
        progress: { kind: 'correcting', attempt: 1 },
      },
    });
    const plannerAfterCorrect = s.nodes.find((n) => n.id === plannerId);
    expect(plannerAfterCorrect?.kind === 'planner' ? plannerAfterCorrect.plannerProgress : undefined).toEqual(
      {
        kind: 'correcting',
        attempt: 1,
      },
    );
    expect(s.plannerProgressByAnchor?.[plannerId]).toEqual({ kind: 'correcting', attempt: 1 });

    s = apply(s, {
      type: 'plan.planner_progress_changed',
      payload: {
        anchorNodeId: plannerId,
        roundId: '2',
        progress: {
          kind: 'clarifying',
          question: {
            id: 'q1',
            title: '请确认选中节点使用方式',
            options: [
              { label: '等待选中节点全部完成后再自动启动（建立汇合依赖）', value: 'join', recommended: true },
              { label: '仅参考当前已有内容立即起草（不等待上游）', value: 'reference' },
            ],
          },
        },
      },
    });
    const plannerClarifying = s.nodes.find((n) => n.id === plannerId);
    expect(plannerClarifying?.status).toBe('awaiting_approval');
    expect(plannerClarifying?.kind === 'planner' ? plannerClarifying.pendingClarificationId : undefined).toBe(
      'q1',
    );

    s = apply(s, {
      type: 'plan.assistant_reset',
      payload: { anchorNodeId: plannerId },
    });
    const plannerReset = s.nodes.find((n) => n.id === plannerId);
    expect(plannerReset?.kind === 'planner' ? plannerReset.plannerProgress : undefined).toBeUndefined();
    expect(s.plannerProgressByAnchor?.[plannerId]).toBeUndefined();
  });
});

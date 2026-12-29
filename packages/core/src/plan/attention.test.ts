import {
  asNodeId,
  asPlanNodeId,
  asWorkId,
  initialPlanState,
  initialWorkState,
  type NodeState,
  type PlanNode,
} from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { planAttentionNodes, workFailureReason } from './attention.js';

it('[WEB-N07] links only current failures, limits diagnostics and removes recovered items', () => {
  const workId = asWorkId('job');
  const step = asNodeId('step');
  const failed: NodeState = {
    id: step,
    attempt: 2,
    history: [],
    stale: false,
    status: 'failed',
    turnId: null,
    runId: null,
    error: { code: 'NODE_EXECUTION_FAILED', message: '构建缺少依赖\n    at build()' },
  };
  const work = { ...initialWorkState, id: workId, status: 'failed' as const, nodes: { [step]: failed } };
  expect(workFailureReason(work)).toBe('构建缺少依赖');
  expect(workFailureReason({ ...work, status: 'running' })).toBeUndefined();
  expect(workFailureReason({ ...work, nodes: { [step]: { ...failed, stale: true } } })).toBe('工作执行失败');
  const node: PlanNode = {
    kind: 'work',
    id: asPlanNodeId('job-node'),
    title: '构建',
    status: 'failed',
    draft: false,
    folded: false,
    workId,
  };
  const plan = { ...initialPlanState, status: 'active' as const, nodes: [node] };
  expect(planAttentionNodes(plan, () => workFailureReason(work))).toEqual([
    { kind: 'failed', nodeId: node.id, title: node.title, workId, reason: '构建缺少依赖' },
  ]);
  expect(planAttentionNodes(plan, () => 'Authorization: Bearer fixture')[0]?.reason).toBe('节点执行失败');
  expect(planAttentionNodes({ ...plan, status: 'done' }, () => 'obsolete')).toEqual([]);
  expect(
    planAttentionNodes(
      {
        ...plan,
        nodes: [
          { ...node, status: 'running' },
          { ...node, status: 'superseded' },
          { ...node, status: 'archived' },
        ],
      },
      () => 'obsolete',
    ),
  ).toEqual([]);
});

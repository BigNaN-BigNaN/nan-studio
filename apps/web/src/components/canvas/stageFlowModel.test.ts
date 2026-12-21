import { asNodeId, asWorkId, asWorkspaceId, type WorkState } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { buildCompactStageFlow } from './stageFlowModel.js';

function makeWork(): WorkState {
  const nStart = asNodeId('start');
  const nPlan = asNodeId('plan');
  const nCore = asNodeId('impl_core');
  const nWeb = asNodeId('impl_web');
  const nGate = asNodeId('gate');
  return {
    id: asWorkId('work-1'),
    title: 'Token 统计',
    status: 'awaiting_approval',
    createdAtMs: 1,
    updatedAtMs: 2,
    workspaces: { [asWorkspaceId('ws-1')]: { rootPath: '/repo' } },
    plan: {
      irVersion: 1,
      profile: 'lite',
      entryNodeId: nStart,
      nodes: [
        { id: nStart, kind: 'start', name: '开始' },
        { id: nPlan, kind: 'task', name: 'R1 策划', executor: { kind: 'agent', agentRef: 'planner' } },
        { id: nCore, kind: 'task', name: '核心实现', executor: { kind: 'agent', agentRef: 'dev' } },
        { id: nWeb, kind: 'task', name: 'Web 适配', executor: { kind: 'agent', agentRef: 'web' } },
        { id: nGate, kind: 'gate', name: '人工验收' },
      ],
      edges: [
        { from: nStart, to: nPlan, kind: 'normal' },
        { from: nPlan, to: nCore, kind: 'normal' },
        { from: nPlan, to: nWeb, kind: 'normal' },
        { from: nCore, to: nGate, kind: 'normal' },
        { from: nWeb, to: nGate, kind: 'normal' },
      ],
    },
    nodes: {
      [nStart]: { status: 'completed', attempt: 1 },
      [nPlan]: { status: 'completed', attempt: 1 },
      [nCore]: { status: 'completed', attempt: 1 },
      [nWeb]: { status: 'running', attempt: 1 },
      [nGate]: { status: 'pending', attempt: 0 },
    },
    blackboard: { vars: {}, files: {} },
    seq: 1,
  } as unknown as WorkState;
}

describe('buildCompactStageFlow', () => {
  it('groups parallel sibling nodes into a parallel block and folds long history', () => {
    const model = buildCompactStageFlow(makeWork(), 2);
    expect(model.historyItems).toHaveLength(1);
    expect(model.activeItems).toHaveLength(2);
    const parallel = model.activeItems[0];
    expect(parallel?.kind).toBe('parallel');
    if (parallel?.kind === 'parallel') {
      expect(parallel.branches.map((b) => b.label)).toEqual(['核心实现', 'Web 适配']);
      expect(parallel.branches[0]?.status).toBe('done');
      expect(parallel.branches[1]?.status).toBe('running');
    }
  });
});

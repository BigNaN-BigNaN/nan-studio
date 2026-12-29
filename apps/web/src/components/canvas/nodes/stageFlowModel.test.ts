import {
  asAgentRef,
  asNodeId,
  asWorkId,
  asWorkspaceId,
  type FlowDocument,
  type WorkState,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildCompactStageFlow,
  buildCompactStageFlowFromFlowDoc,
  stageLabels,
  stageStatus,
} from './stageFlowModel.js';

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

describe('buildCompactStageFlowFromFlowDoc', () => {
  it('builds pending stage flow with parallel branches from FlowDocument blueprint', () => {
    const nStart = asNodeId('start');
    const nPlan = asNodeId('plan');
    const nFork = asNodeId('fork');
    const nCore = asNodeId('impl_core');
    const nWeb = asNodeId('impl_web');
    const nJoin = asNodeId('join');
    const nGate = asNodeId('gate');
    const nEnd = asNodeId('end');
    const doc: Pick<FlowDocument, 'nodes' | 'edges'> = {
      nodes: [
        { id: nStart, kind: 'start', name: '开始' },
        {
          id: nPlan,
          kind: 'task',
          name: '需求拆解',
          executor: { kind: 'agent', agentRef: asAgentRef('planner'), prompt: { template: 'plan' } },
        },
        { id: nFork, kind: 'fork', name: '分叉' },
        {
          id: nCore,
          kind: 'task',
          name: '核心实现',
          executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: 'core' } },
        },
        {
          id: nWeb,
          kind: 'task',
          name: 'Web 适配',
          executor: { kind: 'agent', agentRef: asAgentRef('web'), prompt: { template: 'web' } },
        },
        { id: nJoin, kind: 'join', name: '汇合' },
        { id: nGate, kind: 'gate', name: '人工验收' },
        { id: nEnd, kind: 'end', name: '结束' },
      ],
      edges: [
        { from: nStart, to: nPlan },
        { from: nPlan, to: nFork },
        { from: nFork, to: nCore },
        { from: nFork, to: nWeb },
        { from: nCore, to: nJoin },
        { from: nWeb, to: nJoin },
        { from: nJoin, to: nGate },
        { from: nGate, to: nEnd },
      ],
    };

    const model = buildCompactStageFlowFromFlowDoc(doc);
    expect(model.historyItems).toHaveLength(0);
    expect(model.activeItems).toHaveLength(3);
    expect(model.activeItems[0]).toEqual({
      kind: 'step',
      step: { id: nPlan, label: '需求拆解', status: 'pending' },
    });
    const parallel = model.activeItems[1];
    expect(parallel?.kind).toBe('parallel');
    if (parallel?.kind === 'parallel') {
      expect(parallel.branches).toEqual([
        { id: nCore, label: '核心实现', status: 'pending' },
        { id: nWeb, label: 'Web 适配', status: 'pending' },
      ]);
    }
    expect(model.activeItems[2]).toEqual({
      kind: 'step',
      step: { id: nGate, label: '人工验收', status: 'pending' },
    });
  });

  it('returns empty stage flow when FlowDocument has only start and end nodes', () => {
    const nStart = asNodeId('start');
    const nEnd = asNodeId('end');
    const model = buildCompactStageFlowFromFlowDoc({
      nodes: [
        { id: nStart, kind: 'start', name: '开始' },
        { id: nEnd, kind: 'end', name: '结束' },
      ],
      edges: [{ from: nStart, to: nEnd }],
    });
    expect(model).toEqual({ historyItems: [], activeItems: [] });
  });
});

it('[PLAN-B11] 两种阶段列表区分排队、运行、审批与终态', () => {
  expect(
    (
      [
        'pending',
        'queued',
        'running',
        'coworking',
        'awaiting',
        'completed',
        'failed',
        'cancelled',
        'stopped',
      ] as const
    ).map((s) => stageLabels[stageStatus(s)]),
  ).toEqual(['待执行', '排队中', '执行中', '执行中', '待确认', '已完成', '失败', '已取消', '已停止']);
});

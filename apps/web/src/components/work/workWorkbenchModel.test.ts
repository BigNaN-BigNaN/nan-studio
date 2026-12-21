import {
  asAgentRef,
  asEdgeId,
  asNodeId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  type WorkState,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildBlackboardViewModel,
  buildWorkTimelineItems,
  matchStageContract,
  pickDefaultSelectedNodeId,
  resolveGateActionTargets,
} from './workWorkbenchModel.js';

function makeWorkState(): WorkState {
  const nStart = asNodeId('start');
  const nPlan = asNodeId('spec');
  const nDev = asNodeId('impl');
  const nGate = asNodeId('gate1');
  const nEnd = asNodeId('end');
  const wsId = asWorkspaceId('ws-main');

  return {
    id: asWorkId('work-1'),
    title: '双栏作战台测试',
    goal: '验证 L2 双栏作战台模型',
    plan: {
      irVersion: 1,
      profile: 'lite',
      nodes: [
        { id: nStart, kind: 'start', name: '开始' },
        {
          id: nGate,
          kind: 'gate',
          name: '人工验收',
          gate: { form: 'both' },
        },
        {
          id: nDev,
          kind: 'task',
          name: '开发实现',
          mode: 'auto',
          stageId: 'implement',
          executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: '{{work.goal}}' } },
        },
        {
          id: nPlan,
          kind: 'task',
          name: '方案策划',
          mode: 'cowork',
          stageId: 'spec-align',
          executor: { kind: 'agent', agentRef: asAgentRef('planner'), prompt: { template: '{{work.goal}}' } },
        },
        { id: nEnd, kind: 'end', name: '结束' },
      ],
      edges: [
        { id: asEdgeId('e1'), from: nStart, to: nPlan },
        { id: asEdgeId('e2'), from: nPlan, to: nDev },
        { id: asEdgeId('e3'), from: nDev, to: nGate },
        { id: asEdgeId('e4'), from: nGate, to: nEnd },
        {
          id: asEdgeId('e5'),
          from: nGate,
          to: nDev,
          back: { kind: 'reject', resetCandidates: [nDev, nGate] },
        },
      ],
      blackboard: { vars: [], files: [] },
    },
    planSource: { kind: 'template', flowId: 'default', version: '1', profile: 'lite' },
    definitions: { configGeneration: 1, agents: {} },
    status: 'awaiting_approval',
    nodes: {
      [nStart]: { id: nStart, attempt: 1, history: [], stale: false, status: 'completed' },
      [nPlan]: {
        id: nPlan,
        attempt: 1,
        history: [],
        stale: false,
        status: 'completed',
        output: { summary: '方案 v1 已定稿' },
      },
      [nDev]: {
        id: nDev,
        attempt: 2,
        history: [
          {
            attempt: 1,
            turnId: asTurnId('t1'),
            runId: asRunId('r1'),
            startedAtMs: 10,
            endedAtMs: 20,
            result: 'rejected',
            cause: 'initial',
            rejection: { reason: '补齐边界处理', targetNodeId: nDev },
          },
        ],
        stale: false,
        status: 'completed',
        output: { summary: '已完成增量修复' },
      },
      [nGate]: {
        id: nGate,
        attempt: 1,
        history: [],
        stale: false,
        status: 'awaiting',
        startedAtMs: 30,
        context: { form: 'both', rejectTargets: [nDev, nPlan], defaultRejectTarget: nDev },
      },
      [nEnd]: { id: nEnd, attempt: 0, history: [], stale: false, status: 'pending' },
    },
    loopCounters: {},
    haltedForks: [],
    blackboard: {
      lockedSeq: 2,
      writes: [
        { seq: 1, name: 'spec_v1', value: '初版方案', by: { nodeId: nPlan, attempt: 1 }, voided: true },
        {
          seq: 2,
          name: 'spec_latest',
          value: '定稿方案 v2',
          by: { nodeId: nPlan, attempt: 1 },
          voided: false,
        },
        { seq: 3, name: 'impl_note', value: { files: 2 }, by: { nodeId: nDev, attempt: 2 }, voided: false },
      ],
    },
    input: { sourceNote: '来自 L1 黑板便签' },
    workspaces: { [wsId]: { leaseId: null, cwd: '/repo' } },
    workspaceId: wsId,
    heldLocks: [],
    lastSeq: 3,
    createdAtMs: 1,
    updatedAtMs: 30,
  };
}

describe('workWorkbenchModel', () => {
  it('orders timeline stages along forward edges and flags mode and rejected history', () => {
    const work = makeWorkState();
    const items = buildWorkTimelineItems(work);

    expect(items.map((i) => i.nodeId)).toEqual(['spec', 'impl', 'gate1']);
    expect(items.map((i) => i.mode)).toEqual(['cowork', 'auto', 'gate']);
    expect(items[1]?.isRejected).toBe(true);
    expect(items[2]?.isCurrent).toBe(true);
    expect(pickDefaultSelectedNodeId(items)).toBe('gate1');
  });

  it('builds versioned blackboard entries with lock state and voided separation', () => {
    const work = makeWorkState();
    const bb = buildBlackboardViewModel(work);

    expect(bb.goal).toBe('验证 L2 双栏作战台模型');
    expect(bb.inputEntries).toEqual([{ key: 'sourceNote', value: '来自 L1 黑板便签' }]);
    expect(bb.activeWrites).toHaveLength(2);
    expect(bb.activeWrites[0]?.version).toBe(1);
    expect(bb.activeWrites[0]?.isLocked).toBe(true);
    expect(bb.activeWrites[1]?.version).toBe(2);
    expect(bb.activeWrites[1]?.isLocked).toBe(false);
    expect(bb.voidedWrites).toHaveLength(1);
  });

  it('resolves gate dev reject target and planner continuation node', () => {
    const work = makeWorkState();
    const gateNode = work.plan.nodes.find((n) => n.id === 'gate1')!;
    const targets = resolveGateActionTargets(work, gateNode);

    expect(targets.devTargetId).toBe('impl');
    expect(targets.plannerNode?.id).toBe('spec');
  });

  it('matches OFS stage contract by stageId', () => {
    const work = makeWorkState();
    const specNode = work.plan.nodes.find((n) => n.id === 'spec')!;
    const matched = matchStageContract(specNode, [
      {
        id: 'stage-spec-align',
        contract: {
          schemaVersion: 1,
          stage: 'spec-align',
          name: '方案对齐',
          mode: 'cowork',
          inputs: ['goal'],
          outputs: ['spec_latest'],
          gates: [],
          to: [],
        },
        body: 'SOP',
      },
    ]);

    expect(matched?.id).toBe('stage-spec-align');
  });
});

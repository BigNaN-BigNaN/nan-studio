import type { NodeId, NodeState, PlanNode, WorkState } from '@nan-studio/protocol';
import { asNodeId, asPlanNodeId, asWorkId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { buildSubFlowRfId, collectPendingGates } from './pendingGates.js';

function makeNodeState(id: NodeId, status: 'pending' | 'awaiting' | 'completed', attempt: number): NodeState {
  const base = { id, attempt, history: [], stale: false };
  if (status === 'awaiting') {
    return {
      ...base,
      status: 'awaiting',
      startedAtMs: 1000,
      context: { form: 'plain', rejectTargets: [] },
    };
  }
  if (status === 'completed') {
    return { ...base, status: 'completed' };
  }
  return { ...base, status: 'pending' };
}

function makeWorkState(
  workIdStr: string,
  gates: readonly {
    id: string;
    name: string;
    status: 'pending' | 'awaiting' | 'completed';
    attempt: number;
  }[],
): WorkState {
  const workId = asWorkId(workIdStr);
  const nodes: Record<NodeId, NodeState> = {};
  const planNodes: WorkState['plan']['nodes'] = [
    { id: asNodeId('start'), kind: 'start', name: '开始' },
    ...gates.map((g) => {
      const nid = asNodeId(g.id);
      nodes[nid] = makeNodeState(nid, g.status, g.attempt);
      return {
        id: nid,
        kind: 'gate' as const,
        name: g.name,
      };
    }),
    { id: asNodeId('task_1'), kind: 'task', name: '实现任务' },
  ];
  const taskId = asNodeId('task_1');
  nodes[taskId] = makeNodeState(taskId, 'awaiting', 1);

  return {
    id: workId,
    title: `Work ${workIdStr}`,
    goal: 'test goal',
    status: 'running',
    plan: {
      irVersion: 1,
      profile: 'lite',
      nodes: planNodes,
      edges: [],
      blackboard: { vars: [], files: [] },
    },
    planSource: { kind: 'inline', profile: 'lite' },
    definitions: { configGeneration: 1, agents: {} },
    nodes,
    loopCounters: {},
    haltedForks: [],
    blackboard: { writes: [] },
    input: {},
    workspaces: {},
    heldLocks: [],
    lastSeq: 1,
    createdAtMs: 1000,
    updatedAtMs: 1000,
  };
}

describe('collectPendingGates', () => {
  it('collects only gate nodes with awaiting runtime status across active work nodes', () => {
    const w1 = asWorkId('work_1');
    const w2 = asWorkId('work_2');
    const wArch = asWorkId('work_arch');
    const cn1 = asPlanNodeId('cn_1');
    const cn2 = asPlanNodeId('cn_2');
    const cnArch = asPlanNodeId('cn_arch');

    const planNodes: readonly PlanNode[] = [
      { id: asPlanNodeId('root'), kind: 'root', title: 'Root', draft: false, status: 'running' },
      { id: cn1, kind: 'work', title: '后端开发', draft: false, status: 'running', workId: w1, folded: true },
      {
        id: cn2,
        kind: 'work',
        title: '前端开发',
        draft: false,
        status: 'running',
        workId: w2,
        folded: false,
      },
      {
        id: cnArch,
        kind: 'work',
        title: '已归档工作',
        draft: false,
        status: 'archived',
        workId: wArch,
        folded: true,
      },
      {
        id: asPlanNodeId('cn_join'),
        kind: 'join',
        title: '汇合',
        draft: false,
        status: 'pending',
        dependsOn: [cn1, cn2],
      },
    ];

    const workStatesById: Record<string, WorkState> = {
      [w1]: makeWorkState('work_1', [
        { id: 'gate_a', name: '方案审批', status: 'completed', attempt: 1 },
        { id: 'gate_b', name: '合入前门禁', status: 'awaiting', attempt: 2 },
      ]),
      [w2]: makeWorkState('work_2', [{ id: 'gate_c', name: 'UI 验收门禁', status: 'awaiting', attempt: 1 }]),
      [wArch]: makeWorkState('work_arch', [
        { id: 'gate_arch', name: '不应出现', status: 'awaiting', attempt: 1 },
      ]),
    };

    const result = collectPendingGates(planNodes, workStatesById);
    expect(result).toEqual([
      {
        planNodeId: cn1,
        workId: w1,
        workTitle: '后端开发',
        nodeId: asNodeId('gate_b'),
        nodeName: '合入前门禁',
        attempt: 2,
        subFlowRfId: buildSubFlowRfId(cn1, 'gate_b'),
      },
      {
        planNodeId: cn2,
        workId: w2,
        workTitle: '前端开发',
        nodeId: asNodeId('gate_c'),
        nodeName: 'UI 验收门禁',
        attempt: 1,
        subFlowRfId: buildSubFlowRfId(cn2, 'gate_c'),
      },
    ]);
  });

  it('returns empty array when no workStates or no awaiting gates exist', () => {
    const cn1 = asPlanNodeId('cn_1');
    const planNodes: readonly PlanNode[] = [
      {
        id: cn1,
        kind: 'work',
        title: '空工作',
        draft: false,
        status: 'pending',
        workId: asWorkId('w_missing'),
        folded: true,
      },
    ];
    expect(collectPendingGates(planNodes, {})).toEqual([]);
  });
});

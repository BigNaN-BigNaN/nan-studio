import {
  asEdgeId,
  asNodeId,
  asPlanNodeId,
  asTurnId,
  asWorkId,
  type FlowCatalogEntry,
  type FlowEdge,
  type PlanNode,
  type WorkState,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  computeSubflowLayoutSync,
  getStepBody,
  getStepStatus,
  getSubflowFocusNodeId,
  resolvePlanFlowDisplayModel,
} from './planFlowModel.js';

function makeWorkNode(overrides: Partial<Extract<PlanNode, { kind: 'work' }>> = {}): PlanNode {
  return {
    id: asPlanNodeId('pn-work-1'),
    kind: 'work',
    title: '实现弹窗',
    draft: false,
    status: 'pending',
    folded: false,
    ...overrides,
  };
}

function makeWorkState(id: string, nodes: WorkState['plan']['nodes'] = []): WorkState {
  const edges: FlowEdge[] = [];
  if (nodes.length >= 2) {
    edges.push({ id: asEdgeId('e1'), from: nodes[0]!.id, to: nodes[1]!.id });
  }
  if (nodes.length >= 3) {
    edges.push({ id: asEdgeId('e2'), from: nodes[1]!.id, to: nodes[2]!.id });
  }
  return {
    id: asWorkId(id),
    title: '测试工作',
    goal: 'test goal',
    status: 'running',
    plan: {
      irVersion: 1,
      profile: 'lite',
      blackboard: { vars: [], files: [] },
      nodes,
      edges,
    },
    planSource: { kind: 'inline', profile: 'lite' },
    definitions: { configGeneration: 1, agents: {} },
    nodes: Object.fromEntries(
      nodes.map((n) => [
        n.id,
        { id: n.id, status: 'pending' as const, attempt: 1, history: [], stale: false },
      ]),
    ),
    loopCounters: {},
    haltedForks: [],
    blackboard: { writes: [] },
    input: {},
    workspaces: {},
    heldLocks: [],
    createdAtMs: 1,
    updatedAtMs: 1,
    lastSeq: 1,
  };
}

describe('[PLAN-B11] resolvePlanFlowDisplayModel', () => {
  it('returns runtime state when workState is loaded, ignoring historical folded=false', () => {
    const node = makeWorkNode({ workId: asWorkId('w-1'), folded: false });
    const ws = makeWorkState('w-1', [
      { id: asNodeId('start'), kind: 'start', name: '开始' },
      { id: asNodeId('t1'), kind: 'task', name: '编写代码' },
      { id: asNodeId('end'), kind: 'end', name: '结束' },
    ]);
    const model = resolvePlanFlowDisplayModel({
      node,
      workStatesById: { 'w-1': ws },
      flows: [],
    });
    expect(model.kind).toBe('runtime');
    if (model.kind === 'runtime') {
      expect(model.nodes).toHaveLength(3);
      expect(model.isBlueprintPreview).toBe(false);
    }
  });

  it('returns loading state when workId exists but workState has not arrived yet', () => {
    const node = makeWorkNode({ workId: asWorkId('w-loading') });
    const model = resolvePlanFlowDisplayModel({
      node,
      workStatesById: {},
      flows: [],
    });
    expect(model.kind).toBe('loading');
  });

  it('returns error state when workState failed to load', () => {
    const node = makeWorkNode({ workId: asWorkId('w-err') });
    const model = resolvePlanFlowDisplayModel({
      node,
      workStatesById: {},
      workLoadErrorsById: { 'w-err': '工作记录不存在' },
      flows: [],
    });
    expect(model.kind).toBe('error');
    if (model.kind === 'error') {
      expect(model.message).toBe('工作记录不存在');
    }
  });

  it('returns preview state for draft inlineFlow or valid flowId blueprint', () => {
    const inlineNode = makeWorkNode({
      draft: true,
      inlineFlow: {
        schemaVersion: 1,
        id: 'inline-1',
        name: '临时流',
        profile: 'lite',
        nodes: [
          { id: 's', kind: 'start', name: '开始' },
          { id: 't', kind: 'task', name: '执行' },
        ],
        edges: [{ from: 's', to: 't' }],
      },
    });
    const inlineModel = resolvePlanFlowDisplayModel({
      node: inlineNode,
      workStatesById: {},
      flows: [],
    });
    expect(inlineModel.kind).toBe('preview');
    expect(inlineModel.isBlueprintPreview).toBe(true);

    const flowEntry: FlowCatalogEntry = {
      id: 'bp-1',
      name: '标准蓝图',
      status: 'valid',
      layer: 'workspace',
      etag: 'e1',
      diagnostics: [],
      rawJson: JSON.stringify({
        id: 'bp-1',
        version: 1,
        name: '标准蓝图',
        nodes: [
          { id: 's', kind: 'start', name: '开始' },
          { id: 'e', kind: 'end', name: '结束' },
        ],
        edges: [{ from: 's', to: 'e' }],
      }),
    };
    const bpModel = resolvePlanFlowDisplayModel({
      node: makeWorkNode({ draft: true, flowId: 'bp-1' }),
      workStatesById: {},
      flows: [flowEntry],
    });
    expect(bpModel.kind).toBe('preview');
    expect(bpModel.isBlueprintPreview).toBe(true);
  });

  it('returns empty state when no flow is attached and error state when flowId is missing', () => {
    const emptyModel = resolvePlanFlowDisplayModel({
      node: makeWorkNode(),
      workStatesById: {},
      flows: [],
    });
    expect(emptyModel.kind).toBe('empty');

    const missingFlowModel = resolvePlanFlowDisplayModel({
      node: makeWorkNode({ flowId: 'missing-flow' }),
      workStatesById: {},
      flows: [],
    });
    expect(missingFlowModel.kind).toBe('error');
  });

  it('computes sync subflow layout positions cleanly', () => {
    const layout = computeSubflowLayoutSync(
      [
        { id: 's', kind: 'start', name: '开始' },
        { id: 't1', kind: 'task', name: '任务' },
      ],
      [{ from: 's', to: 't1' }],
      false,
    );
    expect(layout.positions['s']).toBeDefined();
    expect(layout.positions['t1']).toBeDefined();
    expect(layout.positions['t1']!.x).toBeGreaterThan(layout.positions['s']!.x);
  });
});

it('[PLAN-B22] prefers active steps to blocked steps and shows the recorded result or wait reason', () => {
  const first = asNodeId('first');
  const second = asNodeId('second');
  const work = makeWorkState('w-focus', [
    { id: first, kind: 'task', name: '前置步骤', executor: { kind: 'simulated' } },
    { id: second, kind: 'task', name: '并行步骤', executor: { kind: 'simulated' } },
  ]);
  const finished = {
    ...work.nodes[first]!,
    status: 'completed' as const,
    output: { summary: '已生成产物' },
  };
  const running = {
    ...work.nodes[second]!,
    status: 'running' as const,
    turnId: asTurnId('turn-live'),
    runId: null,
    startedAtMs: 1,
  };
  const blocked = { ...running, id: first, awaitingPermission: true };
  const states = { ...work, nodes: { [first]: blocked, [second]: running } };
  expect(getSubflowFocusNodeId(work.plan.nodes, states)).toBe(second);
  expect(getSubflowFocusNodeId(work.plan.nodes, { ...states, nodes: { [first]: blocked } })).toBe(first);
  expect(getSubflowFocusNodeId(work.plan.nodes, work)).toBeUndefined();
  expect(getStepStatus(blocked)).toBe('等待授权');
  expect(getStepBody(blocked)).toBe('等待人工授权后继续');
  expect(getStepBody(finished)).toBe('已生成产物');
  expect(getStepBody(work.nodes[first])).toBeUndefined();
});

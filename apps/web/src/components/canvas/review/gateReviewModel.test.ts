import {
  asEdgeId,
  asNodeId,
  asRequestId,
  asRunId,
  asTurnId,
  asWorkId,
  type FlowNode,
  initialRunState,
  type TurnRecord,
  type WorkState,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { conversationAtTurn } from '../../conversation/useConversationSession.js';
import { buildGateReviewModel, extractGateQuickOptions } from './gateReviewModel.js';

function makeWork(overrides?: Partial<WorkState>): WorkState {
  const n1: FlowNode = {
    kind: 'task',
    id: asNodeId('n1'),
    name: '产品规划',
    executor: { kind: 'simulated' },
  };
  const gate: FlowNode = {
    kind: 'gate',
    id: asNodeId('g1'),
    name: 'Review',
    gate: { form: 'report' },
  };
  return {
    id: asWorkId('work_test'),
    title: '全流程 Token 统计',
    goal: '完成 Token 统计规划',
    plan: {
      irVersion: 1,
      profile: 'lite',
      nodes: [n1, gate],
      edges: [
        { id: asEdgeId('e1'), from: n1.id, to: gate.id },
        {
          id: asEdgeId('e2'),
          from: gate.id,
          to: n1.id,
          back: { kind: 'reject', resetCandidates: [n1.id] },
        },
      ],
      blackboard: { vars: [], files: [] },
    },
    planSource: { kind: 'inline', profile: 'lite' },
    definitions: { configGeneration: 1, agents: {} },
    status: 'awaiting_approval',
    nodes: {
      [n1.id]: {
        id: n1.id,
        attempt: 1,
        status: 'completed',
        stale: false,
        output: { summary: '# 规划文档\n\n- 指标 A\n- 指标 B' },
        history: [
          {
            attempt: 1,
            turnId: asTurnId('t1'),
            runId: asRunId('run_1'),
            startedAtMs: 100,
            endedAtMs: 200,
            result: 'completed',
            cause: 'initial',
            output: { summary: '# 规划文档\n\n- 指标 A\n- 指标 B' },
          },
        ],
      },
      [gate.id]: {
        id: gate.id,
        attempt: 1,
        status: 'awaiting',
        stale: false,
        startedAtMs: 201,
        context: {
          form: 'report',
          summary: '# 规划文档\n\n- 指标 A\n- 指标 B',
          rejectTargets: [n1.id],
          defaultRejectTarget: n1.id,
        },
        history: [],
      },
    },
    loopCounters: {},
    haltedForks: [],
    blackboard: {
      writes: [
        {
          seq: 1,
          name: 'plan_doc',
          value: 'docs/token-plan.md',
          by: { nodeId: n1.id, attempt: 1 },
          voided: false,
        },
        {
          seq: 2,
          name: 'old_draft',
          value: 'stale',
          by: { nodeId: n1.id, attempt: 1 },
          voided: true,
        },
      ],
    },
    input: {},
    workspaces: {},
    heldLocks: [],
    lastSeq: 2,
    createdAtMs: 100,
    updatedAtMs: 201,
    ...overrides,
  };
}

describe('buildGateReviewModel', () => {
  it('[WORK-G01] ignores a legacy parallel summary and never falls back to an unrelated or stale step', () => {
    const work = makeWork();
    const gate = work.plan.nodes[1]!;
    const waiting = work.nodes[gate.id]!;
    if (waiting.status !== 'awaiting') throw Error();
    const nodes = {
      ...work.nodes,
      [gate.id]: { ...waiting, context: { ...waiting.context, summary: '并行步骤的旧摘要' } },
    };
    const current = buildGateReviewModel({ ...work, nodes }, gate);
    expect(current.primarySummary).toContain('规划文档');
    const disconnected = buildGateReviewModel({ ...work, nodes, plan: { ...work.plan, edges: [] } }, gate);
    expect(disconnected.primarySummary).toBeNull();
    expect(disconnected.primarySourceNode).toBeNull();
    const taskId = asNodeId('n1');
    const stale = buildGateReviewModel(
      { ...work, nodes: { ...nodes, [taskId]: { ...work.nodes[taskId]!, stale: true } } },
      gate,
    );
    expect(stale.primarySourceNode).toBeNull();
  });

  it('resolves gate context summary, upstream runId, blackboard writes, and default reject target', () => {
    const work = makeWork();
    const gateNode = work.plan.nodes[1]!;
    const model = buildGateReviewModel(work, gateNode);

    expect(model.primarySummary).toBe('# 规划文档\n\n- 指标 A\n- 指标 B');
    expect(model.primarySourceNode?.nodeId).toBe('n1');
    expect(model.primarySourceNode?.runId).toBe('run_1');
    expect(model.blackboardWrites).toHaveLength(1);
    expect(model.blackboardWrites[0]?.name).toBe('plan_doc');
    expect(model.rejectTargets.map((n) => n.id)).toEqual(['n1']);
    expect(model.defaultRejectTargetId).toBe('n1');
  });

  it('falls back to upstream output summary when gate is already completed without context', () => {
    const work = makeWork();
    const gateId = asNodeId('g1');
    const completedWork: WorkState = {
      ...work,
      status: 'completed',
      nodes: {
        ...work.nodes,
        [gateId]: {
          id: gateId,
          attempt: 1,
          status: 'completed',
          stale: false,
          history: [
            {
              attempt: 1,
              turnId: null,
              runId: null,
              startedAtMs: 201,
              endedAtMs: 300,
              result: 'completed',
              cause: 'initial',
              comment: 'LGTM',
            },
          ],
        },
      },
    };
    const model = buildGateReviewModel(completedWork, completedWork.plan.nodes[1]!);

    expect(model.gateContext).toBeNull();
    expect(model.primarySummary).toBe('# 规划文档\n\n- 指标 A\n- 指标 B');
    expect(model.priorDecisions).toHaveLength(1);
    expect(model.priorDecisions[0]?.comment).toBe('LGTM');
  });
});

it('[CHAT-T05] [CHAT-T07] [CHAT-T13] [PLAN-B18] [WORK-W03] scopes a reused run to the displayed step', () => {
  function task(id: string): TurnRecord {
    return {
      turnId: asTurnId(id),
      index: 1,
      status: 'completed',
      session: 'new',
      model: 'test',
      origin: { kind: 'work', workId: asWorkId('w'), nodeId: asNodeId(id), attempt: 1 },
      permission: { mode: 'ask' },
      inputRef: { sha256: 'inline', mime: 'text/plain', size: 0 },
      startedAtMs: 1,
    };
  }
  const a = task('a');
  const reply = { ...task('reply'), origin: { kind: 'chat' as const }, index: 2 };
  const b = { ...task('b'), status: 'running' as const, index: 3 };
  const run = {
    ...initialRunState,
    status: 'awaiting_permission' as const,
    turns: [a, reply, b],
    activeTurnId: b.turnId,
    pendingPermission: {
      requestId: asRequestId('p'),
      turnId: b.turnId,
      tool: 'read',
      category: 'look' as const,
      summary: '查阅',
    },
  };
  expect(conversationAtTurn(run, a.turnId, true)).toMatchObject({
    turns: [a, reply],
    activeTurnId: null,
    pendingPermission: null,
  });
  expect(conversationAtTurn(run, a.turnId, false).turns).toEqual([a]);
  expect(conversationAtTurn(run, 'missing', true).turns).toEqual([]);
  expect(conversationAtTurn(run, b.turnId, true)).toBe(run);
  expect(conversationAtTurn(run, undefined, false)).toBe(run);
});

describe('extractGateQuickOptions', () => {
  it('extracts labeled options from confirmation section and prioritizes recommended option', () => {
    const md = [
      '# 产品规划',
      '正文说明。',
      '## 待确认方案',
      '- **方案 A**：按节点维度汇总 Token',
      '- **方案 B（推荐）**：同时统计节点与全流程有效耗时',
    ].join('\n');

    const opts = extractGateQuickOptions(md);
    expect(opts).toHaveLength(2);
    expect(opts[0]?.recommended).toBe(true);
    expect(opts[0]?.label).toContain('方案 B');
    expect(opts[0]?.label).toContain('推荐');
    expect(opts[1]?.label).toContain('方案 A');
  });

  it('offers fallback recommended chip when output mentions recommendation without labeled options', () => {
    const md = '## 结论\n建议采用单表聚合方案继续推进。';
    const opts = extractGateQuickOptions(md);
    expect(opts).toHaveLength(1);
    expect(opts[0]?.label).toBe('按推荐继续');
    expect(opts[0]?.recommended).toBe(true);
  });
});

it('[WORK-G01] [WORK-G02] [WORK-G04] never borrows previous review content or stale targets', () => {
  const work = makeWork();
  const id = asNodeId('n1'),
    gate = work.plan.nodes[1]!;
  const task = work.nodes[id]!,
    waiting = work.nodes[gate.id]!;
  if (waiting.status !== 'awaiting') throw Error();
  const model = buildGateReviewModel(
    {
      ...work,
      nodes: {
        [id]: { ...task, attempt: 2, status: 'completed', output: {} },
        [gate.id]: { ...waiting, attempt: 2, context: { form: 'plain', rejectTargets: [] } },
      },
    },
    gate,
  );
  expect(model.primarySummary).toBeNull();
  expect(model.primarySourceNode?.runId).toBeNull();
  expect(model.blackboardWrites).toEqual([]);
  expect(model.rejectTargets).toEqual([]);
  expect(model.defaultRejectTargetId).toBe('');
});

it('[WORK-W03] [CHAT-T13] [WORK-G06] binds a continued task to this turn even when the last summary was identical', () => {
  const work = makeWork();
  const id = asNodeId('n1'),
    gate = work.plan.nodes[1]!;
  const task = work.nodes[id]!;
  for (const status of ['coworking', 'stopped'] as const) {
    const model = buildGateReviewModel(
      {
        ...work,
        nodes: {
          ...work.nodes,
          [id]: {
            ...task,
            status,
            attempt: 2,
            runId: asRunId('r2'),
            turnId: asTurnId('t2'),
            startedAtMs: 301,
          },
        },
      },
      gate,
    );
    expect(model.primarySourceNode).toMatchObject({ turnId: 't2', runId: 'r2', attempt: 2 });
  }
});

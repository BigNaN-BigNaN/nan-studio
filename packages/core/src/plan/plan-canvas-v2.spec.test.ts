import type { Attachment, IdKind, IdOf, PlanNode, PlanState, WishState } from '@nan-studio/protocol';
import {
  asAgentId,
  asAgentRef,
  asLeaseId,
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asTurnId,
  asWorkspaceId,
  classifyJoinDependency,
  legacySources,
  newWish,
  type PlanNodeId,
  previewPlanRedraft,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { completedNodeDeleteScope } from './completed-node-delete.js';
import { type PlanInput, planDecider, selectLatestCompletedReply } from './decider.js';

function makeCtx(): DecideContext {
  let i = 0;
  return {
    nowMs: 10_000,
    newId: <K extends IdKind>(k: K): IdOf<K> => `${k}_${++i}` as IdOf<K>,
  };
}

function step(state: PlanState, input: PlanInput, ctx: DecideContext) {
  const res = planDecider.decide(state, input, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  let next = state;
  const effects = [];
  for (const ev of res.value) {
    next = planDecider.evolve(next, ev);
    effects.push(...planDecider.react(next, ev));
  }
  return { state: next, events: res.value, effects };
}

function createBasePlan(ctx: DecideContext): PlanState {
  return step(
    planDecider.initial,
    {
      source: 'command',
      command: {
        type: 'plan.create',
        planId: asPlanId('plan_v2'),
        scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws_1') },
        title: 'Canvas v2 Test Plan',
        goal: 'Verify Plan Canvas v2 state machine',
      },
    },
    ctx,
  ).state;
}

describe('[PLAN-P15] completed node deletion', () => {
  const ctx = makeCtx();
  const base = createBasePlan(ctx);
  const node = (title: string): PlanNode => ({
    kind: 'run',
    id: asPlanNodeId(title),
    title,
    status: 'completed',
    draft: false,
  });
  const target = node('target');
  const other = { ...node('other'), sourceRefs: { nodeIds: [target.id], materialIds: ['mat_1'] } };
  const left = node('left');
  const right = node('right');
  const join: PlanNode = { ...node('join'), kind: 'join', dependsOn: [left.id, right.id] };
  const tail = node('tail');
  const waitArm = { waitId: 'w', label: 'w', reason: 'w', status: 'fed' } as const;
  const wait: PlanNode = { ...node('wait'), kind: 'wait', waitArm, blocks: [tail.id] };
  const edge = (from: PlanNode, to: PlanNode) =>
    ({ id: asPlanEdgeId(from.id + to.id), from: from.id, to: to.id, kind: 'branch', draft: false }) as const;
  const state: PlanState = {
    ...base,
    status: 'done',
    nodes: [...base.nodes, target, other, left, right, join, wait, tail],
    waits: [waitArm],
    edges: [edge(other, target), edge(target, left), edge(target, right), edge(join, wait)],
  };
  const command = {
    type: 'plan.completed_node_delete',
    planId: state.id,
    planNodeId: target.id,
    expectedSeq: state.lastSeq,
    by: 'human',
  } as const;

  it('removes a diamond, implicit join and wait successors once, preserving upstream and soft references', () => {
    expect(completedNodeDeleteScope(state, target.id).preview).toMatchObject({
      status: 'allowed',
      downstreamCount: 5,
    });
    const result = step(state, { source: 'command', command }, ctx);
    expect(result.events).toHaveLength(1);
    expect(result.state.nodes).toEqual([...base.nodes, other]);
    expect(result.state.edges).toEqual([]);
    expect(result.state.waits).toEqual([]);
    expect(result.effects.map((e) => e.kind)).toEqual(['release_plan_locks']);
    expect(planDecider.evolve(state, result.events[0]!)).toEqual(result.state);
  });
  it('cascades through manual input wires and rechecks a running successor at confirmation', () => {
    const current: PlanState = {
      ...state,
      edges: state.edges.map((e) => (e.to === left.id ? { ...e, kind: 'input' } : e)),
    };
    expect(completedNodeDeleteScope(current, target.id).preview).toMatchObject({
      status: 'allowed',
      downstreamCount: 5,
    });
    expect(step(current, { source: 'command', command }, ctx).state.nodes).toEqual([...base.nodes, other]);
    const running: PlanState = {
      ...current,
      nodes: current.nodes.map((n) => (n.id === left.id ? { ...n, status: 'running' } : n)),
    };
    expect(completedNodeDeleteScope(running, target.id).preview.status).toBe('active');
    expect(planDecider.decide(running, { source: 'command', command }, ctx)).toMatchObject({
      ok: false,
      error: { details: { reason: 'active' } },
    });
  });
  it('rejects an external manual input into a branch successor', () => {
    const shared: PlanState = {
      ...state,
      edges: [...state.edges, { ...edge(other, left), kind: 'input' }],
    };
    expect(completedNodeDeleteScope(shared, target.id).preview.status).toBe('shared');
    expect(planDecider.decide(shared, { source: 'command', command }, ctx)).toMatchObject({
      ok: false,
      error: { details: { reason: 'shared' } },
    });
  });
  it.each(['completed', 'failed', 'cancelled', 'archived', 'superseded', 'draft'] as const)(
    'accepts %s descendants',
    (status) => {
      const current = {
        ...state,
        nodes: state.nodes.map((n) => (n.id === tail.id ? { ...n, status, draft: status === 'draft' } : n)),
      };
      expect(step(current, { source: 'command', command }, ctx).state.nodes).toEqual([...base.nodes, other]);
    },
  );
  it.each(['running', 'pending', 'waiting', 'awaiting_approval'] as const)(
    'rejects deep %s successors',
    (status) => {
      const current = { ...state, nodes: state.nodes.map((n) => (n.id === tail.id ? { ...n, status } : n)) };
      expect(planDecider.decide(current, { source: 'command', command }, ctx)).toMatchObject({
        ok: false,
        error: { details: { reason: 'active' } },
      });
    },
  );
  it('rejects concurrent edits, active merges, shared joins and ordinary shared dependencies', () => {
    const decide = (current: PlanState) => planDecider.decide(current, { source: 'command', command }, ctx);
    expect(decide({ ...state, lastSeq: state.lastSeq + 1 })).toMatchObject({
      ok: false,
      error: { code: 'STALE_VIEW' },
    });
    for (const mergeStatus of ['queued', 'merging', 'conflict', 'resolving'] as const)
      expect(
        decide({ ...state, nodes: state.nodes.map((n) => (n === tail ? { ...n, mergeStatus } : n)) }),
      ).toMatchObject({ ok: false, error: { details: { reason: 'active' } } });
    for (const shared of [
      { ...state, edges: [...state.edges, edge(other, tail)] },
      {
        ...state,
        nodes: state.nodes.map((n) => (n === join ? { ...join, dependsOn: [left.id, other.id] } : n)),
      },
    ])
      expect(decide(shared)).toMatchObject({ ok: false, error: { details: { reason: 'shared' } } });
  });
  it('deletes a leaf without touching the other branch or its outputs', () => {
    const current = { ...state, nodes: [...base.nodes, target, other], edges: [edge(other, target)] };
    expect(completedNodeDeleteScope(current, target.id).preview.downstreamCount).toBe(0);
    const result = step(current, { source: 'command', command }, ctx);
    expect(result.state.nodes).toEqual([...base.nodes, other]);
    expect(result.state.edges).toEqual([]);
    expect(result.effects.map((effect) => effect.kind)).toEqual(['release_plan_locks']);
  });

  it('rejects reachable dependency cycles without deleting upstream nodes', () => {
    const upstream = node('upstream');
    const middle = node('middle');
    const draftWait: PlanNode = {
      ...node('wait_back'),
      kind: 'wait',
      status: 'draft',
      draft: true,
      waitArm,
      blocks: [upstream.id],
    };
    const cycle: PlanState = {
      ...base,
      status: 'done',
      nodes: [...base.nodes, upstream, middle, draftWait],
      waits: [],
      edges: [edge(upstream, middle), edge(middle, draftWait)],
    };
    const deleteMiddle = { ...command, planNodeId: middle.id, expectedSeq: cycle.lastSeq };
    const previewResult = completedNodeDeleteScope(cycle, middle.id);
    expect(previewResult.preview).toMatchObject({
      status: 'ineligible',
      downstreamCount: 0,
      message: '检测到依赖环，无法安全确定删除范围',
    });
    expect(previewResult.cascadeRemovedIds).toEqual([]);
    const beforeNodes = cycle.nodes;
    const beforeEdges = cycle.edges;
    const decision = planDecider.decide(cycle, { source: 'command', command: deleteMiddle }, ctx);
    expect(decision).toMatchObject({
      ok: false,
      error: { code: 'INVALID_STATE_TRANSITION', details: { reason: 'ineligible' } },
    });
    expect(cycle.nodes).toBe(beforeNodes);
    expect(cycle.edges).toBe(beforeEdges);

    // Downstream cycle not involving target and self-loop are also rejected.
    const x = node('cycle_x');
    const y = node('cycle_y');
    const downstreamCycle: PlanState = {
      ...base,
      status: 'done',
      nodes: [...base.nodes, middle, x, y],
      edges: [edge(middle, x), edge(x, y), edge(y, x)],
    };
    expect(completedNodeDeleteScope(downstreamCycle, middle.id).preview.status).toBe('ineligible');
    const selfLoop: PlanState = {
      ...base,
      status: 'done',
      nodes: [...base.nodes, middle],
      edges: [edge(middle, middle)],
    };
    expect(completedNodeDeleteScope(selfLoop, middle.id).preview.status).toBe('ineligible');

    // Unrelated cycle does not block deleting an independent leaf.
    const unrelatedCycle: PlanState = {
      ...base,
      status: 'done',
      nodes: [...base.nodes, middle, x, y],
      edges: [edge(x, y), edge(y, x)],
    };
    expect(completedNodeDeleteScope(unrelatedCycle, middle.id).preview).toMatchObject({
      status: 'allowed',
      downstreamCount: 0,
    });
  });

  it('requires a completed non-root target and explicit human confirmation', () => {
    for (const n of [
      { ...target, kind: 'root' as const },
      ...(['draft', 'pending', 'running', 'failed', 'cancelled', 'archived', 'superseded'] as const).map(
        (status) => ({ ...target, status }),
      ),
    ]) {
      const current = { ...state, nodes: [n] };
      expect(completedNodeDeleteScope(current, n.id).preview.status).toBe('ineligible');
    }
    expect(
      planDecider.decide(
        state,
        { source: 'command', command: { ...command, by: 'assistant' } as unknown as typeof command },
        ctx,
      ).ok,
    ).toBe(false);
  });

  it('[WISH-B19] allows deleting resting paused or stopped wish nodes and blocks active wish runs', () => {
    const makeWell = (phase: WishState['phase'], tasks: WishState['tasks'] = []): WishState => ({
      rev: 2,
      phase,
      rounds: 1,
      limit: 10,
      budgetMs: 600_000,
      usedMs: 1000,
      since: phase === 'thinking' || phase === 'waiting' || phase === 'pausing' ? 1000 : null,
      captain: asRunId('cap_1'),
      turn: 1,
      retries: 0,
      reason: '',
      queue: [],
      timeline: [],
      tasks,
      notes: [],
      summary: phase,
      files: [],
      context: '测试愿望',
    });
    const makeWishNode = (phase: WishState['phase'], tasks: WishState['tasks'] = []): PlanNode => ({
      kind: 'run',
      id: target.id,
      title: '许愿节点',
      status: phase === 'stopped' ? 'cancelled' : phase === 'paused' ? 'waiting' : 'running',
      draft: false,
      wish: newWish('dev'),
      well: makeWell(phase, tasks),
    });

    for (const phase of ['paused', 'stopped'] as const) {
      const wishNode = makeWishNode(phase);
      const current: PlanState = {
        ...base,
        status: 'active',
        nodes: [...base.nodes, wishNode, other, left],
        edges: [edge(other, wishNode), edge(wishNode, left)],
      };
      expect(completedNodeDeleteScope(current, wishNode.id).preview).toMatchObject({
        status: 'allowed',
        downstreamCount: 1,
      });
      const removed = step(
        current,
        { source: 'command', command: { ...command, expectedSeq: current.lastSeq } },
        ctx,
      );
      expect(removed.state.nodes).toEqual([...base.nodes, other]);
      expect(removed.state.edges).toEqual([]);
    }

    for (const phase of ['thinking', 'waiting', 'pausing'] as const) {
      const activeWish = makeWishNode(phase);
      const current: PlanState = { ...base, status: 'active', nodes: [...base.nodes, activeWish] };
      expect(completedNodeDeleteScope(current, activeWish.id).preview.status).toBe('ineligible');
    }

    const pausedWithRunningTask = makeWishNode('paused', [
      {
        key: 's1',
        resource: 'r1',
        label: '任务',
        turn: 1,
        status: 'running',
        instruction: '运行中',
        due: 99_999,
      },
    ]);
    expect(
      completedNodeDeleteScope(
        { ...base, status: 'active', nodes: [...base.nodes, pausedWithRunningTask] },
        pausedWithRunningTask.id,
      ).preview.status,
    ).toBe('active');
    expect(
      completedNodeDeleteScope(
        { ...base, status: 'active', nodes: [...base.nodes, makeWishNode('stopped')] },
        target.id,
        [target.id],
      ).preview.status,
    ).toBe('active');
  });
});

describe('planDecider Canvas v2 interactions', () => {
  it('[PLAN-C11] selects only completed nonblank turns and starts an image-only plan', () => {
    const a = { turnId: asTurnId('a'), status: 'completed', summary: '完整回复' } as const;
    for (const status of ['running', 'failed', 'aborted', 'completed'] as const) {
      const b = { turnId: asTurnId('b'), status, summary: status === 'completed' ? '   ' : '片段' };
      expect(selectLatestCompletedReply([b])).toBeUndefined();
      expect(selectLatestCompletedReply([a, b])?.turnId).toBe(a.turnId);
    }
    expect(selectLatestCompletedReply([a, { ...a, turnId: asTurnId('c') }])?.turnId).toBe('c');
    const ctx = makeCtx();
    const state = createBasePlan(ctx);
    const command = {
      type: 'plan.branch_add',
      planId: state.id,
      kind: 'planner',
      title: '规划',
      plannerInput: { kind: 'manual', supplement: '  ' },
    } as const;
    expect(planDecider.decide(state, { source: 'command', command }, ctx).ok).toBe(false);
    const manual = step(
      state,
      { source: 'command', command: { ...command, plannerInput: { kind: 'manual', supplement: '执行' } } },
      ctx,
    );
    expect(manual.effects).toEqual([expect.objectContaining({ kind: 'run_planner', prompt: '执行' })]);
    const images: Attachment[] = [{ blob: { sha256: 'pic', size: 12, mime: 'image/png' } }];
    const result = step(state, { source: 'command', command: { ...command, images } }, ctx);
    expect(result.effects).toEqual([expect.objectContaining({ kind: 'run_planner', images })]);
  });

  it('[PLAN-A09] preserves drafts on non-task results, protects required ancestors and ignores late results', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx);
    const initial = step(
      base,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: base.id, kind: 'planner', title: '规划', goal: '规划' },
      },
      ctx,
    ).state;
    const anchorNodeId = initial.nodes[0]!.id;
    const task = { kind: 'propose_branch', nodeKind: 'run', title: '任务', goal: '任务' } as const;
    const propose = (state: PlanState, steps: import('@nan-studio/protocol').PlanProposal['steps']) =>
      step(
        state,
        {
          source: 'signal',
          signal: { type: 'planner.proposed', anchorNodeId, proposal: { summary: '规划', steps } },
        },
        ctx,
      ).state;
    const old = propose(initial, [
      { ...task, tempId: 'a' },
      { ...task, tempId: 'b' },
      { kind: 'propose_join', title: '汇合', dependsOn: [asPlanNodeId('a'), asPlanNodeId('b')] },
      task,
    ]);
    expect(old.nodes).toHaveLength(5);
    for (const steps of [
      [{ kind: 'reply', markdown: '讨论' }],
      [{ kind: 'request_human', prompt: '请确认' }],
      [{ kind: 'draft_materials', items: [{ title: '素材', text: '正文' }] }],
      [task, { ...task, parentNodeId: asPlanNodeId('missing') }],
    ] as const) {
      const next = propose(old, steps);
      expect(next.edges).toEqual(old.edges);
      expect(next.nodes.filter((n) => n.draft)).toEqual(old.nodes.filter((n) => n.draft));
    }
    const chat = step(
      old,
      { source: 'command', command: { type: 'assistant.chat', planId: old.id, anchorNodeId, text: '调整' } },
      ctx,
    );
    const requestSeq = Object.values(chat.state.assistantRequests!)[0]!.requestSeq;
    const stopping = step(
      chat.state,
      { source: 'command', command: { type: 'assistant.abort', planId: old.id, anchorNodeId, requestSeq } },
      ctx,
    );
    const stopped = step(
      stopping.state,
      { source: 'signal', signal: { type: 'planner.aborted', anchorNodeId, requestSeq } },
      ctx,
    );
    const late = step(
      stopped.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId,
          requestSeq,
          proposal: { summary: '迟到', steps: [task] },
        },
      },
      ctx,
    );
    expect(late.events).toEqual([]);
    expect(late.state.edges).toEqual(old.edges);
    expect(late.state.nodes.filter((n) => n.draft)).toEqual(old.nodes.filter((n) => n.draft));

    const join = old.nodes.find((n) => n.kind === 'join')!;
    const other = step(
      old,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: old.id, kind: 'planner', title: '其他' },
      },
      ctx,
    ).state;
    const foreign = step(
      other,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: other.nodes.at(-1)!.id,
          proposal: { summary: '其他', steps: [task] },
        },
      },
      ctx,
    ).state;
    const chained = propose(foreign, [
      { ...task, tempId: 'parent' },
      { ...task, parentNodeId: asPlanNodeId('parent') },
      task,
    ]);
    const [parent, blocked, unrelated] = chained.nodes.slice(-3);
    const withWait = step(
      chained,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: old.id,
          kind: 'wait',
          title: '独立等待',
          draft: false,
          detached: true,
          blocks: [blocked!.id],
        },
      },
      ctx,
    ).state;
    const wait = withWait.nodes.at(-1)!;
    const protectedPlan = propose(withWait, [{ ...task, title: '保留等待目标' }]);
    expect(protectedPlan.nodes).toContainEqual(wait);
    expect(protectedPlan.nodes).toContainEqual(blocked);
    expect(protectedPlan.nodes).toContainEqual(parent);
    expect(protectedPlan.nodes).not.toContainEqual(unrelated);
    expect(protectedPlan.edges).toContainEqual(
      expect.objectContaining({ from: parent!.id, to: blocked!.id }),
    );
    expect(protectedPlan.edges).toContainEqual(
      expect.objectContaining({ from: anchorNodeId, to: parent!.id }),
    );

    const mixed = {
      ...foreign,
      nodes: foreign.nodes.map((n) =>
        n.id === join.id ? { ...n, draft: false, status: 'pending' as const } : n,
      ),
    };
    const next = propose(mixed, [{ ...task, title: '新版' }]);
    expect(next.nodes).toContainEqual(mixed.nodes.at(-1));
    expect(next.nodes).toContainEqual(mixed.nodes.find((n) => n.id === join.id));
    expect(next.nodes.some((n) => n.id === old.nodes.at(-1)!.id)).toBe(false);
    for (const edge of mixed.edges.filter((e) => e.to !== old.nodes.at(-1)!.id))
      expect(next.edges).toContainEqual(edge);
    expect(next.timeline.slice(0, mixed.timeline.length)).toEqual(mixed.timeline);
  });

  it.each(['resolving', 'resolved'] as const)(
    '[GIT-R01] projects historical %s joins as conflicts',
    (legacy) => {
      const id = asPlanNodeId('legacy');
      const node = {
        kind: 'branch_merge',
        title: '合回',
        id,
        status: 'failed',
        draft: false,
        mergeStatus: legacy,
      } as const;
      expect(classifyJoinDependency(node, id)).toMatchObject({
        mergeStatus: 'conflict',
        ready: false,
        statusLabel: '合入冲突',
        blockReason: 'conflict',
      });
    },
  );
  it('[PLAN-P01] [PLAN-P10] creates empty plans, claims handoffs and replaces independent starts without dangling edges', () => {
    const ctx = makeCtx();
    const empty = createBasePlan(ctx);
    expect(empty.lastSeq).toBe(1);
    expect(empty.nodes).toEqual([]);
    expect(empty.edges).toEqual([]);
    const invalid = planDecider.decide(
      empty,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: empty.id,
          parentNodeId: asPlanNodeId('missing'),
          kind: 'work',
          title: 'Orphan',
        },
      },
      ctx,
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: 'PLAN_NODE_NOT_FOUND' } });
    const claim = { type: 'plan.claim_handoff', runId: asRunId('chat'), planId: empty.id } as const;
    for (const state of [planDecider.initial, empty]) {
      const claimed = step(state, { source: 'command', command: claim }, ctx);
      expect(claimed.state.nodes.map((n) => n.kind)).toEqual(['work']);
      expect(claimed.state.edges).toEqual([]);
      expect(claimed.events.at(-1)?.payload).not.toHaveProperty('edgeId');
    }
    const work = step(
      empty,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: empty.id, kind: 'work', title: 'A', draft: true },
      },
      ctx,
    ).state;
    const fork = step(
      work,
      {
        source: 'command',
        command: {
          type: 'plan.branch_fork_alternative',
          planId: empty.id,
          targetNodeId: work.nodes[0]!.id,
          title: 'B',
        },
      },
      ctx,
    );
    expect(fork.state.nodes.some((n) => n.title === 'B')).toBe(true);
    expect(fork.state.edges).toEqual([]);
    expect(fork.events.find((e) => e.type === 'plan.branch_forked')?.payload).not.toHaveProperty('newEdge');
  });

  it('[PLAN-P10] [PLAN-C01] creates kind:run chat node, emits spawn_run, syncs turns/summary, and cascades downstream', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx);
    const sampleImg: Attachment = {
      blob: { sha256: 'abc123', size: 12, mime: 'image/png' },
      name: 'ui.png',
    };

    const addRun = step(
      base,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          kind: 'run',
          title: '实现登录',
          goal: '参考附件实现登录',
          agentId: asAgentId('developer'),
          images: [sampleImg],
          draft: false,
        },
      },
      ctx,
    );
    const runNode = addRun.state.nodes.find((n) => n.kind === 'run') as Extract<PlanNode, { kind: 'run' }>;
    expect(runNode).toBeTruthy();
    expect(runNode.status).toBe('pending');
    expect(runNode.initialImages).toEqual([sampleImg]);
    expect(addRun.effects).toEqual([
      expect.objectContaining({
        kind: 'spawn_run',
        planNodeId: runNode.id,
        agentId: 'developer',
        images: [sampleImg],
      }),
    ]);

    const addChild = step(
      addRun.state,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          parentNodeId: runNode.id,
          kind: 'run',
          title: '编写单测',
          goal: '基于上游输出补单测',
          agentId: asAgentId('developer'),
          draft: false,
        },
      },
      ctx,
    );
    const childRun = addChild.state.nodes.find((n) => n.id !== runNode.id && n.kind === 'run')!;
    expect(childRun.status).toBe('pending');
    expect(addChild.effects.some((e) => e.kind === 'spawn_run' && e.planNodeId === childRun.id)).toBe(false);

    const synced = step(
      addChild.state,
      {
        source: 'signal',
        signal: {
          type: 'run.linked_status',
          planNodeId: runNode.id,
          runId: asRunId('run_1'),
          nodeStatus: 'completed',
          turnCount: 2,
          deliverySummary: '登录接口已完成并提交',
        },
      },
      ctx,
    );
    const updatedRun = synced.state.nodes.find((n) => n.id === runNode.id) as Extract<
      PlanNode,
      { kind: 'run' }
    >;
    expect(updatedRun.runId).toBe('run_1');
    expect(updatedRun.turnCount).toBe(2);
    expect(updatedRun.deliverySummary).toBe('登录接口已完成并提交');
    expect(updatedRun.status).toBe('completed');
    expect(synced.effects.some((e) => e.kind === 'spawn_run' && e.planNodeId === childRun.id)).toBe(true);
  });

  it('[PLAN-C02] [PLAN-P12] keeps a proposal with explicit main merge in draft even with autoRun', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx);

    const addPlanner = step(
      { ...base, branchAssist: 'auto', joinAssist: 'auto' },
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          kind: 'planner',
          title: '规划任务',
          goal: '拆解后续开发任务',
          draft: false,
        },
      },
      ctx,
    );
    const plannerNode = addPlanner.state.nodes.find((n) => n.kind === 'planner')!;
    expect(plannerNode).toBeTruthy();
    expect(plannerNode.status).toBe('running');
    expect(addPlanner.effects).toEqual([
      expect.objectContaining({
        kind: 'run_planner',
        planId: base.id,
        anchorNodeId: plannerNode.id,
        prompt: '拆解后续开发任务',
      }),
    ]);

    const proposed = step(
      addPlanner.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          proposal: {
            summary: '规划拆分与分支合回',
            steps: [
              {
                kind: 'propose_branch_fork',
                tempId: 'f1',
                title: '拉出 feat/auth',
                branchName: 'feat/auth',
              },
              {
                kind: 'propose_branch',
                tempId: 'b1',
                title: '实现认证',
                goal: '编码认证模块',
                nodeKind: 'run',
                parentNodeId: asPlanNodeId('f1'),
              },
              {
                kind: 'propose_branch_merge',
                tempId: 'm1',
                title: '合回 main',
                dependsOn: [asPlanNodeId('b1')],
                targetBranch: 'main',
              },
            ],
          },
        },
      },
      ctx,
    );

    const forkNode = proposed.state.nodes.find((n) => n.kind === 'branch_fork');
    const runNode = proposed.state.nodes.find((n) => n.kind === 'run');
    const mergeNode = proposed.state.nodes.find((n) => n.kind === 'branch_merge');
    expect(forkNode?.draft).toBe(true);
    expect(runNode?.draft).toBe(true);
    expect(mergeNode?.draft).toBe(true);
    expect(proposed.effects).toHaveLength(0);

    // Failed proposal marks planner node failed, and retrying via assistant.chat resets it to running
    const failedPlanner = step(
      { ...base, branchAssist: 'propose' },
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          detached: true,
          kind: 'planner',
          title: '独立规划任务',
          goal: '拆解独立需求',
          draft: false,
        },
      },
      ctx,
    );
    const detachedPlanner = failedPlanner.state.nodes.find((n) => n.kind === 'planner')!;
    const withChild = step(
      failedPlanner.state,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          kind: 'run',
          planId: base.id,
          title: '依赖规划结果',
          parentNodeId: detachedPlanner.id,
          goal: '接续',
          draft: false,
        },
      },
      ctx,
    );
    const afterFail = step(
      withChild.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: detachedPlanner.id,
          proposal: {
            summary: '规划生成失败',
            validationError: '第1步（dependsOn）：缺少依赖',
            validationIssues: [{ stepIndex: 0, field: 'dependsOn', reason: '缺少依赖' }],
            steps: [{ kind: 'reply', markdown: '规划失败，未创建任何节点。第1步（dependsOn）：缺少依赖' }],
          },
        },
      },
      ctx,
    );
    const retryCommand = {
      type: 'plan.node_retry',
      planId: base.id,
      planNodeId: detachedPlanner.id,
      seenSeq: afterFail.state.lastSeq,
    } as const;
    // [PLAN-B07] A revised instruction takes effect atomically on retry.
    const revised = step(
      afterFail.state,
      { source: 'command', command: { ...retryCommand, plannerPrompt: '按修订目标重新规划' } },
      ctx,
    );
    expect(revised.effects).toMatchObject([{ kind: 'run_planner', prompt: '按修订目标重新规划' }]);
    const retryResult = step(afterFail.state, { source: 'command', command: retryCommand }, ctx);
    const restarted = retryResult.state.nodes.find((n) => n.id === detachedPlanner.id)!;
    expect(restarted.status).toBe('running');
    expect(restarted.dispatchKey).toBeTruthy();
    expect(restarted.failedAttempts).toHaveLength(1);
    expect(retryResult.effects).toMatchObject([
      { kind: 'run_planner', anchorNodeId: detachedPlanner.id, prompt: detachedPlanner.goal },
    ]);
    expect(planDecider.decide(retryResult.state, { source: 'command', command: retryCommand }, ctx).ok).toBe(
      false,
    );
    const success = step(
      retryResult.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          requestSeq: retryResult.state.lastSeq,
          anchorNodeId: detachedPlanner.id,
          proposal: { summary: '完成', steps: [{ kind: 'reply', markdown: '完成' }] },
        },
      },
      ctx,
    );
    expect(success.effects.filter((e) => e.kind === 'spawn_run')).toHaveLength(1);
    expect(success.state.nodes.find((n) => n.id === detachedPlanner.id)?.status).toBe('completed');
    const syncedFailed = afterFail.state.nodes.find((n) => n.id === detachedPlanner.id)!;
    expect(syncedFailed.status).toBe('failed');
    expect(syncedFailed.deliverySummary).toBe('第1步（dependsOn）：缺少依赖');
    expect(afterFail.state.timeline.some((e) => e.kind === 'decision')).toBe(false);

    const retried = step(
      afterFail.state,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: base.id,
          anchorNodeId: detachedPlanner.id,
          intent: 'task',
          text: '拆解独立需求',
        },
      },
      ctx,
    );
    const syncedRunning = retried.state.nodes.find((n) => n.id === detachedPlanner.id)!;
    expect(syncedRunning.status).toBe('running');
    expect(syncedRunning.deliverySummary).toBeUndefined();
    expect(retried.effects).toEqual([
      expect.objectContaining({
        kind: 'run_planner',
        planId: base.id,
        anchorNodeId: detachedPlanner.id,
        prompt: '拆解独立需求',
      }),
    ]);
  });

  it('[PLAN-C03] supports detached rootless nodes and persists sourceRefs', () => {
    const ctx = makeCtx();
    const empty = createBasePlan(ctx);
    const base = step(
      empty,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: empty.id, kind: 'work', title: 'Source', draft: true },
      },
      ctx,
    ).state;
    const sourceId = base.nodes[0]!.id;

    const addDetached = step(
      base,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          detached: true,
          kind: 'run',
          title: '独立汇总节点',
          goal: '汇总多节点与素材',
          agentId: asAgentId('developer'),
          sourceRefs: { nodeIds: [sourceId], materialIds: ['mat_1'] },
          draft: false,
        },
      },
      ctx,
    );
    const detached = addDetached.state.nodes.find((n) => n.kind === 'run')!;
    expect(detached.status).toBe('pending');
    expect(detached.sourceRefs).toEqual({ explicit: true, nodeIds: [sourceId], materialIds: ['mat_1'] });
    expect(addDetached.state.edges.filter((e) => e.to === detached.id)).toHaveLength(0);
    expect(addDetached.effects).toEqual([
      expect.objectContaining({
        kind: 'spawn_run',
        planNodeId: detached.id,
      }),
    ]);
  });

  function wiringFixture() {
    const ctx = makeCtx();
    let state = createBasePlan(ctx);
    for (const title of ['A', 'B', 'C']) {
      state = step(
        state,
        {
          source: 'command',
          command: {
            type: 'plan.branch_add',
            planId: state.id,
            kind: 'run',
            title,
            draft: true,
            detached: true,
          },
        },
        ctx,
      ).state;
    }
    const [a, b, c] = state.nodes.filter((n) => n.kind === 'run').map((n) => n.id);
    const add = {
      source: 'command',
      command: { type: 'plan.edge_add', planId: state.id, fromNodeId: a!, toNodeId: c! },
    } as const;
    const edge = { id: asPlanEdgeId('existing'), from: b!, to: c!, kind: 'branch', draft: false } as const;
    const remove = {
      source: 'command',
      command: { type: 'plan.edge_remove', planId: state.id, edgeId: edge.id },
    } as const;
    return { ctx, state: { ...state, edges: [edge] }, add, remove, edge };
  }

  it('[PLAN-C12] waits for a manually wired merge before dispatching a confirmed release once', () => {
    const { ctx, state, add, edge } = wiringFixture();
    const merge = add.command.fromNodeId;
    const release = edge.to;
    const wired = step(
      {
        ...state,
        nodes: [
          { id: edge.from, kind: 'planner', title: '发布规划', status: 'completed', draft: false },
          { id: merge, kind: 'branch_merge', title: '合回分支', status: 'running', draft: false },
          {
            id: release,
            kind: 'work',
            sourceRefs: { explicit: true, nodeIds: [], materialIds: [] },
            title: '发布',
            folded: false,
            status: 'draft',
            draft: true,
          },
        ],
      },
      add,
      ctx,
    );
    const confirmed = step(
      wired.state,
      {
        source: 'command',
        command: { type: 'plan.branch_confirm', planId: state.id, planNodeIds: [release] },
      },
      ctx,
    );
    expect(confirmed.effects).toEqual([]);
    expect(confirmed.state.nodes.find((n) => n.id === release)).toMatchObject({
      draft: false,
      status: 'pending',
    });
    const sync = (nodeStatus: 'failed' | 'completed') =>
      ({ source: 'signal', signal: { type: 'branch_merge.synced', planNodeId: merge, nodeStatus } }) as const;
    expect(step(confirmed.state, sync('failed'), ctx).effects).toEqual([]);
    const completed = step(confirmed.state, sync('completed'), ctx);
    expect(completed.effects).toMatchObject([{ kind: 'spawn_work', planNodeId: release }]);
    expect(step(completed.state, sync('completed'), ctx).effects).toEqual([]);
  });

  it.each([
    'draft',
    'pending',
    'failed',
    'cancelled',
    'running',
    'completed',
    'waiting',
    'awaiting_approval',
    'archived',
    'superseded',
  ] as const)('[PLAN-C12] guards both incoming edits for %s independently of the source', (status) => {
    const { ctx, state, add, remove, edge } = wiringFixture();
    const before: PlanState = {
      ...state,
      nodes: state.nodes.map((n) =>
        n.id === edge.to
          ? { ...n, status, draft: status === 'draft' }
          : { ...n, status: 'completed', draft: false },
      ),
    };
    for (const input of [add, remove]) {
      if (!['draft', 'pending', 'failed', 'cancelled'].includes(status)) {
        expect(planDecider.decide(before, input, ctx)).toMatchObject({
          ok: false,
          error: { code: 'INVALID_STATE_TRANSITION' },
        });
        continue;
      }
      const result = step(before, input, ctx);
      expect(result.effects).toEqual([]);
      expect(result.state.nodes.find((n) => n.id === edge.to)).toMatchObject({
        status: status === 'pending' ? 'draft' : status,
        draft: status === 'draft' || status === 'pending',
      });
      expect(result.state.nodes.filter((n) => n.id !== edge.to)).toEqual(
        before.nodes.filter((n) => n.id !== edge.to),
      );
      expect(result.state.edges.map((e) => e.from)).toEqual(
        input === add ? [edge.from, add.command.fromNodeId] : [],
      );
      expect(step(result.state, input, ctx).events).toEqual([]);
      if (status === 'pending') {
        const legacy = planDecider.evolve(before, result.events[0]!);
        expect(legacy.nodes.find((n) => n.id === edge.to)?.status).toBe('pending');
        expect(planDecider.evolve(legacy, result.events[1]!)).toEqual(result.state);
      }
    }
  });

  it('[PLAN-C12] preserves confirmation on duplicate input and protects root and downstream nodes', () => {
    const { ctx, state, add, edge } = wiringFixture();
    const root: PlanNode = {
      id: asPlanNodeId('legacy_root'),
      title: 'Root',
      kind: 'root',
      status: 'draft',
      draft: true,
    };
    const pending: PlanState = {
      ...state,
      nodes: [
        root,
        ...state.nodes.map((n) =>
          n.kind === 'run' ? { ...n, draft: false, status: 'pending' as const } : n,
        ),
      ],
      edges: [edge, { ...edge, id: asPlanEdgeId('downstream'), from: edge.to, to: add.command.fromNodeId }],
    };
    const connect = (toNodeId: PlanNode['id']) => ({
      ...add,
      command: { ...add.command, fromNodeId: edge.from, toNodeId, kind: 'input' as const },
    });
    expect(step(pending, connect(edge.to), ctx).events).toEqual([]);
    expect(
      step(pending, { ...connect(edge.to), command: { ...connect(edge.to).command, kind: 'branch' } }, ctx)
        .events,
    ).toEqual([]);
    const patch = {
      source: 'command',
      command: { type: 'plan.branch_patch', planId: state.id, planNodeId: edge.to, parentNodeId: edge.from },
    } as const;
    expect(step(pending, patch, ctx).events).toEqual([]);
    const renamed = step(pending, { ...patch, command: { ...patch.command, title: 'Changed' } }, ctx).state;
    expect(renamed.edges).toEqual(pending.edges);
    expect(renamed.nodes.find((n) => n.id === edge.to)).toMatchObject({
      title: 'Changed',
      status: 'pending',
    });
    expect(planDecider.decide(pending, connect(root.id), ctx).ok).toBe(false);
    const detached = step(
      pending,
      { source: 'command', command: { type: 'plan.edge_remove', planId: state.id, edgeId: edge.id } },
      ctx,
    );
    expect(detached.state.edges).toEqual(pending.edges.slice(1));
    expect(detached.state.nodes.find((n) => n.id === add.command.fromNodeId)?.status).toBe('pending');
  });

  it.each(['running', 'completed', 'waiting', 'awaiting_approval', 'archived', 'superseded'] as const)(
    '[PLAN-C12] rejects reparenting a %s target',
    (status) => {
      const { ctx, state, edge, add } = wiringFixture();
      const locked: PlanState = {
        ...state,
        nodes: state.nodes.map((n) => (n.id === edge.to ? { ...n, status, draft: false } : n)),
      };
      const patch = {
        source: 'command',
        command: {
          type: 'plan.branch_patch',
          planId: state.id,
          planNodeId: edge.to,
          parentNodeId: add.command.fromNodeId,
        },
      } as const;
      expect(planDecider.decide(locked, patch, ctx)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_STATE_TRANSITION' },
      });
    },
  );

  it('[PLAN-C12] keeps join dependencies and edge identities in sync without dispatch', () => {
    const { ctx, state, add, edge } = wiringFixture();
    const joined = step(
      state,
      {
        source: 'command',
        command: { type: 'plan.join_add', planId: state.id, title: 'J', dependsOn: [edge.from] },
      },
      ctx,
    ).state;
    const join = joined.nodes.find((n) => n.kind === 'join')!;
    const original = joined.edges.find((e) => e.to === join.id)!;
    const connect = { ...add, command: { ...add.command, toNodeId: join.id } };
    const result = step(joined, connect, ctx);
    expect(result.effects).toEqual([]);
    expect(result.state.nodes.find((n) => n.id === join.id)).toMatchObject({
      status: 'draft',
      dependsOn: [edge.from, add.command.fromNodeId],
    });
    expect(result.state.edges).toContainEqual({ ...original, draft: true });
    const remove = {
      source: 'command',
      command: { type: 'plan.edge_remove', planId: state.id, edgeId: original.id },
    } as const;
    const detached = step(joined, remove, ctx);
    expect(detached.effects).toEqual([]);
    expect(detached.state.nodes.find((n) => n.id === join.id)).toMatchObject({
      status: 'draft',
      dependsOn: [],
    });
    expect(detached.state.edges).toEqual(state.edges);
    const clear = {
      source: 'command',
      command: { type: 'plan.join_patch', planId: state.id, planNodeId: join.id, dependsOn: [] },
    } as const;
    const cleared = step(joined, clear, ctx);
    expect(cleared.effects).toEqual([]);
    expect(cleared.state.edges).toEqual(detached.state.edges);
    expect(cleared.state.nodes).toEqual(detached.state.nodes);
    expect(step(detached.state, clear, ctx).state.nodes).toEqual(detached.state.nodes);
    const running: PlanState = {
      ...joined,
      nodes: joined.nodes.map((n) => (n.id === join.id ? { ...n, status: 'running' } : n)),
    };
    expect(planDecider.decide(running, connect, ctx).ok).toBe(false);
    expect(planDecider.decide(running, remove, ctx).ok).toBe(false);
    expect(planDecider.decide(running, clear, ctx).ok).toBe(false);
    const patch = {
      source: 'command',
      command: {
        type: 'plan.join_patch',
        planId: state.id,
        planNodeId: join.id,
        dependsOn: [edge.from, add.command.fromNodeId],
      },
    } as const;
    expect(planDecider.decide(running, patch, ctx).ok).toBe(false);
    const downstream = step(joined, { ...add, command: { ...add.command, fromNodeId: join.id } }, ctx).state;
    expect(
      planDecider.decide(downstream, { ...patch, command: { ...patch.command, dependsOn: [edge.to] } }, ctx),
    ).toMatchObject({
      ok: false,
      error: { code: 'INVALID_STATE_TRANSITION' },
    });
  });

  it('[PLAN-C04] allows multi-parent pin connections via plan.edge_add, rejects self-loops/cycles, and removes edges', () => {
    const ctx = makeCtx();
    let s = createBasePlan(ctx);

    const addA = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'run',
          title: 'A',
          draft: true,
        },
      },
      ctx,
    );
    s = addA.state;
    const nodeA = s.nodes.find((n) => n.title === 'A')!.id;

    const addB = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'run',
          title: 'B',
          draft: true,
        },
      },
      ctx,
    );
    s = addB.state;
    const nodeB = s.nodes.find((n) => n.title === 'B')!.id;

    const addC = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: nodeA,
          kind: 'run',
          title: 'C',
          draft: true,
        },
      },
      ctx,
    );
    s = addC.state;
    const nodeC = s.nodes.find((n) => n.title === 'C')!.id;

    // Connect second parent B -> C without overwriting A -> C
    const addEdge = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.edge_add', planId: s.id, fromNodeId: nodeB, toNodeId: nodeC },
      },
      ctx,
    );
    s = addEdge.state;
    const incomingToC = s.edges.filter((e) => e.to === nodeC);
    expect(incomingToC.map((e) => e.from).sort()).toEqual([nodeA, nodeB].sort());

    // Self-loop rejected
    const selfRes = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'plan.edge_add', planId: s.id, fromNodeId: nodeC, toNodeId: nodeC },
      },
      ctx,
    );
    expect(selfRes.ok).toBe(false);
    if (!selfRes.ok) expect(selfRes.error.code).toBe('INVALID_STATE_TRANSITION');

    // Cycle C -> A rejected
    const cycleRes = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'plan.edge_add', planId: s.id, fromNodeId: nodeC, toNodeId: nodeA },
      },
      ctx,
    );
    expect(cycleRes.ok).toBe(false);
    if (!cycleRes.ok) expect(cycleRes.error.code).toBe('INVALID_STATE_TRANSITION');

    // Remove B -> C cleanly
    const edgeBC = incomingToC.find((e) => e.from === nodeB)!;
    const rmRes = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.edge_remove', planId: s.id, edgeId: edgeBC.id },
      },
      ctx,
    );
    expect(rmRes.state.edges.filter((e) => e.to === nodeC).map((e) => e.from)).toEqual([nodeA]);
  });

  it('[PLAN-C05] handles branch_fork and branch_merge automatic landing on main and child branches', () => {
    const ctx = makeCtx();
    let s = createBasePlan(ctx);

    const addFork = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'branch_fork',
          title: '拉出 feat/a',
          branchName: 'feat/a',
          baseBranch: 'main',
          draft: false,
        },
      },
      ctx,
    );
    s = addFork.state;
    const forkNode = s.nodes.find((n) => n.kind === 'branch_fork')!;
    expect(addFork.effects).toEqual([
      expect.objectContaining({
        kind: 'execute_branch_fork',
        planNodeId: forkNode.id,
        branchName: 'feat/a',
        baseBranch: 'main',
      }),
    ]);

    // [GIT-M02] Bulk draft confirmation cannot retry a failed fork.
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'branch_fork.synced',
          planNodeId: forkNode.id,
          nodeStatus: 'failed',
          leaseId: asLeaseId('failed'),
          errorMessage: '基线存在未提交改动',
        },
      },
      ctx,
    ).state;
    expect(
      step(s, { source: 'command', command: { type: 'plan.branch_confirm', planId: s.id } }, ctx).effects,
    ).toEqual([]);
    const retry = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.node_retry', planId: s.id, planNodeId: forkNode.id, seenSeq: s.lastSeq },
      },
      ctx,
    );
    expect(retry.effects).toMatchObject([{ kind: 'execute_branch_fork', planNodeId: forkNode.id }]);
    expect(retry.state.nodes.find((n) => n.id === forkNode.id)?.failedAttempts).toHaveLength(1);
    s = retry.state;
    const forkSynced = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'branch_fork.synced',
          planNodeId: forkNode.id,
          nodeStatus: 'completed',
          leaseId: asLeaseId('lease_a'),
          branchName: 'feat/a',
          baseBranch: 'main',
          effectiveCwd: '/repo/.worktrees/lease_a',
        },
      },
      ctx,
    );
    s = forkSynced.state;
    const updatedFork = s.nodes.find((n) => n.id === forkNode.id) as Extract<
      PlanNode,
      { kind: 'branch_fork' }
    >;
    expect(updatedFork.leaseId).toBe('lease_a');
    expect(updatedFork.effectiveCwd).toBe('/repo/.worktrees/lease_a');
    expect(updatedFork.status).toBe('completed');

    const addMainMerge = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: forkNode.id,
          kind: 'branch_merge',
          title: '合回 main',
          targetBranch: 'main',
          draft: false,
        },
      },
      ctx,
    );
    s = addMainMerge.state;
    const mainMerge = s.nodes.find((n) => n.kind === 'branch_merge')!;
    expect(addMainMerge.effects).toMatchObject([{ kind: 'execute_branch_merge', planNodeId: mainMerge.id }]);
    const addSubMerge = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: asPlanNodeId(forkNode.id),
          kind: 'branch_merge',
          title: '合回父分支',
          targetBranch: 'feat/parent',
          draft: false,
        },
      },
      ctx,
    );
    const subMerge = addSubMerge.state.nodes.find((n) => n.title === '合回父分支')!;
    expect(addSubMerge.effects).toEqual([
      expect.objectContaining({
        kind: 'execute_branch_merge',
        planNodeId: subMerge.id,
        targetBranch: 'feat/parent',
      }),
    ]);
  });
});

it('[PLAN-C02] retains a temporary flow across edits, dispatches only on confirmation and freezes it', () => {
  const ctx = makeCtx();
  const base = createBasePlan(ctx);
  const inlineFlow = {
    schemaVersion: 1,
    id: 'local',
    name: '测试',
    profile: 'lite',
    nodes: [
      { id: 's', name: '开始', kind: 'start' },
      {
        id: 't',
        name: '测试',
        kind: 'task',
        executor: { kind: 'agent', agentRef: asAgentRef('dev'), prompt: { template: '测试' } },
      },
      { id: 'e', name: '结束', kind: 'end' },
    ],
    edges: [
      { from: 's', to: 't' },
      { from: 't', to: 'e' },
    ],
  } as const;
  const draft = step(
    base,
    {
      source: 'signal',
      signal: {
        type: 'planner.proposed',
        proposal: {
          summary: '测试',
          steps: [{ kind: 'propose_branch', title: '测试', goal: '验收', inlineFlow }],
        },
      },
    },
    ctx,
  );
  const node = draft.state.nodes.find((n) => n.kind === 'work')!;
  expect(node).toMatchObject({ draft: true, inlineFlow });
  expect(draft.effects.some((e) => e.kind === 'spawn_work')).toBe(false);
  const patch = {
    source: 'command',
    command: {
      type: 'plan.branch_patch',
      planId: base.id,
      planNodeId: node.id,
      inlineFlow: { ...inlineFlow, name: '更新' },
    },
  } as const;
  const edited = step(draft.state, patch, ctx);
  const confirmed = step(
    edited.state,
    { source: 'command', command: { type: 'plan.branch_confirm', planId: base.id, planNodeIds: [node.id] } },
    ctx,
  );
  expect(confirmed.effects).toContainEqual(
    expect.objectContaining({ kind: 'spawn_work', inlineFlow: patch.command.inlineFlow }),
  );
  expect(planDecider.decide(confirmed.state, patch, ctx).ok).toBe(false);
});

describe('画布失败恢复', () => {
  it.each([-1, 0, 1])(
    '[PLAN-P14] [PLAN-P12] [PLAN-C09] five sources share one site, failed chain index %i',
    (failureIndex) => {
      const ctx = makeCtx();
      const base = createBasePlan(ctx);
      const sources = Array.from({ length: 5 }, (_, i) => asPlanNodeId(`source-${i}`));
      const join = asPlanNodeId('all');
      const state: PlanState = {
        ...base,
        settings: { ...base.settings, recovery: { mode: 'automatic', scope: 'join_first', maxAttempts: 2 } },
        nodes: [
          ...base.nodes,
          ...sources.map((id, i) => ({
            id,
            kind: 'work' as const,
            folded: false,
            title: id,
            draft: false,
            ...(i === 4
              ? { status: 'running' as const }
              : {
                  status: 'failed' as const,
                  mergeStatus: 'conflict' as const,
                  mergeConflictFiles: [`${id}.ts`],
                }),
          })),
          { id: join, kind: 'join', title: '统一汇合', draft: false, status: 'waiting', dependsOn: sources },
        ],
        edges: sources.map((id) => ({
          id: asPlanEdgeId(`edge-${id}`),
          from: id,
          to: join,
          kind: 'join',
          draft: false,
        })),
      };
      const check = { source: 'signal', signal: { type: 'recovery.check' } } as const;
      const waiting = step(state, check, ctx).state;
      expect(waiting.recoveries?.[0]?.phase.status).toBe('waiting_upstreams');
      expect(step(waiting, check, ctx).events).toHaveLength(0);
      const ready = step(
        {
          ...waiting,
          nodes: waiting.nodes.map((n) =>
            n.id === sources[4] ? { ...n, status: 'completed', deliverySummary: '可复用' } : n,
          ),
        },
        check,
        ctx,
      ).state;
      const rec = ready.recoveries![0]!;
      expect(rec).toMatchObject({
        attemptsUsed: 1,
        successfulNodeIds: [sources[4]],
        phase: { status: 'planning' },
      });
      expect(rec.failures).toHaveLength(4);
      expect(step(ready, check, ctx).events).toHaveLength(0);
      const anchorNodeId = sources[0]!;
      const chat = step(
        ready,
        {
          source: 'command',
          command: {
            type: 'assistant.chat',
            planId: base.id,
            anchorNodeId,
            text: '统一修复',
            planningContext: {
              kind: 'failure_repair',
              recoveryId: rec.id,
              failedNodeId: anchorNodeId,
              failedAttemptId: rec.failures[0]!.attemptId,
            },
          },
        },
        ctx,
      );
      if (failureIndex < 0) {
        const invalid = step(
          chat.state,
          {
            source: 'signal',
            signal: {
              type: 'planner.proposed',
              anchorNodeId,
              proposal: {
                summary: '错误修复',
                steps: [
                  { kind: 'propose_lock_acquire', lockIds: ['auto-recovery'], title: '重复加锁' },
                  { kind: 'propose_branch', title: '首项', goal: '修复', tempId: 'a' },
                  {
                    kind: 'propose_branch',
                    title: '并行项',
                    goal: '验证',
                    workspaceId: asWorkspaceId('wrong'),
                  },
                  { kind: 'propose_branch_merge', dependsOn: [anchorNodeId] },
                ],
              },
            },
          },
          ctx,
        );
        expect(invalid.state.nodes).toEqual(chat.state.nodes);
        expect(invalid.state.edges).toEqual(chat.state.edges);
        expect(invalid.state.timeline.at(-1)).toMatchObject({
          validationIssues: [
            { stepIndex: 0, field: 'kind' },
            { stepIndex: 2, field: 'workspaceId' },
            { stepIndex: 2, field: 'parentNodeId' },
            { stepIndex: 3, field: 'kind' },
          ],
        });
      }
      const proposed = step(
        chat.state,
        {
          source: 'signal',
          signal: {
            type: 'planner.proposed',
            anchorNodeId,
            proposal: {
              summary: '集中验证',
              steps:
                failureIndex < 0
                  ? [{ kind: 'propose_branch', nodeKind: 'run', title: '集中冒烟', goal: '复用已完成产物' }]
                  : [0, 1, 2].map((i) => ({
                      kind: 'propose_branch' as const,
                      nodeKind: 'run' as const,
                      title: '修复',
                      goal: '验证',
                      tempId: `repair${i}`,
                      ...(i ? { parentNodeId: asPlanNodeId(`repair${i - 1}`) } : {}),
                    })),
            },
          },
        },
        ctx,
      );
      expect(proposed.state.repairs).toHaveLength(1);
      expect(proposed.state.repairs![0]?.reconnect).toHaveLength(4);
      const confirmed = step(
        proposed.state,
        { source: 'signal', signal: { type: 'recovery.result', id: rec.id, result: 'granted' } },
        ctx,
      );
      const group = proposed.state.repairs![0]!.draftNodeIds;
      const tail = group.at(-1)!;
      expect(step(confirmed.state, check, ctx).events).toHaveLength(0);
      if (failureIndex >= 0) {
        let cur = confirmed.state;
        for (let i = 0; i < failureIndex; i++)
          cur = step(
            cur,
            {
              source: 'signal',
              signal: {
                type: 'run.linked_status',
                planNodeId: group[i]!,
                runId: asRunId(`step${i}`),
                nodeStatus: 'completed',
              },
            },
            ctx,
          ).state;
        const failId = group[failureIndex]!;
        cur = step(
          cur,
          {
            source: 'signal',
            signal: { type: 'node.execution_failed', planNodeId: failId, message: '修复失败' },
          },
          ctx,
        ).state;
        cur = step(cur, check, ctx).state;
        const retry = cur.recoveries!.at(-1)!;
        expect(retry).toMatchObject({
          target: rec.target,
          attemptsUsed: 2,
          phase: { status: 'planning' },
          failures: [{ nodeId: failId }],
        });
        expect(cur.recoveries?.some((r) => r.phase.status === 'running')).toBe(false);
        expect(step(cur, check, ctx).events).toHaveLength(0);
        const context = {
          kind: 'failure_repair' as const,
          recoveryId: retry.id,
          failedNodeId: failId,
          failedAttemptId: retry.failures[0]!.attemptId,
        };
        const next = step(
          cur,
          {
            source: 'command',
            command: {
              type: 'assistant.chat',
              planId: base.id,
              anchorNodeId: failId,
              text: '继续修复',
              planningContext: context,
            },
          },
          ctx,
        );
        const retryDraft = step(
          next.state,
          {
            source: 'signal',
            signal: {
              type: 'planner.proposed',
              anchorNodeId: failId,
              proposal: {
                summary: '再次修复',
                steps: [{ kind: 'propose_branch', title: '重新验证', goal: '验证', nodeKind: 'run' }],
              },
            },
          },
          ctx,
        );
        const retryNode = retryDraft.state.repairs![0]!.draftNodeIds[0]!;
        cur = step(
          retryDraft.state,
          { source: 'signal', signal: { type: 'recovery.result', id: retry.id, result: 'granted' } },
          ctx,
        ).state;
        cur = step(
          cur,
          {
            source: 'signal',
            signal: { type: 'node.execution_failed', planNodeId: retryNode, message: '再次失败' },
          },
          ctx,
        ).state;
        cur = step(cur, check, ctx).state;
        expect(cur.recoveries!.at(-1)).toMatchObject({
          target: rec.target,
          attemptsUsed: 2,
          phase: { status: 'paused', reason: 'limit_reached' },
        });
        expect(cur.recoveries?.some((r) => r.phase.status === 'running')).toBe(false);
        expect(step(cur, check, ctx).events).toHaveLength(0);
        return;
      }
      expect(
        step(
          confirmed.state,
          { source: 'signal', signal: { type: 'recovery.result', id: rec.id, result: 'granted' } },
          ctx,
        ).events,
      ).toHaveLength(0);
      const interrupted = step(
        confirmed.state,
        { source: 'signal', signal: { type: 'host.recovered' } },
        ctx,
      );
      expect(interrupted.state.recoveries?.[0]?.phase).toMatchObject({
        status: 'paused',
        reason: 'interrupted',
      });
      expect(confirmed.effects.map((e) => e.kind)).toEqual(['spawn_run']);
      expect(confirmed.state.nodes.find((n) => n.id === join)).toMatchObject({
        dependsOn: [tail, sources[4]],
      });
      expect(confirmed.state.edges.filter((e) => e.to === join)).toHaveLength(2);
      expect(confirmed.state.nodes.filter((n) => n.status === 'failed')).toHaveLength(4);
      const downstream = step(
        confirmed.state,
        {
          source: 'signal',
          signal: {
            type: 'run.linked_status',
            planNodeId: tail,
            runId: asRunId('repaired'),
            nodeStatus: 'completed',
          },
        },
        ctx,
      );
      expect(downstream.state.nodes.find((n) => n.id === join)?.status).toBe('completed');
      expect(
        step(
          downstream.state,
          {
            source: 'signal',
            signal: {
              type: 'run.linked_status',
              planNodeId: tail,
              runId: asRunId('repaired'),
              nodeStatus: 'completed',
            },
          },
          ctx,
        ).effects,
      ).toHaveLength(0);
      const finished = step(
        {
          ...confirmed.state,
          nodes: confirmed.state.nodes.map((n) => (n.id === tail ? { ...n, status: 'completed' } : n)),
        },
        check,
        ctx,
      );
      expect(finished.state.recoveries?.[0]?.phase.status).toBe('succeeded');
      expect(step(finished.state, check, ctx).events).toHaveLength(0);
      const replayed = [...confirmed.events, ...finished.events].reduce<PlanState>(
        (s, e) => planDecider.evolve(s, e),
        proposed.state,
      );
      expect(replayed.repairedAttempts).toEqual(finished.state.repairedAttempts);
      const restored = step(replayed, { source: 'signal', signal: { type: 'host.recovered' } }, ctx);
      expect(restored.events.filter((e) => e.type === 'plan.recovery_changed')).toHaveLength(0);
      expect(step(restored.state, check, ctx).events).toHaveLength(0);
      expect(Object.keys(finished.state.repairedAttempts ?? {})).toHaveLength(4);
    },
  );
  it('[PLAN-P13] limits repair chains and keeps both historical attempts after an explicit reset', () => {
    const ctx = makeCtx(),
      base = createBasePlan(ctx);
    const first = asPlanNodeId('failed');
    const state: PlanState = {
      ...base,
      nodes: [
        ...base.nodes,
        { kind: 'work', folded: false, id: first, title: '失败', draft: false, status: 'failed' },
      ],
    };
    const check = { source: 'signal', signal: { type: 'recovery.check' } } as const;
    expect(step(state, check, ctx).events).toHaveLength(0);
    for (const limit of [0, 11, 1.5, Number.NaN]) {
      const invalid = planDecider.decide(
        state,
        {
          source: 'command',
          command: {
            type: 'plan.set_settings',
            planId: state.id,
            settings: { recovery: { mode: 'automatic', scope: 'node', maxAttempts: limit } },
          },
        },
        ctx,
      );
      expect(invalid).toMatchObject({ ok: false, error: { code: 'RECOVERY_POLICY_INVALID' } });
    }

    let cur: PlanState = {
      ...state,
      settings: { ...base.settings, recovery: { mode: 'automatic', scope: 'node', maxAttempts: 2 } },
    };
    for (let i = 1; i <= 2; i++) {
      cur = step(cur, check, ctx).state;
      const record = cur.recoveries!.at(-1)!;
      expect(record.attemptsUsed).toBe(i);
      expect(record.phase.status).toBe('planning');
      const anchorNodeId = record.failures[0]!.nodeId;
      const chat = step(
        cur,
        {
          source: 'command',
          command: {
            type: 'assistant.chat',
            planId: cur.id,
            anchorNodeId,
            text: '统一修复',
            planningContext: {
              kind: 'failure_repair',
              recoveryId: record.id,
              failedNodeId: anchorNodeId,
              failedAttemptId: record.failures[0]!.attemptId,
            },
          },
        },
        ctx,
      );
      const proposal = step(
        chat.state,
        {
          source: 'signal',
          signal: {
            type: 'planner.proposed',
            anchorNodeId,
            proposal: {
              summary: '检查',
              steps: [{ kind: 'propose_branch', title: '修复', nodeKind: 'run', goal: '测试' }],
            },
          },
        },
        ctx,
      );
      const tail = proposal.state.repairs![0]!.draftNodeIds[0]!;
      cur = step(
        proposal.state,
        { source: 'signal', signal: { type: 'recovery.result', id: record.id, result: 'granted' } },
        ctx,
      ).state;
      cur = step(
        cur,
        {
          source: 'signal',
          signal: { type: 'node.execution_failed', planNodeId: tail, message: '冒烟失败' },
        },
        ctx,
      ).state;
    }
    cur = step(cur, check, ctx).state;
    const last = cur.recoveries!.at(-1)!;
    expect(last).toMatchObject({ attemptsUsed: 2, phase: { status: 'paused', reason: 'limit_reached' } });
    expect(step(cur, check, ctx).events).toHaveLength(0);
    const reset = step(
      cur,
      {
        source: 'command',
        command: { type: 'plan.recovery_reset', planId: cur.id, recoveryId: last.id, seenSeq: cur.lastSeq },
      },
      ctx,
    );
    expect(step(reset.state, check, ctx).state.recoveries?.at(-1)?.attemptsUsed).toBe(1);
  });
  it('[PLAN-P11] previews a junction, rejects a stale view and persists a draft across replay', () => {
    const ctx = makeCtx();
    const s = createBasePlan(ctx);
    const [first, second, join, child] = [1, 2, 3, 4].map((i) => asPlanNodeId(`t${i}`)) as [
      PlanNodeId,
      PlanNodeId,
      PlanNodeId,
      PlanNodeId,
    ];
    const node = (id: PlanNodeId) =>
      ({
        id,
        kind: 'work',
        sourceRefs: { explicit: true, nodeIds: [], materialIds: [] },
        folded: false,
        title: id,
        draft: false,
        status: 'pending',
      }) as const;
    const state: PlanState = {
      ...s,
      nodes: [
        ...s.nodes,
        { ...node(first), status: 'completed' },
        node(second),
        { ...node(join), kind: 'join', dependsOn: [first, second], status: 'waiting' },
        node(child),
      ],
      edges: [
        [first, join],
        [second, join],
        [join, child],
      ].map(([from, to], i) => ({
        id: asPlanEdgeId(`edge${i}`),
        from: from!,
        to: to!,
        kind: i === 2 ? 'branch' : 'join',
        draft: false,
      })),
    };
    const preview = previewPlanRedraft(state, second);
    expect(preview.nodeIds).toEqual([second, join, child]);
    expect(preview.junctionNodeIds).toEqual([join]);
    const command = {
      type: 'plan.subgraph_redraft',
      planId: s.id,
      planNodeId: second,
      seenSeq: s.lastSeq,
      confirmedNodeIds: preview.nodeIds,
    } as const;
    expect(
      planDecider.decide({ ...state, lastSeq: state.lastSeq + 1 }, { source: 'command', command }, ctx).ok,
    ).toBe(false);
    const result = step(state, { source: 'command', command }, ctx);
    expect(result.effects).toEqual([]);
    const replay = result.events.reduce((p, ev) => planDecider.evolve(p, ev), state);
    expect(replay.nodes.filter((n) => n.draft).map((n) => n.id)).toEqual(preview.nodeIds);
    expect(replay.nodes.find((n) => n.id === first)?.status).toBe('completed');
    expect(replay.edges.map((e) => e.from)).toEqual([first, second, join]);
    expect(planDecider.rehydrate?.(replay)).toEqual([]);
    const confirmed = step(
      replay,
      { source: 'command', command: { type: 'plan.branch_confirm', planId: s.id } },
      ctx,
    );
    expect(confirmed.effects.map((e) => e.kind)).toEqual(['spawn_work']);
  });
  it('[PLAN-P12] [PLAN-P09] preserves the failed anchor, confirms a repair and releases the blocked child once', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx);
    const id = asPlanNodeId('failure'),
      child = asPlanNodeId('blocked');
    const state: PlanState = {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id,
          kind: 'run',
          status: 'failed',
          title: '失败对话',
          draft: false,
          turnCount: 1,
          deliverySummary: '执行中断',
          runId: asRunId('failed-run'),
        },
        { id: child, kind: 'work', title: '继续', status: 'pending', draft: false, folded: false },
      ],
      edges: [{ id: asPlanEdgeId('link'), from: id, to: child, kind: 'branch', draft: false }],
    };
    const retry = {
      type: 'plan.node_retry',
      planId: base.id,
      planNodeId: id,
      seenSeq: state.lastSeq,
    } as const;
    const retried = step(state, { source: 'command', command: retry }, ctx);
    expect(retried.effects.map((e) => e.kind)).toEqual(['spawn_run']);
    expect(retried.state.nodes.find((n) => n.id === id)?.failedAttempts?.[0]?.runId).toBe('failed-run');
    expect(planDecider.decide(retried.state, { source: 'command', command: retry }, ctx).ok).toBe(false);
    const chat = step(
      state,
      {
        source: 'command',
        command: { type: 'assistant.chat', planId: base.id, anchorNodeId: id, text: '修复' },
      },
      ctx,
    );
    const proposed = step(
      chat.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: id,
          proposal: {
            summary: '修复',
            steps: [{ kind: 'propose_branch', title: '修复', goal: '检查现场', nodeKind: 'run' }],
          },
        },
      },
      ctx,
    );
    const p = proposed.state.repairs?.[0];
    expect(p).toBeDefined();
    if (!p) return;
    expect(proposed.state.edges.find((e) => e.to === child)?.from).toBe(id);
    const confirmed = step(
      proposed.state,
      {
        source: 'command',
        command: {
          type: 'plan.repair_confirm',
          planId: base.id,
          repairId: p.id,
          seenSeq: proposed.state.lastSeq,
        },
      },
      ctx,
    );
    expect(confirmed.state.nodes.find((n) => n.id === id)).toEqual(state.nodes.find((n) => n.id === id));
    expect(confirmed.effects.map((e) => e.kind)).toEqual(['spawn_run']);
    const tail = p.draftNodeIds[0]!;
    expect(confirmed.state.edges.find((e) => e.to === child)?.from).toBe(tail);
    const done = step(
      confirmed.state,
      {
        source: 'signal',
        signal: {
          type: 'run.linked_status',
          planNodeId: tail,
          runId: asRunId('fixed'),
          nodeStatus: 'completed',
          turnCount: 1,
        },
      },
      ctx,
    );
    expect(done.effects.map((e) => e.kind)).toEqual(['spawn_work']);
  });
});

describe('[PLAN-F07] explicit references in planner proposals', () => {
  const ctx = makeCtx();
  const base = createBasePlan(ctx);
  const start: PlanState = {
    ...base,
    branchAssist: 'propose',
    settings: { ...base.settings, topologyEditAssist: 'propose' },
  };
  const propose = (state: PlanState, steps: import('@nan-studio/protocol').PlanProposal['steps']) =>
    step(
      state,
      { source: 'signal', signal: { type: 'planner.proposed', proposal: { summary: '规划侧栏', steps } } },
      ctx,
    ).state;
  const make = () =>
    propose(start, [
      {
        kind: 'propose_branch',
        nodeKind: 'run',
        tempId: 'dev',
        title: '开发',
        goal: '开发侧栏',
        sourceRefs: { nodeIds: [], materialIds: ['v1'] },
      },
      {
        kind: 'propose_branch',
        nodeKind: 'run',
        title: '验收',
        goal: '验证侧栏',
        sourceRefs: { nodeIds: [asPlanNodeId('dev')], materialIds: ['v1'] },
      },
    ]);
  it('maps earlier temporary ids without adding flow dependencies', () => {
    const s = make();
    const [dev, review] = s.nodes;
    expect(review?.sourceRefs).toMatchObject({ nodeIds: [dev!.id], materialIds: ['v1'] });
    expect(s.edges).toHaveLength(0);
  });
  it('stages a single batch, rejects stale edits, and dismisses or applies all targets together', () => {
    const s = make();
    const proposed = propose(
      s,
      s.nodes.map((n) => ({
        kind: 'propose_patch_node' as const,
        planNodeId: n.id,
        sourceRefs: { nodeIds: n.sourceRefs!.nodeIds, materialIds: ['v2', 'original'] },
      })),
    );
    const resolve = (action: 'dismiss' | 'accept'): PlanInput => ({
      source: 'command',
      command: { type: 'plan.proposal_resolve', planId: s.id, planNodeId: s.nodes[1]!.id, action },
    });
    expect(proposed.nodes.map((n) => n.sourceRefs)).toEqual(s.nodes.map((n) => n.sourceRefs));
    const stale = {
      ...proposed,
      nodes: proposed.nodes.map((n, i) =>
        i ? n : { ...n, sourceRefs: { nodeIds: [], materialIds: ['v3'] } },
      ),
    };
    expect(planDecider.decide(stale, resolve('accept'), ctx).ok).toBe(false);
    const dismissed = step(proposed, resolve('dismiss'), ctx).state;
    expect(dismissed.nodes.some((n) => n.pendingProposal)).toBe(false);
    expect(dismissed.nodes.map((n) => n.sourceRefs)).toEqual(s.nodes.map((n) => n.sourceRefs));
    const accepted = step(proposed, resolve('accept'), ctx).state;
    expect(accepted.nodes.map((n) => n.sourceRefs?.materialIds)).toEqual([
      ['v2', 'original'],
      ['v2', 'original'],
    ]);
    expect(accepted.nodes[1]?.sourceRefs?.nodeIds).toEqual([s.nodes[0]!.id]);
    expect(accepted.edges).toEqual(s.edges);
    const reverse: PlanInput = {
      source: 'command',
      command: {
        type: 'plan.branch_patch',
        planId: s.id,
        planNodeId: accepted.nodes[0]!.id,
        undoReferences: accepted.nodes[0]!.referenceUndo!.id,
      },
    };
    const undone = step(accepted, reverse, ctx).state;
    expect(undone.nodes.map((n) => n.sourceRefs)).toEqual(s.nodes.map((n) => n.sourceRefs));
    expect(planDecider.decide(undone, reverse, ctx).ok).toBe(false);
  });
  it('asks before starting legacy drafts without changing explicit materials or the original goal', () => {
    const s = make();
    const dev = s.nodes[0]!;
    const review = s.nodes[1]!;
    const original = '### 引用节点（1）\n旧摘要\n\n---\n验证侧栏';
    const old: PlanState = {
      ...s,
      nodes: [
        dev,
        { ...review, goal: original, sourceRefs: { nodeIds: [], materialIds: ['定稿'] } } as PlanNode,
      ],
      edges: [{ id: asPlanEdgeId('legacy'), from: dev.id, to: review.id, kind: 'branch', draft: true }],
    };
    const confirm: PlanInput = { source: 'command', command: { type: 'plan.branch_confirm', planId: s.id } };
    expect(legacySources(old.nodes[1]!, old.nodes, old.edges)).toEqual({
      nodeIds: [dev.id],
      materialIds: ['v1'],
    });
    expect(planDecider.decide(old, confirm, ctx)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('旧草稿') },
    });
    const selected = step(
      old,
      {
        source: 'command',
        command: {
          type: 'plan.branch_patch',
          planId: s.id,
          planNodeId: review.id,
          sourceRefs: { nodeIds: [dev.id], materialIds: ['定稿'] },
        },
      },
      ctx,
    ).state;
    expect(selected.nodes[1]).toMatchObject({
      goal: original,
      sourceRefs: { explicit: true, nodeIds: [dev.id], materialIds: ['定稿'] },
    });
    expect(legacySources(selected.nodes[1]!, selected.nodes, selected.edges)).toEqual({
      nodeIds: [],
      materialIds: [],
    });
    expect(planDecider.decide(selected, confirm, ctx).ok).toBe(true);
  });
  it('[PLAN-F05] keeps an incomplete independent review editable until all three roles are assigned', () => {
    const s = make();
    const dev = s.nodes[0]!,
      review = s.nodes[1]!;
    const confirm: PlanInput = { source: 'command', command: { type: 'plan.branch_confirm', planId: s.id } };
    const setRoles = (roles: { requirement?: string; proposal?: string; delivery?: string }) =>
      step(
        s,
        {
          source: 'command',
          command: {
            type: 'plan.branch_patch',
            planId: s.id,
            planNodeId: review.id,
            sourceRefs: {
              nodeIds: [dev.id],
              materialIds: ['需求', '定稿'],
              review: true,
              reviewSources: roles,
            },
          },
        },
        ctx,
      ).state;
    const all = { requirement: '需求', proposal: '定稿', delivery: dev.id };
    for (const roles of [
      { requirement: all.requirement, proposal: all.proposal },
      { requirement: all.requirement, delivery: dev.id },
      { proposal: all.proposal, delivery: dev.id },
    ])
      expect(planDecider.decide(setRoles(roles), confirm, ctx)).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('原始需求') },
      });
    expect(planDecider.decide(setRoles(all), confirm, ctx).ok).toBe(true);
  });
  it('keeps both drafts editable when they wait on one another', () => {
    const initial = make();
    const s = step(
      initial,
      {
        source: 'command',
        command: {
          type: 'plan.branch_patch',
          planId: initial.id,
          planNodeId: initial.nodes[0]!.id,
          sourceRefs: { nodeIds: [initial.nodes[1]!.id], materialIds: [] },
        },
      },
      ctx,
    ).state;
    expect(
      planDecider.decide(
        s,
        { source: 'command', command: { type: 'plan.branch_confirm', planId: s.id } },
        ctx,
      ),
    ).toMatchObject({ ok: false, error: { message: expect.stringContaining('互相等待') } });
  });
});

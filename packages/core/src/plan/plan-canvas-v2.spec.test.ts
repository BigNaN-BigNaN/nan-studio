import type { Attachment, IdKind, IdOf, PlanNode, PlanState } from '@nan-studio/protocol';
import {
  asAgentId,
  asAgentRef,
  asLeaseId,
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asWorkspaceId,
  classifyJoinDependency,
  type PlanNodeId,
  previewPlanRedraft,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { type PlanInput, planDecider } from './decider.js';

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

describe('planDecider Canvas v2 interactions', () => {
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

  it('[PLAN-C02] [PLAN-P12] creates compact planner node and forces planner.proposed children to draft even with autoRun', () => {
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
    expect(detached.sourceRefs).toEqual({ nodeIds: [sourceId], materialIds: ['mat_1'] });
    expect(addDetached.state.edges.filter((e) => e.to === detached.id)).toHaveLength(0);
    expect(addDetached.effects).toEqual([
      expect.objectContaining({
        kind: 'spawn_run',
        planNodeId: detached.id,
      }),
    ]);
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
      ({ id, kind: 'work', folded: false, title: id, draft: false, status: 'pending' }) as const;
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

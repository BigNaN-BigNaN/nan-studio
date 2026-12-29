import {
  asAgentId,
  asPlanId,
  asWorkId,
  asWorkspaceId,
  makeAssistantNodeRunId,
  type PlanNodeId,
  type PlanState,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { type PlanEffect, type PlanInput, planDecider } from './decider.js';

function makeCtx() {
  let n = 0;
  let now = 10_000;
  return {
    nowMs: now,
    newId: (kind: string) => `${kind}_${++n}` as never,
    tick: (ms = 100) => {
      now += ms;
    },
  } satisfies DecideContext & { tick: (ms?: number) => void };
}

function step(state: PlanState, input: PlanInput, ctx: DecideContext) {
  const res = planDecider.decide(state, input, ctx);
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  let cur = state;
  const effects: PlanEffect[] = [];
  for (const ev of res.value) {
    cur = planDecider.evolve(cur, ev);
    effects.push(...planDecider.react(cur, ev));
  }
  return { state: cur, effects, events: res.value };
}

function setupMultiSelectPlan(opts?: {
  readonly branchAssist?: 'off' | 'propose' | 'auto';
  readonly joinAssist?: 'off' | 'propose' | 'auto';
  readonly topologyEditAssist?: 'off' | 'propose' | 'auto';
}) {
  const ctx = makeCtx();
  let s = step(
    planDecider.initial,
    {
      source: 'command',
      command: {
        type: 'plan.create',
        planId: asPlanId('p_multi_join'),
        scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
        title: '多节点汇合规划',
        goal: '验证多选节点汇合规划',
        settings: {
          branchAssist: opts?.branchAssist ?? 'propose',
          joinAssist: opts?.joinAssist ?? 'propose',
          topologyEditAssist: opts?.topologyEditAssist ?? 'auto',
        },
      },
    },
    ctx,
  ).state;

  // Create workA, workB (selected), and workC (unselected)
  s = step(
    s,
    {
      source: 'command',
      command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: '前端开发', draft: false },
    },
    ctx,
  ).state;
  const workA = s.nodes.find((n) => n.title === '前端开发')!;

  s = step(
    s,
    {
      source: 'command',
      command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: '后端开发', draft: false },
    },
    ctx,
  ).state;
  const workB = s.nodes.find((n) => n.title === '后端开发')!;

  s = step(
    s,
    {
      source: 'command',
      command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: '未选中分支', draft: true },
    },
    ctx,
  ).state;
  const workC = s.nodes.find((n) => n.title === '未选中分支')!;

  // Add a planner node referencing workA & workB
  s = step(
    s,
    {
      source: 'command',
      command: {
        type: 'plan.branch_add',
        planId: s.id,
        detached: true,
        kind: 'planner',
        title: '规划任务',
        goal: '等前后端都完成后跑集成验证',
        draft: false,
        sourceRefs: { nodeIds: [workA.id, workB.id], materialIds: ['mat_1'] },
      },
    },
    ctx,
  ).state;
  const planner = s.nodes.find((n) => n.kind === 'planner')!;

  return { ctx, state: s, workA, workB, workC, planner };
}

describe('Multi-node join planning core decider & validator', () => {
  it('[PLAN-A05] opens read-only join dependency whitelist only for selected nodes while rejecting unselected/mutations', () => {
    const {
      ctx,
      state: independent,
      workA,
      workB,
      workC,
      planner,
    } = setupMultiSelectPlan({
      branchAssist: 'auto',
      joinAssist: 'auto',
      topologyEditAssist: 'auto',
    });
    const rootId = 'legacy-root' as PlanNodeId;
    // A historical root is a real node but cannot be selected as a join dependency.
    const s0: PlanState = {
      ...independent,
      nodes: [
        { id: rootId, kind: 'root', title: 'Root', draft: false, status: 'completed' },
        ...independent.nodes,
      ],
    };
    const countBefore = s0.nodes.length;

    // 1. Unselected external node in propose_join -> rejected atomically
    const unselectedRes = step(
      s0,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: planner.id,
          proposal: {
            summary: '越权依赖未选节点',
            steps: [
              {
                kind: 'propose_join',
                tempId: 'j1',
                title: '汇合',
                dependsOn: [workA.id, workB.id, workC.id],
              },
              { kind: 'propose_branch', parentNodeId: 'j1' as PlanNodeId, title: '下游', goal: '运行' },
            ],
          },
        },
      },
      ctx,
    );
    expect(unselectedRes.state.nodes.length).toBe(countBefore);
    expect(unselectedRes.state.nodes.find((n) => n.id === planner.id)?.status).toBe('failed');

    // 2. Selected external node in parentNodeId / branch_merge.dependsOn / patch / remove -> all rejected atomically
    for (const badSteps of [
      [{ kind: 'propose_branch' as const, title: '偷挂', goal: '越权', parentNodeId: workA.id }],
      [{ kind: 'propose_branch_merge' as const, title: '越权合回', dependsOn: [workA.id] }],
      [{ kind: 'propose_join' as const, title: '依赖根', dependsOn: [rootId, workA.id] }],
      [{ kind: 'propose_join' as const, title: '依赖规划自身', dependsOn: [planner.id, workA.id] }],
      [{ kind: 'propose_patch_node' as const, planNodeId: workA.id, title: '篡改A' }],
      [{ kind: 'propose_remove_node' as const, planNodeId: workB.id }],
      [{ kind: 'propose_fork_alternative' as const, planNodeId: workA.id, title: '替代A' }],
    ]) {
      const badRes = step(
        s0,
        {
          source: 'signal',
          signal: {
            type: 'planner.proposed',
            anchorNodeId: planner.id,
            proposal: { summary: '越权', steps: badSteps },
          },
        },
        ctx,
      );
      expect(badRes.state.nodes.length).toBe(countBefore);
      expect(badRes.state.nodes.find((n) => n.id === workA.id)?.title).toBe('前端开发');
      expect(badRes.state.nodes.find((n) => n.id === workB.id)?.title).toBe('后端开发');
    }

    // 3. Valid selected draft node in sourceRefs is allowed in join without auto-confirming that draft
    const draftCtx = makeCtx();
    let sDraft = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('p_draft_sel'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: '草稿依赖测试',
          goal: 'test',
        },
      },
      draftCtx,
    ).state;
    sDraft = step(
      sDraft,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: sDraft.id, kind: 'work', title: '草稿A', draft: true },
      },
      draftCtx,
    ).state;
    const draftA = sDraft.nodes.find((n) => n.title === '草稿A')!;
    sDraft = step(
      sDraft,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: sDraft.id, kind: 'work', title: '工作B', draft: false },
      },
      draftCtx,
    ).state;
    const workB2 = sDraft.nodes.find((n) => n.title === '工作B')!;
    sDraft = step(
      sDraft,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: sDraft.id,
          detached: true,
          kind: 'planner',
          title: '规划任务',
          goal: '等草稿A和工作B全部完成后再执行验证',
          draft: false,
          sourceRefs: { nodeIds: [draftA.id, workB2.id], materialIds: [] },
        },
      },
      draftCtx,
    ).state;
    const pDraft = sDraft.nodes.find((n) => n.kind === 'planner')!;

    const proposedDraftJoin = step(
      sDraft,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: pDraft.id,
          proposal: {
            summary: '汇合草稿与工作',
            steps: [
              { kind: 'propose_join', tempId: 'j1', title: '汇合', dependsOn: [draftA.id, workB2.id] },
              {
                kind: 'propose_branch',
                parentNodeId: 'j1' as PlanNodeId,
                title: '验证',
                goal: '验证整合结果',
              },
            ],
          },
        },
      },
      draftCtx,
    );
    const createdJoin = proposedDraftJoin.state.nodes.find((n) => n.kind === 'join')!;
    expect(createdJoin.draft).toBe(true);
    // Confirming join does NOT auto-confirm selected external draftA
    const confirmedJoin = step(
      proposedDraftJoin.state,
      {
        source: 'command',
        command: { type: 'plan.branch_confirm', planId: sDraft.id, planNodeIds: [createdJoin.id] },
      },
      draftCtx,
    );
    expect(confirmedJoin.state.nodes.find((n) => n.id === draftA.id)?.draft).toBe(true);
  });

  it('[PLAN-C02] supports join tempId chained to single task, lite flow, and multi-stage as drafts and rejects recreation/cycles/bypass', () => {
    // 1. Single task + lite flow + multi-stage under auto assist -> all forced draft
    for (const variant of ['single_run', 'lite_flow', 'multi_stage'] as const) {
      const {
        ctx,
        state: s0,
        workA,
        workB,
        planner,
      } = setupMultiSelectPlan({
        branchAssist: 'auto',
        joinAssist: 'auto',
      });
      const steps =
        variant === 'single_run'
          ? [
              { kind: 'propose_join' as const, tempId: 'j1', title: '汇合', dependsOn: [workA.id, workB.id] },
              {
                kind: 'propose_branch' as const,
                parentNodeId: 'j1' as PlanNodeId,
                title: '总结对话',
                goal: '汇总前后端输出',
                nodeKind: 'run' as const,
                agentId: asAgentId('reviewer'),
              },
            ]
          : variant === 'lite_flow'
            ? [
                {
                  kind: 'propose_join' as const,
                  tempId: 'j1',
                  title: '汇合',
                  dependsOn: [workA.id, workB.id],
                },
                {
                  kind: 'propose_branch' as const,
                  parentNodeId: 'j1' as PlanNodeId,
                  title: '联调评审流程',
                  goal: '执行子规划验证',
                  flowId: 'dev-review',
                },
              ]
            : [
                {
                  kind: 'propose_join' as const,
                  tempId: 'j1',
                  title: '汇合',
                  dependsOn: [workA.id, workB.id],
                },
                {
                  kind: 'propose_branch_fork' as const,
                  tempId: 'f1',
                  parentNodeId: 'j1' as PlanNodeId,
                  title: '拉出集成分支',
                  branchName: 'feat/integration',
                },
                {
                  kind: 'propose_branch' as const,
                  tempId: 'd1',
                  parentNodeId: 'f1' as PlanNodeId,
                  title: '联调开发',
                  goal: '修复联调问题',
                },
                {
                  kind: 'propose_branch_merge' as const,
                  title: '合回主干',
                  dependsOn: ['d1' as PlanNodeId],
                  targetBranch: 'main',
                },
              ];

      const res = step(
        s0,
        {
          source: 'signal',
          signal: {
            type: 'planner.proposed',
            anchorNodeId: planner.id,
            proposal: { summary: `汇合编排-${variant}`, steps },
          },
        },
        ctx,
      );
      const joinNode = res.state.nodes.find((n) => n.kind === 'join')!;
      expect(joinNode).toBeDefined();
      expect(joinNode.draft).toBe(true);
      if (joinNode.kind === 'join') {
        expect(joinNode.dependsOn).toEqual([workA.id, workB.id]);
      }
      // Existing upstream nodes were NOT duplicated
      expect(res.state.nodes.filter((n) => n.title === '前端开发')).toHaveLength(1);
      expect(res.state.nodes.filter((n) => n.title === '后端开发')).toHaveLength(1);
      // All newly created downstream nodes are draft
      const downstream = res.state.nodes.filter((n) => !s0.nodes.some((orig) => orig.id === n.id));
      expect(downstream.every((n) => n.draft)).toBe(true);
      expect(res.effects).toHaveLength(0);
    }

    // 2. Rejects source recreation, join bypass, self-loop cycle, and duplicate tempId
    const { ctx, state: s0, workA, workB, planner } = setupMultiSelectPlan();
    const countBefore = s0.nodes.length;

    const recreated = step(
      s0,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: planner.id,
          proposal: {
            summary: '重复新建上游',
            steps: [
              { kind: 'propose_branch', tempId: 'u1', title: '前端开发', goal: '重跑A' },
              { kind: 'propose_branch', tempId: 'u2', title: '后端开发', goal: '重跑B' },
              {
                kind: 'propose_join',
                tempId: 'j1',
                title: '汇合',
                dependsOn: ['u1' as PlanNodeId, 'u2' as PlanNodeId],
              },
              { kind: 'propose_branch', parentNodeId: 'j1' as PlanNodeId, title: '下游', goal: '运行' },
            ],
          },
        },
      },
      ctx,
    );
    expect(recreated.state.nodes.length).toBe(countBefore);

    const bypassed = step(
      s0,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: planner.id,
          proposal: {
            summary: '下游未接汇合',
            steps: [
              { kind: 'propose_join', tempId: 'j1', title: '汇合', dependsOn: [workA.id, workB.id] },
              { kind: 'propose_branch', title: '抢跑下游', goal: '直接挂到planner' },
            ],
          },
        },
      },
      ctx,
    );
    expect(bypassed.state.nodes.length).toBe(countBefore);

    const selfCycle = step(
      s0,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: planner.id,
          proposal: {
            summary: '自环',
            steps: [
              {
                kind: 'propose_join',
                tempId: 'j1',
                title: '自环汇合',
                dependsOn: [workA.id, workB.id, 'j1' as PlanNodeId],
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(selfCycle.state.nodes.length).toBe(countBefore);
  });

  it('[PLAN-B06] handles ambiguous clarification question, selectionDecision resolution, and stale/duplicate rejection', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('p_clarify'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: '澄清测试',
          goal: 'test',
        },
      },
      ctx,
    ).state;
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'A', draft: false },
      },
      ctx,
    ).state;
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'B', draft: false },
      },
      ctx,
    ).state;
    const nodeA = s.nodes.find((n) => n.title === 'A')!;
    const nodeB = s.nodes.find((n) => n.title === 'B')!;
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          detached: true,
          kind: 'planner',
          title: '规划任务',
          goal: '基于这两个节点继续做联调发布',
          draft: false,
          sourceRefs: { nodeIds: [nodeA.id, nodeB.id], materialIds: [] },
        },
      },
      ctx,
    ).state;
    const planner = s.nodes.find((n) => n.kind === 'planner')!;

    // Ambiguous prompt cannot directly create topology without request_human
    const jumpedRes = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: planner.id,
          proposal: {
            summary: '擅自猜测',
            steps: [{ kind: 'propose_branch', title: '直接开干', goal: '不澄清就创建' }],
          },
        },
      },
      ctx,
    );
    expect(jumpedRes.state.nodes.some((n) => n.title === '直接开干')).toBe(false);
    expect(jumpedRes.state.nodes.find((n) => n.id === planner.id)?.status).toBe('failed');

    // Valid request_human sets planner to awaiting_approval with pendingClarificationId
    const clarified = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: planner.id,
          proposal: {
            summary: '请确认选中节点使用方式',
            steps: [
              {
                kind: 'request_human',
                prompt: '选中节点尚未全部完成，请确认执行方式：',
                questions: [
                  {
                    id: 'clarify_1',
                    title: '请确认选中节点的使用方式',
                    options: [
                      {
                        label: '等待选中节点全部完成后再自动启动（建立汇合依赖）',
                        value: 'join',
                        recommended: true,
                      },
                      { label: '仅参考当前已有内容立即起草（不等待上游）', value: 'reference' },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
      ctx,
    );
    const pClarifying = clarified.state.nodes.find((n) => n.id === planner.id)!;
    expect(pClarifying.status).toBe('awaiting_approval');
    expect(pClarifying.kind === 'planner' ? pClarifying.pendingClarificationId : undefined).toBe('clarify_1');

    // Stale questionId fails with DECISION_STALE
    const staleRes = planDecider.decide(
      clarified.state,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: s.id,
          anchorNodeId: planner.id,
          text: '等待',
          selectionDecision: { questionId: 'wrong_id', intent: 'join' },
        },
      },
      ctx,
    );
    expect(staleRes.ok).toBe(false);
    if (!staleRes.ok) expect(staleRes.error.code).toBe('DECISION_STALE');

    // Valid selectionDecision resolves intent and triggers run_planner
    const answered = step(
      clarified.state,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: s.id,
          anchorNodeId: planner.id,
          text: '等待选中节点全部完成后再自动启动',
          selectionDecision: { questionId: 'clarify_1', intent: 'join' },
        },
      },
      ctx,
    );
    const pAnswered = answered.state.nodes.find((n) => n.id === planner.id)!;
    expect(pAnswered.status).toBe('running');
    expect(pAnswered.kind === 'planner' ? pAnswered.resolvedSelectionIntent : undefined).toBe('join');
    expect(answered.effects.some((e) => e.kind === 'run_planner' && e.anchorNodeId === planner.id)).toBe(
      true,
    );

    // Duplicate submission of same questionId is rejected with DECISION_STALE
    const dupRes = planDecider.decide(
      answered.state,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: s.id,
          anchorNodeId: planner.id,
          text: '重复提交',
          selectionDecision: { questionId: 'clarify_1', intent: 'join' },
        },
      },
      ctx,
    );
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) expect(dupRes.error.code).toBe('DECISION_STALE');
  });

  it('[PLAN-P09] orchestrates join start-once, failure/conflict/cancel blocking, retry recovery, confirm-when-ready, and restart idempotency', () => {
    const { ctx, state: s0, workA, workB, planner } = setupMultiSelectPlan();

    // Propose Join + downstream work
    const proposed = step(
      s0,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: planner.id,
          proposal: {
            summary: '汇合联调',
            steps: [
              { kind: 'propose_join', tempId: 'j1', title: '等待前后端', dependsOn: [workA.id, workB.id] },
              {
                kind: 'propose_branch',
                parentNodeId: 'j1' as PlanNodeId,
                title: '联调测试',
                goal: '执行全链路联调',
              },
            ],
          },
        },
      },
      ctx,
    );
    const joinNode = proposed.state.nodes.find((n) => n.kind === 'join')!;
    const downstreamWork = proposed.state.nodes.find((n) => n.title === '联调测试')!;

    // Confirm drafts while A and B are still running -> join stays pending, downstream does NOT spawn
    const confirmed = step(
      proposed.state,
      {
        source: 'command',
        command: {
          type: 'plan.branch_confirm',
          planId: s0.id,
          planNodeIds: [joinNode.id, downstreamWork.id],
        },
      },
      ctx,
    );
    expect(confirmed.effects.filter((e) => e.kind === 'spawn_work')).toHaveLength(0);

    // A completes, B fails -> blocked
    const aDone = step(
      confirmed.state,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: workA.id,
          workId: asWorkId('wA'),
          workStatus: 'completed',
          deliverySummary: '前端已完成',
        },
      },
      ctx,
    );
    expect(aDone.effects.filter((e) => e.kind === 'spawn_work')).toHaveLength(0);

    const bFailed = step(
      aDone.state,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: workB.id,
          workId: asWorkId('wB'),
          workStatus: 'failed',
        },
      },
      ctx,
    );
    expect(bFailed.state.nodes.find((n) => n.id === joinNode.id)?.status).toBe('waiting');
    expect(bFailed.effects.filter((e) => e.kind === 'spawn_work')).toHaveLength(0);

    // B cancelled -> still blocked
    const bCancelled = step(
      bFailed.state,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: workB.id,
          workId: asWorkId('wB'),
          workStatus: 'cancelled',
        },
      },
      ctx,
    );
    expect(bCancelled.state.nodes.find((n) => n.id === joinNode.id)?.status).toBe('waiting');
    expect(bCancelled.effects.filter((e) => e.kind === 'spawn_work')).toHaveLength(0);

    // B retries -> completed, but mergeStatus=conflict -> still blocked
    const bConflict = step(
      bCancelled.state,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: workB.id,
          workId: asWorkId('wB'),
          workStatus: 'completed',
          mergeStatus: 'conflict',
          deliverySummary: '后端完成但冲突',
        },
      },
      ctx,
    );
    expect(bConflict.state.nodes.find((n) => n.id === joinNode.id)?.status).toBe('waiting');
    expect(bConflict.effects.filter((e) => e.kind === 'spawn_work')).toHaveLength(0);

    // B resolves conflict and merges -> Join completes & downstream spawns ONCE with dispatchKey
    const bMerged = step(
      bConflict.state,
      {
        source: 'signal',
        signal: {
          type: 'work.merge_status',
          planNodeId: workB.id,
          workId: asWorkId('wB'),
          mergeStatus: 'merged',
        },
      },
      ctx,
    );
    expect(bMerged.state.nodes.find((n) => n.id === joinNode.id)?.status).toBe('completed');
    const spawns = bMerged.effects.filter((e) => e.kind === 'spawn_work');
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.kind === 'spawn_work' ? spawns[0].planNodeId : undefined).toBe(downstreamWork.id);
    expect(spawns[0]?.kind === 'spawn_work' ? spawns[0].dispatchKey : undefined).toBeTruthy();

    // Duplicate upstream completion signal does NOT re-trigger join or downstream
    const dupSignal = step(
      bMerged.state,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: workA.id,
          workId: asWorkId('wA'),
          workStatus: 'completed',
        },
      },
      ctx,
    );
    expect(
      dupSignal.events.some((e) => e.type === 'plan.join_completed' || e.type === 'plan.node_ready'),
    ).toBe(false);
    expect(dupSignal.effects).toHaveLength(0);

    // Restart recovery while downstream has node_ready + dispatchKey persisted (no workId yet):
    // host.recovered emits NO duplicate node_ready, rehydrate emits spawn_work with same dispatchKey
    const recoveredMidFlight = step(
      bMerged.state,
      { source: 'signal', signal: { type: 'host.recovered' } },
      ctx,
    );
    expect(recoveredMidFlight.events).toHaveLength(0);
    const rehydrateMid = planDecider.rehydrate?.(recoveredMidFlight.state) ?? [];
    expect(
      rehydrateMid.filter((e) => e.kind === 'spawn_work' && e.planNodeId === downstreamWork.id),
    ).toHaveLength(1);

    // Once downstream has workId linked (completed), host.recovered & rehydrate emit ZERO spawns
    const linkedDone = step(
      bMerged.state,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: downstreamWork.id,
          workId: asWorkId('wDown'),
          workStatus: 'completed',
        },
      },
      ctx,
    );
    const recoveredDone = step(
      linkedDone.state,
      { source: 'signal', signal: { type: 'host.recovered' } },
      ctx,
    );
    expect(recoveredDone.events).toHaveLength(0);
    expect(planDecider.rehydrate?.(recoveredDone.state) ?? []).toHaveLength(0);

    // Confirming drafts when ALL upstream nodes are ALREADY completed triggers immediately ONCE
    const readySetup = setupMultiSelectPlan();
    let sReady = step(
      readySetup.state,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: readySetup.workA.id,
          workId: asWorkId('wA2'),
          workStatus: 'completed',
        },
      },
      readySetup.ctx,
    ).state;
    sReady = step(
      sReady,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: readySetup.workB.id,
          workId: asWorkId('wB2'),
          workStatus: 'completed',
        },
      },
      readySetup.ctx,
    ).state;
    sReady = step(
      sReady,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: readySetup.planner.id,
          proposal: {
            summary: '上游已全部就绪',
            steps: [
              {
                kind: 'propose_join',
                tempId: 'j_ready',
                title: '立即汇合',
                dependsOn: [readySetup.workA.id, readySetup.workB.id],
              },
              {
                kind: 'propose_branch',
                parentNodeId: 'j_ready' as PlanNodeId,
                title: '立即启动下游',
                goal: '执行',
              },
            ],
          },
        },
      },
      readySetup.ctx,
    ).state;
    const jReady = sReady.nodes.find((n) => n.kind === 'join')!;
    const dReady = sReady.nodes.find((n) => n.title === '立即启动下游')!;
    const confirmReady = step(
      sReady,
      {
        source: 'command',
        command: { type: 'plan.branch_confirm', planId: sReady.id, planNodeIds: [jReady.id, dReady.id] },
      },
      readySetup.ctx,
    );
    expect(confirmReady.state.nodes.find((n) => n.id === jReady.id)?.status).toBe('completed');
    const readySpawns = confirmReady.effects.filter((e) => e.kind === 'spawn_work');
    expect(readySpawns).toHaveLength(1);
    expect(readySpawns[0]?.kind === 'spawn_work' ? readySpawns[0].planNodeId : undefined).toBe(dReady.id);
  });

  it('[PLAN-A05] [PLAN-C02] rejects split-join bypasses, join->join cascades, bare clarification options, explicit-reference joins, and keeps arm_wait in draft under planner anchor', () => {
    const setup = setupMultiSelectPlan();

    // R-1: Split joins (A -> J1 -> T and B -> J2) bypass waiting for B -> MUST be rejected atomically with zero nodes added
    const splitBypass = step(
      setup.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: setup.planner.id,
          proposal: {
            summary: '拆分汇合绕过',
            steps: [
              { kind: 'propose_join', tempId: 'j1', title: '汇合A', dependsOn: [setup.workA.id] },
              {
                kind: 'propose_branch',
                parentNodeId: 'j1' as PlanNodeId,
                title: '抢跑下游',
                goal: 'A完就启动',
              },
              { kind: 'propose_join', tempId: 'j2', title: '汇合B', dependsOn: [setup.workB.id] },
            ],
          },
        },
      },
      setup.ctx,
    );
    expect(splitBypass.state.nodes).toHaveLength(setup.state.nodes.length);
    expect(splitBypass.state.nodes.find((n) => n.id === setup.planner.id)?.status).toBe('failed');
    expect(splitBypass.state.plannerProgressByAnchor?.[setup.planner.id]).toMatchObject({ kind: 'failed' });

    // R-2: Cascading join->join reference (A, B -> J1 -> J2 -> T) -> MUST be rejected upfront instead of sticking forever
    const cascadeJoin = step(
      setup.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: setup.planner.id,
          proposal: {
            summary: '级联汇合',
            steps: [
              {
                kind: 'propose_join',
                tempId: 'j1',
                title: '第一级汇合',
                dependsOn: [setup.workA.id, setup.workB.id],
              },
              {
                kind: 'propose_join',
                tempId: 'j2',
                title: '第二级汇合',
                dependsOn: ['j1' as PlanNodeId],
              },
              {
                kind: 'propose_branch',
                parentNodeId: 'j2' as PlanNodeId,
                title: '下游任务',
                goal: '执行',
              },
            ],
          },
        },
      },
      setup.ctx,
    );
    expect(cascadeJoin.state.nodes).toHaveLength(setup.state.nodes.length);
    expect(cascadeJoin.state.nodes.find((n) => n.id === setup.planner.id)?.status).toBe('failed');

    // R-3: arm_wait in a selected external join proposal must land as draft (even when branchAssist='auto') and become waiting only after confirm
    const autoPlan = step(
      setup.state,
      {
        source: 'command',
        command: {
          type: 'plan.set_assist',
          planId: setup.state.id,
          branchAssist: 'auto',
          joinAssist: 'auto',
        },
      },
      setup.ctx,
    ).state;
    const waitProposed = step(
      autoPlan,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: setup.planner.id,
          proposal: {
            summary: '汇合后等待人工输入再执行',
            steps: [
              {
                kind: 'propose_join',
                tempId: 'j_wait',
                title: '等待前后端',
                dependsOn: [setup.workA.id, setup.workB.id],
              },
              {
                kind: 'arm_wait',
                parentNodeId: 'j_wait' as PlanNodeId,
                wait: { waitId: 'w1', label: '等待确认清单', reason: '人工核验', status: 'armed' },
              },
            ],
          },
        },
      },
      setup.ctx,
    );
    const draftWaitNode = waitProposed.state.nodes.find((n) => n.kind === 'wait');
    const draftWaitEdge = waitProposed.state.edges.find((e) => e.to === draftWaitNode?.id);
    expect(draftWaitNode?.draft).toBe(true);
    expect(draftWaitNode?.status).toBe('draft');
    expect(draftWaitEdge?.draft).toBe(true);

    const confirmedWait = step(
      waitProposed.state,
      {
        source: 'command',
        command: {
          type: 'plan.branch_confirm',
          planId: setup.state.id,
          planNodeIds: [draftWaitNode!.id],
        },
      },
      setup.ctx,
    );
    const activeWait = confirmedWait.state.nodes.find((n) => n.id === draftWaitNode!.id);
    expect(activeWait?.draft).toBe(false);
    expect(activeWait?.status).toBe('waiting');

    // R-4: Bare request_human without value='join'|'reference' options must NOT mark planner as succeeded
    const bareClarify = step(
      setup.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: setup.planner.id,
          proposal: {
            summary: '需要确认',
            steps: [{ kind: 'request_human', prompt: '请确认如何继续' }],
          },
        },
      },
      setup.ctx,
    );
    expect(bareClarify.state.nodes.find((n) => n.id === setup.planner.id)?.status).toBe('failed');
    expect(bareClarify.state.plannerProgressByAnchor?.[setup.planner.id]?.kind).toBe('failed');

    // R-5: Explicit reference prompt rejecting propose_join even without resolvedSelectionIntent
    const refPromptSetup = setupMultiSelectPlan();
    const refWithPlannerNote = step(
      refPromptSetup.state,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: refPromptSetup.state.id,
          kind: 'planner',
          title: '仅参考总结',
          goal: '仅参考这两个节点内容起草文档，不需要等待完成',
          draft: false,
          sourceRefs: { nodeIds: [refPromptSetup.workA.id, refPromptSetup.workB.id], materialIds: [] },
        },
      },
      refPromptSetup.ctx,
    );
    const refPlanner = refWithPlannerNote.state.nodes.find((n) => n.title === '仅参考总结')!;
    const refMismatch = step(
      refWithPlannerNote.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: refPlanner.id,
          proposal: {
            summary: '误建汇合',
            steps: [
              {
                kind: 'propose_join',
                tempId: 'j_bad',
                title: '错误汇合',
                dependsOn: [refPromptSetup.workA.id, refPromptSetup.workB.id],
              },
              {
                kind: 'propose_branch',
                parentNodeId: 'j_bad' as PlanNodeId,
                title: '下游',
                goal: '执行',
              },
            ],
          },
        },
      },
      refPromptSetup.ctx,
    );
    expect(refMismatch.state.nodes).toHaveLength(refWithPlannerNote.state.nodes.length);
    expect(refMismatch.state.nodes.find((n) => n.id === refPlanner.id)?.status).toBe('failed');
  });
});

describe('规划接力', () => {
  function chain(auto = true) {
    const { state, workA, ctx } = setupMultiSelectPlan({ branchAssist: 'auto' });
    let current = state;
    const send = (input: PlanInput) => {
      const res = step(current, input, ctx);
      current = res.state;
      return res;
    };
    const planId = state.id;
    const set = (id: PlanNodeId, enabled = true) =>
      send({
        source: 'command',
        command: {
          type: 'plan.branch_patch',
          planId,
          planNodeId: id,
          relay: enabled ? { prompt: '按目标继续', auto } : null,
        },
      });
    const finish = (id: PlanNodeId) =>
      send({
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: id,
          workId: asWorkId('w' + id),
          workStatus: 'completed',
        },
      });
    const plan = (id: PlanNodeId, title?: string) =>
      send({
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: id,
          intent: 'task',
          proposal: {
            summary: title ?? '无需后续工作，已通过',
            steps: title
              ? [{ kind: 'propose_branch', title, goal: title, parentNodeId: id, agentId: asAgentId('dev') }]
              : [{ kind: 'reply', markdown: '已通过' }],
          },
        },
      });
    send({
      source: 'command',
      command: {
        type: 'plan.branch_add',
        planId,
        parentNodeId: workA.id,
        kind: 'work',
        title: '归档',
        draft: false,
      },
    });
    const pick = (title: string) => current.nodes.find((n) => n.title === title)!;
    const relay = (id: PlanNodeId) => current.nodes.find((n) => n.relay?.source === id)!;
    set(workA.id);
    return { send, source: workA.id, set, finish, plan, pick, relay, get: () => current };
  }
  it('[PLAN-R05] [PLAN-R06] creates once and restores the original successor on removal', () => {
    const c = chain();
    const id = c.relay(c.source).id;
    c.set(c.source);
    expect(c.relay(c.source).id).toBe(id);
    c.set(c.source, false);
    expect(c.get().edges.some((e) => e.from === c.source && e.to === c.pick('归档').id)).toBe(true);
  });
  it('[PLAN-R06] removes a legacy orphan by its own id and prevents new orphans when deleting a draft', () => {
    const c = chain();
    const planId = c.get().id;
    const source = c.pick('未选中分支').id;
    const before = c.get();
    c.set(source);
    const relay = c.relay(source);
    const remove = (planNodeId: PlanNodeId): PlanInput => ({
      source: 'command',
      command: { type: 'plan.branch_remove', planId, planNodeId, by: 'human' },
    });
    const prior = c.get();
    const deleted = c.send(remove(source));
    expect(deleted.state.nodes).toEqual(before.nodes.filter((n) => n.id !== source));
    expect(deleted.state.edges).toEqual(before.edges);
    // Replay a historical source deletion which did not include the pending relay.
    const orphan = planDecider.evolve(prior, {
      ...deleted.events[0]!,
      type: 'plan.branch_removed',
      payload: { planNodeId: source, archived: false },
    });
    expect(orphan.nodes).toContainEqual(relay);
    const rechecked = step(
      orphan,
      {
        source: 'command',
        command: { type: 'plan.set_settings', planId, settings: { maxRelayRounds: 42 } },
      },
      makeCtx(),
    );
    expect(rechecked.state.nodes).toContainEqual(relay);
    const clean = step(orphan, remove(relay.id), makeCtx());
    expect(clean.state.nodes).toEqual(deleted.state.nodes);
    expect(clean.state.edges).toEqual(deleted.state.edges);
    expect(clean.effects).toEqual([{ kind: 'release_plan_locks', planId, planNodeId: relay.id }]);
    const linked = step(
      orphan,
      {
        source: 'command',
        command: {
          type: 'plan.edge_add',
          planId,
          fromNodeId: relay.id,
          toNodeId: c.pick('归档').id,
        },
      },
      makeCtx(),
    );
    expect(planDecider.decide(linked.state, remove(relay.id), makeCtx())).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('下游依赖') },
    });
  });

  it('[PLAN-R06] restores a shared join on direct removal and cleans up a removed join’s own relay', () => {
    const c = chain();
    const planId = c.get().id;
    const other = c.pick('后端开发').id;
    const relayId = c.relay(c.source).id;
    c.send({
      source: 'command',
      command: {
        type: 'plan.join_add',
        planId,
        title: '复核',
        dependsOn: [c.source, other],
        draft: true,
      },
    });
    const join = c.pick('复核');
    expect(join).toMatchObject({ dependsOn: [relayId, other] });
    c.send({
      source: 'command',
      command: { type: 'plan.branch_remove', planId, planNodeId: relayId, by: 'human' },
    });
    expect(c.pick('复核')).toMatchObject({ dependsOn: [c.source, other], draft: true });
    expect(
      c
        .get()
        .edges.filter((e) => e.to === join.id)
        .map((e) => e.from),
    ).toEqual([c.source, other]);
    expect(c.get().edges.some((e) => e.from === c.source && e.to === c.pick('归档').id)).toBe(true);
    c.set(join.id);
    c.send({ source: 'command', command: { type: 'plan.join_remove', planId, planNodeId: join.id } });
    expect(c.get().nodes.some((n) => n.relay || n.id === join.id)).toBe(false);
  });

  it('[PLAN-R06] stops only the confirmed relay awaiting clarification and ignores late replies', () => {
    const c = chain();
    const source = c.pick('后端开发').id;
    c.set(source);
    const id = c.relay(source).id;
    c.finish(source);
    const run = makeAssistantNodeRunId(c.get().id, id);
    const request = c.get().assistantRequests![run]!;
    c.send({
      source: 'signal',
      signal: {
        type: 'planner.proposed',
        anchorNodeId: id,
        intent: 'task',
        proposal: {
          summary: '交付范围',
          steps: [
            {
              kind: 'request_human',
              prompt: '请确认本轮交付范围',
              options: [{ label: '全部' }, { label: '部分' }],
            },
          ],
        },
      },
    });
    const before = c.get();
    expect(c.relay(source)).toMatchObject({
      status: 'awaiting_approval',
      plannerProgress: { kind: 'clarifying' },
    });
    const command = { type: 'plan.branch_remove', planId: before.id, planNodeId: id, by: 'human' } as const;
    const confirmed = { ...command, expectedSeq: before.lastSeq };
    const remove = (
      state: PlanState,
      cmd: Extract<PlanInput, { source: 'command' }>['command'] = confirmed,
    ) => planDecider.decide(state, { source: 'command', command: cmd }, makeCtx());
    expect(remove(before, command).ok).toBe(false);
    expect(remove(before, { ...confirmed, by: 'assistant' })).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    expect(remove(before, { ...confirmed, expectedSeq: before.lastSeq - 1 })).toMatchObject({
      ok: false,
      error: { code: 'STALE_VIEW' },
    });
    const other = c.pick('未选中分支');
    for (const link of [
      { relayOwner: id },
      { plannerDraftOrigin: { anchorNodeId: id, requestSeq: 1 } },
      { sourceRefs: { nodeIds: [id], materialIds: [] } },
    ]) {
      expect(
        remove({ ...before, nodes: before.nodes.map((n) => (n.id === other.id ? { ...n, ...link } : n)) }),
      ).toMatchObject({ ok: false, error: { message: expect.stringContaining('关联节点') } });
    }
    expect(
      remove({ ...before, edges: [...before.edges, { ...before.edges[0]!, from: id, to: other.id }] }).ok,
    ).toBe(false);
    const stopped = step(
      { ...before, assistantRequests: { [run]: request } },
      { source: 'command', command: confirmed },
      makeCtx(),
    );
    expect(stopped.effects).toContainEqual(
      expect.objectContaining({
        kind: 'abort_assistant_planner',
        anchorNodeId: id,
        requestSeq: request.requestSeq,
      }),
    );
    expect(stopped.state.assistantRequests?.[run]).toBeUndefined();
    const deleted = c.send({ source: 'command', command: confirmed });
    expect(deleted.state.nodes).toEqual(before.nodes.filter((n) => n.id !== id));
    expect(deleted.state.edges).toEqual(before.edges.filter((e) => e.to !== id));
    expect(deleted.state.plannerProgressByAnchor?.[id]).toBeUndefined();
    expect(deleted.state.relayRounds).toEqual(before.relayRounds);
    expect(deleted.effects).toEqual([{ kind: 'release_plan_locks', planId: before.id, planNodeId: id }]);
    expect(
      c.send({
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: id,
          requestSeq: request.requestSeq,
          proposal: { summary: '迟到', steps: [{ kind: 'propose_branch', title: '迟到', goal: '迟到' }] },
        },
      }).events,
    ).toEqual([]);
  });
  it('[PLAN-R06] refuses to orphan dependent work or delete a running relay', () => {
    const c = chain();
    const planId = c.get().id;
    const remove = (planNodeId: PlanNodeId) =>
      planDecider.decide(
        c.get(),
        {
          source: 'command',
          command: { type: 'plan.branch_remove', planId, planNodeId, by: 'human', archiveOnly: false },
        },
        makeCtx(),
      );
    expect(remove(c.source)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('下游') },
    });
    const id = c.relay(c.source).id;
    c.finish(c.source);
    expect(remove(id)).toMatchObject({ ok: false, error: { message: expect.stringContaining('尚未触发') } });
  });
  it('[PLAN-R04] holds downstream while a relay draft waits for confirmation', () => {
    const c = chain(false);
    c.finish(c.source);
    c.plan(c.relay(c.source).id, '编写');
    expect(c.pick('编写').draft).toBe(true);
    expect(c.pick('归档').status).toBe('pending');
  });
  it('[PLAN-R11] leaves an explicit main branch merge for human confirmation', () => {
    const c = chain();
    c.finish(c.source);
    const anchorNodeId = c.relay(c.source).id;
    c.send({
      source: 'signal',
      signal: {
        type: 'planner.proposed',
        anchorNodeId,
        intent: 'task',
        proposal: {
          summary: '合回',
          steps: [
            { kind: 'propose_branch_fork', tempId: 'fork', title: '隔离分支' },
            {
              kind: 'propose_branch_merge',
              title: '合入主干',
              targetBranch: 'main',
              dependsOn: ['fork' as PlanNodeId],
            },
          ],
        },
      },
    });
    expect(c.pick('合入主干').draft).toBe(true);
    expect(c.pick('归档').status).toBe('pending');
  });
  it('[PLAN-R07] does not release downstream until nested work finishes', () => {
    const c = chain();
    expect(c.finish(c.source).effects.filter((e) => e.kind === 'run_planner')).toHaveLength(1);
    const r = c.relay(c.source).id;
    c.plan(r, '编写');
    const child = c.pick('编写');
    expect(child.draft).toBe(false);
    c.set(child.id);
    c.finish(child.id);
    expect(c.pick('归档').status).toBe('pending');
    const inner = c.relay(child.id).id;
    c.plan(inner, '复验');
    expect(c.pick('归档').status).toBe('pending');
    const verify = c.pick('复验');
    expect(c.finish(verify.id).effects.filter((e) => e.kind === 'spawn_work')).toHaveLength(1);
    expect(c.finish(verify.id).effects.filter((e) => e.kind === 'spawn_work')).toHaveLength(0);
  });
});

import type { IdKind, IdOf, PlanState } from '@nan-studio/protocol';
import { asLockBucketId, asPlanId, asWorkspaceId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { planCompletion } from './completion.js';
import { type PlanInput, planDecider } from './decider.js';

function makeCtx(): DecideContext {
  let i = 0;
  return {
    nowMs: 20_000,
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

function createPlan(ctx: DecideContext): PlanState {
  return step(
    planDecider.initial,
    {
      source: 'command',
      command: {
        type: 'plan.create',
        planId: asPlanId('plan_locks'),
        scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws_1') },
        title: 'Lock Plan',
        goal: 'Verify lock nodes',
      },
    },
    ctx,
  ).state;
}

describe('planDecider resource lock nodes', () => {
  it('[PLAN-C06] supports lock_acquire/lock_release lifecycle, manual release, and plan.close cleanup', () => {
    const ctx = makeCtx();
    const base = createPlan(ctx);

    const added = step(
      base,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          kind: 'lock_acquire',
          title: '申请 dev-47220',
          lockIds: ['dev-47220'],
          draft: false,
        },
      },
      ctx,
    );
    const lockNode = added.state.nodes.find((n) => n.kind === 'lock_acquire')!;
    expect(lockNode).toBeDefined();
    expect(added.effects.some((e) => e.kind === 'execute_lock_acquire' && e.planNodeId === lockNode.id)).toBe(
      true,
    );

    const waiting = step(
      added.state,
      {
        source: 'signal',
        signal: {
          type: 'lock_acquire.synced',
          planNodeId: lockNode.id,
          nodeStatus: 'waiting',
          waitingBucket: asLockBucketId('res:global:dev-47220'),
          queuePosition: 1,
          holderSummary: '其他任务',
        },
      },
      ctx,
    );
    const waitNode = waiting.state.nodes.find((n) => n.id === lockNode.id)!;
    expect(waitNode.status).toBe('waiting');
    expect(waitNode.kind === 'lock_acquire' && waitNode.queuePosition).toBe(1);

    const manualRel = step(
      waiting.state,
      {
        source: 'command',
        command: {
          type: 'plan.lock_release_manual',
          planId: base.id,
          planNodeId: lockNode.id,
        },
      },
      ctx,
    );
    expect(
      manualRel.effects.some((e) => e.kind === 'release_plan_locks' && e.planNodeId === lockNode.id),
    ).toBe(true);

    const closed = step(
      manualRel.state,
      {
        source: 'command',
        command: { type: 'plan.close', planId: base.id, status: 'done' },
      },
      ctx,
    );
    expect(closed.effects.some((e) => e.kind === 'release_plan_locks' && !e.planNodeId)).toBe(true);
  });

  it('[PLAN-C07] syncs implicit lockWaitBucket metadata on execution nodes', () => {
    const ctx = makeCtx();
    const base = createPlan(ctx);

    const added = step(
      base,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          kind: 'run',
          title: '受锁保护对话',
          draft: false,
        },
      },
      ctx,
    );
    const runNode = added.state.nodes.find((n) => n.kind === 'run')!;
    const waiting = step(
      added.state,
      {
        source: 'signal',
        signal: {
          type: 'node.lock_wait',
          planNodeId: runNode.id,
          lockWaitBucket: asLockBucketId('res:global:dev-47220'),
          lockQueuePosition: 2,
          lockHolderSummary: 'PID 999',
        },
      },
      ctx,
    );
    const updated = waiting.state.nodes.find((n) => n.id === runNode.id)!;
    expect(updated.lockWaitBucket).toBe('res:global:dev-47220');
    expect(updated.lockQueuePosition).toBe(2);
    expect(updated.lockHolderSummary).toBe('PID 999');

    const cleared = step(
      waiting.state,
      {
        source: 'signal',
        signal: {
          type: 'node.lock_wait',
          planNodeId: runNode.id,
          lockWaitBucket: null,
        },
      },
      ctx,
    );
    expect(cleared.state.nodes.find((n) => n.id === runNode.id)?.lockWaitBucket).toBeUndefined();
  });
});

it('[PLAN-P16] closes an empty plan only at the checked revision and blocks an unfinished draft', () => {
  const ctx = makeCtx();
  const base = createPlan(ctx);
  const close = {
    source: 'command',
    command: { type: 'plan.close', planId: base.id, status: 'done', expectedSeq: base.lastSeq },
  } as const;
  expect(planCompletion(base)).toEqual({ completedWorks: 0, locks: [], issues: [] });
  expect(step(base, close, ctx).state.status).toBe('done');
  const changed = step(
    base,
    {
      source: 'command',
      command: { type: 'plan.branch_add', planId: base.id, kind: 'work', title: '检查订单', draft: true },
    },
    ctx,
  ).state;
  expect(planDecider.decide(changed, close, ctx)).toMatchObject({ ok: false, error: { code: 'STALE_VIEW' } });
  expect(
    planDecider.decide(
      changed,
      { ...close, command: { ...close.command, expectedSeq: changed.lastSeq } },
      ctx,
    ),
  ).toMatchObject({ ok: false, error: { code: 'INVALID_STATE_TRANSITION' } });
  expect(planCompletion(changed).issues.map((i) => i.reason)).toEqual(['草稿待确认']);
});
it('[PLAN-P17] [WORK-H03] [WORK-H04] attaches two pending relays without executing, preserves dependency on input removal and rejects stale changes', () => {
  const ctx = makeCtx();
  const base = createPlan(ctx);
  const command = {
    type: 'plan.branch_add',
    planId: base.id,
    kind: 'work',
    title: '资料核对',
    draft: true,
    detached: true,
    expectedSeq: base.lastSeq,
    relayChain: [{ prompt: '第一棒' }, { prompt: '第二棒' }],
  } as const;
  const created = step(base, { source: 'command', command }, ctx);
  const plan = created.state;
  expect(created.effects).toEqual([]);
  const relays = plan.nodes.filter((n) => n.relay);
  expect(relays.map((n) => n.status)).toEqual(['pending', 'pending']);
  expect(relays[1]?.relay?.source).toBe(relays[0]?.id);
  expect(planCompletion(plan).issues.map((i) => i.reason)).toEqual([
    '草稿待确认',
    '接力待触发',
    '接力待触发',
  ]);
  const patch = {
    source: 'command',
    command: {
      type: 'plan.branch_patch',
      planId: base.id,
      expectedSeq: plan.lastSeq,
      planNodeId: relays[0]!.id,
      relay: { prompt: '最后一棒', includeOutput: false, includeMaterials: false },
    },
  } as const;
  const changed = step(plan, patch, ctx);
  expect(changed.effects).toEqual([]);
  expect(changed.state.nodes.find((n) => n.id === relays[1]?.id)?.relay).toMatchObject({
    source: relays[0]?.id,
    settings: patch.command.relay,
  });
  expect(changed.state.edges).toEqual(plan.edges);
  expect(planDecider.decide(changed.state, patch, ctx)).toMatchObject({
    ok: false,
    error: { code: 'STALE_VIEW' },
  });
  const remove = {
    source: 'command',
    command: {
      type: 'plan.branch_remove',
      planId: base.id,
      expectedSeq: changed.state.lastSeq,
      planNodeId: relays[1]!.id,
      by: 'human',
    },
  } as const;
  expect(step(changed.state, remove, ctx).state.nodes.filter((n) => n.relay)).toHaveLength(1);
});

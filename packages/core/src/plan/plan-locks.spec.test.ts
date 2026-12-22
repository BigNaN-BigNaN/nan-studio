import type { IdKind, IdOf, PlanState } from '@nan-studio/protocol';
import { asLockBucketId, asPlanId, asWorkspaceId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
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
    const rootId = base.nodes.find((n) => n.kind === 'root')!.id;

    const added = step(
      base,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          parentNodeId: rootId,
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
    const rootId = base.nodes.find((n) => n.kind === 'root')!.id;

    const added = step(
      base,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          parentNodeId: rootId,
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

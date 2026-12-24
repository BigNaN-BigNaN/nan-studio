import {
  asLockBucketId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asTurnId,
  asWorkspaceId,
  BUILTIN_RESOURCE_LOCK_RULES,
  formatWorkspaceBranchName,
  getEffectiveWorkspaceResourceLocks,
  type ResourceLockRule,
  resolveResourceLockSpec,
  resolveResourceLockSpecStrict,
  validateWorkspaceLocksConfig,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  detectLockWaitCycle,
  initialLockSnapshot,
  lockSchedulerDecider,
  ownerKeyOf,
  sortLockSpecsDeterministically,
} from './decider.js';

function applySignals(signals: readonly Parameters<typeof lockSchedulerDecider.decide>[1][]) {
  let state = initialLockSnapshot;
  const allEffects = [];
  let nowMs = 1000;
  for (const sig of signals) {
    const res = lockSchedulerDecider.decide(state, sig, {
      nowMs: ++nowMs,
      newId: (k) => `${k}_${nowMs}` as never,
    });
    if (!res.ok) throw new Error(res.error.message);
    for (const ev of res.value) {
      state = lockSchedulerDecider.evolve(state, ev);
      allEffects.push(...lockSchedulerDecider.react(state, ev));
    }
  }
  return { state, effects: allEffects };
}

describe('lockSchedulerDecider and resource lock specs', () => {
  it('[GIT-Q05] keeps the next turn independent of late cancel and respects capacity after shrink', () => {
    const bucket = asLockBucketId('res:ws:quota');
    const first = { kind: 'run', runId: asRunId('r'), turnId: asTurnId('first') } as const;
    const second = { ...first, turnId: asTurnId('second') };
    const other = { ...first, runId: asRunId('other') };
    const waiting = { ...first, runId: asRunId('waiting') };
    const signals = [first, second, other, waiting].map(
      (owner) => ({ type: 'lock.request', bucket, owner, capacity: 3 }) as const,
    );
    const shrunk = [
      ...signals,
      { type: 'lock.set_capacity', bucket, capacity: 1 } as const,
      { type: 'lock.cancel', owner: first } as const,
      { type: 'lock.cancel', owner: first } as const,
    ];
    const after = applySignals(shrunk).state.buckets[bucket];
    expect(after?.holders.map((holder) => holder.owner)).toEqual([second, other]);
    expect(after?.waiters.map((waiter) => waiter.owner)).toEqual([waiting]);
    const advanced = applySignals([
      ...shrunk,
      { type: 'lock.cancel', owner: other },
      { type: 'lock.cancel', owner: second },
    ]).state.buckets[bucket];
    expect(advanced?.holders.map((holder) => holder.owner)).toEqual([waiting]);
    expect(advanced?.waiters).toEqual([]);
  });

  it('[WS-R02] keeps core free of hardcoded project locks and allows free workspace/global rules', () => {
    expect(BUILTIN_RESOURCE_LOCK_RULES).toEqual([]);
    const globalLocks: readonly ResourceLockRule[] = [
      { id: 'browser-pool', scope: 'global', capacity: 3, enabled: true },
    ];
    const ws: WorkspaceConfig = {
      id: asWorkspaceId('ws_1'),
      title: 'Test WS',
      rootPath: '/repo',
      isolation: 'serial',
      resourceLocksEnabled: true,
      globalLockRefs: ['browser-pool'],
      resourceLocks: [{ id: 'db-migrate', scope: 'workspace', capacity: 1, enabled: true }],
    };

    const rules = getEffectiveWorkspaceResourceLocks(ws, { includeDisabled: true, globalLocks });
    expect(rules.map((r) => `${r.scope}:${r.id}:${r.capacity}`)).toEqual([
      'workspace:db-migrate:1',
      'global:browser-pool:3',
    ]);

    const privateSpec = resolveResourceLockSpec('db-migrate', ws, globalLocks);
    expect(privateSpec.scope).toBe('workspace');
    expect(privateSpec.capacity).toBe(1);
    expect(privateSpec.bucket).toBe('res:ws_1:db-migrate');

    const globalSpec = resolveResourceLockSpec('browser-pool', ws, globalLocks);
    expect(globalSpec.scope).toBe('global');
    expect(globalSpec.capacity).toBe(3);
    expect(globalSpec.bucket).toBe('res:global:browser-pool');

    // No special hardcoding for legacy dev-47220 name
    const legacySpec = resolveResourceLockSpec('dev-47220', ws, globalLocks);
    expect(legacySpec.scope).toBe('workspace');
    expect(legacySpec.bucket).toBe('res:ws_1:dev-47220');
  });

  it('[WS-R04] enforces global lock validation, ambiguity errors, scale-down preservation, and scale-up wakeup', () => {
    const globalLocks: readonly ResourceLockRule[] = [
      { id: 'gpu', scope: 'global', capacity: 2, enabled: true },
    ];
    const badOverrideWs: WorkspaceConfig = {
      id: asWorkspaceId('ws_bad'),
      title: 'Bad WS',
      rootPath: '/bad',
      isolation: 'serial',
      resourceLocks: [{ id: 'gpu', scope: 'global', capacity: 99 }],
      globalLockRefs: ['missing-lock'],
    };
    const errs = validateWorkspaceLocksConfig(badOverrideWs, globalLocks);
    expect(errs.length).toBe(2);
    expect(errs.some((e) => e.includes('禁止在本地定义或覆盖全局锁'))).toBe(true);
    expect(errs.some((e) => e.includes('不存在的全局锁'))).toBe(true);

    // Same-name private lock + global lock ref requires explicit scope prefix
    const ambWs: WorkspaceConfig = {
      id: asWorkspaceId('ws_amb'),
      title: 'Amb WS',
      rootPath: '/amb',
      isolation: 'serial',
      globalLockRefs: ['gpu'],
      resourceLocks: [{ id: 'gpu', scope: 'workspace', capacity: 1 }],
    };
    const ambRes = resolveResourceLockSpecStrict('gpu', ambWs, globalLocks);
    expect(ambRes.ok).toBe(false);
    expect(resolveResourceLockSpecStrict('global:gpu', ambWs, globalLocks).ok).toBe(true);
    expect(resolveResourceLockSpecStrict('workspace:gpu', ambWs, globalLocks).ok).toBe(true);

    // Scale-down preserves existing holders; new requests queue until holders < new capacity
    const bucket = asLockBucketId('res:global:gpu');
    const r1 = { kind: 'run' as const, runId: asRunId('r1') };
    const r2 = { kind: 'run' as const, runId: asRunId('r2') };
    const r3 = { kind: 'run' as const, runId: asRunId('r3') };
    const r4 = { kind: 'run' as const, runId: asRunId('r4') };

    const scaledDown = applySignals([
      { type: 'lock.request', bucket, owner: r1, capacity: 2 },
      { type: 'lock.request', bucket, owner: r2, capacity: 2 },
      { type: 'lock.set_capacity', bucket, capacity: 1 },
      { type: 'lock.request', bucket, owner: r3, capacity: 1 },
    ]);
    expect(scaledDown.state.buckets[bucket]?.capacity).toBe(1);
    expect(scaledDown.state.buckets[bucket]?.holders.map((h) => h.ownerKey)).toEqual([
      ownerKeyOf(r1),
      ownerKeyOf(r2),
    ]);
    expect(scaledDown.state.buckets[bucket]?.waiters.map((w) => w.ownerKey)).toEqual([ownerKeyOf(r3)]);

    // Release one holder: still at 1 == capacity(1), so r3 must remain queued
    const afterOneRel = applySignals([
      { type: 'lock.request', bucket, owner: r1, capacity: 2 },
      { type: 'lock.request', bucket, owner: r2, capacity: 2 },
      { type: 'lock.set_capacity', bucket, capacity: 1 },
      { type: 'lock.request', bucket, owner: r3, capacity: 1 },
      { type: 'lock.request', bucket, owner: r4, capacity: 1 },
      { type: 'lock.release', bucket, owner: r1 },
    ]);
    expect(afterOneRel.state.buckets[bucket]?.holders.map((h) => h.ownerKey)).toEqual([ownerKeyOf(r2)]);
    expect(afterOneRel.state.buckets[bucket]?.waiters).toHaveLength(2);

    // Scale-up wakes FIFO waiter immediately
    const scaledUp = applySignals([
      { type: 'lock.request', bucket, owner: r1, capacity: 1 },
      { type: 'lock.request', bucket, owner: r2, capacity: 1 },
      { type: 'lock.request', bucket, owner: r3, capacity: 1 },
      { type: 'lock.set_capacity', bucket, capacity: 2 },
    ]);
    expect(scaledUp.state.buckets[bucket]?.holders.map((h) => h.ownerKey)).toEqual([
      ownerKeyOf(r1),
      ownerKeyOf(r2),
    ]);
    expect(scaledUp.state.buckets[bucket]?.waiters.map((w) => w.ownerKey)).toEqual([ownerKeyOf(r3)]);
  });

  it('[GIT-Q05] enforces capacity FIFO queueing, deterministic ordering, and cycle wait detection', () => {
    const sorted = sortLockSpecsDeterministically([
      { bucket: asLockBucketId('res:ws:z-lock'), capacity: 1 },
      { bucket: asLockBucketId('res:global:a-lock'), capacity: 2 },
      { bucket: asLockBucketId('res:ws:z-lock'), capacity: 1 },
    ]);
    expect(sorted.map((s) => s.bucket)).toEqual(['res:global:a-lock', 'res:ws:z-lock']);

    const bucketA = asLockBucketId('res:global:a');
    const bucketB = asLockBucketId('res:global:b');
    const r1 = { kind: 'run' as const, runId: asRunId('r1') };
    const r2 = { kind: 'run' as const, runId: asRunId('r2') };

    // r1 holds A and waits on B; r2 holds B and requests A -> cycle!
    const { state } = applySignals([
      { type: 'lock.request', bucket: bucketA, owner: r1, capacity: 1 },
      { type: 'lock.request', bucket: bucketB, owner: r2, capacity: 1 },
      { type: 'lock.request', bucket: bucketB, owner: r1, capacity: 1 },
    ]);
    const cycle = detectLockWaitCycle(state, ownerKeyOf(r2), bucketA, [bucketB]);
    expect(cycle).not.toBeNull();
    expect(cycle).toContain(bucketA);
    expect(cycle).toContain(ownerKeyOf(r1));
  });

  it('[GIT-Q06] [PLAN-C09] force_release increments generation so late releases from evicted holder are ignored', () => {
    const bucket = asLockBucketId('res:global:browser-pool');
    const holder = {
      kind: 'plan_node' as const,
      planId: asPlanId('p1'),
      planNodeId: asPlanNodeId('n1'),
    };
    const waiter = { kind: 'external' as const, leaseToken: 'tok_2', label: 'browser-2' };

    const { state: s1 } = applySignals([{ type: 'lock.request', bucket, owner: holder, capacity: 1 }]);
    const oldGen = s1.buckets[bucket]!.holders[0]!.generation!;

    const { state: s2, effects } = applySignals([
      { type: 'lock.request', bucket, owner: holder, capacity: 1 },
      { type: 'lock.request', bucket, owner: waiter, capacity: 1 },
      { type: 'lock.force_release', bucket, ownerKey: ownerKeyOf(holder) },
    ]);
    expect(s2.buckets[bucket]?.holders.map((h) => h.ownerKey)).toEqual([ownerKeyOf(waiter)]);
    expect(s2.buckets[bucket]?.waiters).toHaveLength(0);
    expect(effects.some((e) => e.owner.kind === 'external' && e.owner.leaseToken === 'tok_2')).toBe(true);

    // Late release carrying the stale generation must NOT disturb the new holder
    const lateRes = lockSchedulerDecider.decide(
      s2,
      { type: 'lock.release', bucket, owner: holder, expectedGeneration: oldGen },
      { nowMs: 2000, newId: (k) => `${k}_x` as never },
    );
    expect(lateRes.ok).toBe(true);
    expect(lateRes.ok && lateRes.value).toHaveLength(0);
  });

  it('[GIT-M06] formats default branch names with workspace branchPrefix', () => {
    const ws: WorkspaceConfig = {
      id: asWorkspaceId('ws_p'),
      title: 'Prefix WS',
      rootPath: '/p',
      isolation: 'worktree',
      worktree: { branchPrefix: 'feat/ns' },
    };
    expect(formatWorkspaceBranchName(ws, 'abc-123')).toBe('feat/ns/abc-123');
    expect(formatWorkspaceBranchName({ ...ws, worktree: { branchPrefix: 'ns-' } }, 'abc-123')).toBe(
      'ns-abc-123',
    );
    expect(formatWorkspaceBranchName(undefined, 'abc-123')).toBe('plan/abc-123');
  });
});

import type { IdKind, IdOf } from '@nan-studio/protocol';
import { asLockBucketId, asWorkId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { lockSchedulerDecider } from './decider.js';

const ctx: DecideContext = {
  nowMs: 1000,
  newId: <K extends IdKind>(k: K): IdOf<K> => k as unknown as IdOf<K>,
};

describe('lockSchedulerDecider (T0)', () => {
  it('enforces FIFO capacity=1 queuing and grants next waiter on release (AC-W1, AC-W2)', () => {
    const bucket = asLockBucketId('res:ws1:unity');
    const w1 = { kind: 'work', workId: asWorkId('w1') } as const;
    const w2 = { kind: 'work', workId: asWorkId('w2') } as const;

    let s = lockSchedulerDecider.initial;
    const r1 = lockSchedulerDecider.decide(s, { type: 'lock.request', bucket, owner: w1, capacity: 1 }, ctx);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.value[0]?.type).toBe('lock.granted');
    s = r1.value.reduce(lockSchedulerDecider.evolve, s);

    const r2 = lockSchedulerDecider.decide(s, { type: 'lock.request', bucket, owner: w2, capacity: 1 }, ctx);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.value[0]?.type).toBe('lock.queued');
    s = r2.value.reduce(lockSchedulerDecider.evolve, s);

    const rel = lockSchedulerDecider.decide(s, { type: 'lock.release', bucket, owner: w1 }, ctx);
    expect(rel.ok).toBe(true);
    if (!rel.ok) return;
    expect(rel.value.map((e) => e.type)).toEqual(['lock.released', 'lock.granted']);
    expect(rel.value[1]?.owner).toEqual(w2);
  });
});

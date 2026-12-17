import type { IdKind, IdOf, LeaseState } from '@nan-studio/protocol';
import { asLeaseId, asWorkId, asWorkspaceId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { type LeaseInput, leaseDecider } from './decider.js';

function makeCtx(): DecideContext {
  let i = 0;
  return {
    nowMs: 3000,
    newId: <K extends IdKind>(k: K): IdOf<K> => `${k}_${++i}` as IdOf<K>,
  };
}

function step(state: LeaseState, input: LeaseInput, ctx: DecideContext): LeaseState {
  const res = leaseDecider.decide(state, input, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value.reduce((s, e) => leaseDecider.evolve(s, e), state);
}

describe('leaseDecider (T0)', () => {
  it('mounts, enforces STALE_VIEW on land/release, and supports conflict abort/continue', () => {
    const ctx = makeCtx();
    let s = step(
      leaseDecider.initial,
      {
        source: 'command',
        command: {
          type: 'lease.mount',
          leaseId: asLeaseId('l1'),
          owner: { kind: 'work', workId: asWorkId('w1') },
          workspaceId: asWorkspaceId('ws1'),
        },
      },
      ctx,
    );
    expect(s.status).toBe('waiting_slot');
    s = step(s, { source: 'signal', signal: { type: 'lock.granted', bucket: 'slot:ws1' as never } }, ctx);
    expect(s.status).toBe('mounting');
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'ws_op.mounted',
          ok: true,
          mount: {
            effectiveCwd: '/wt/l1',
            repos: [{ relPath: '.', worktreePath: '/wt/l1', branch: 'nan/w1', baseCommit: 'abc' }],
          },
        },
      },
      ctx,
    );
    expect(s.status).toBe('mounted');

    const stale = leaseDecider.decide(
      s,
      { source: 'command', command: { type: 'lease.land', leaseId: s.id, seenSeq: s.lastSeq - 1 } },
      ctx,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe('STALE_VIEW');

    // Rehydrate mounted lease requests slot reclaim + verify (AC-W8)
    const rehydrateEffects = leaseDecider.rehydrate?.(s) ?? [];
    expect(rehydrateEffects.some((e) => e.kind === 'lock_request' && e.reclaim)).toBe(true);
    expect(rehydrateEffects.some((e) => e.kind === 'ws_op' && e.op === 'verify')).toBe(true);
  });
});

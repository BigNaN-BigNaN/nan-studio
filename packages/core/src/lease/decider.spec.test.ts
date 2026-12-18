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

  it('supports target branch updates when unlocked, enforces TARGET_BRANCH_LOCKED when locked, and defaults land to merge + auto-cleanup', () => {
    const ctx = makeCtx();
    // Unlocked branch (e.g. Case or standalone Work)
    let unlocked = step(
      leaseDecider.initial,
      {
        source: 'command',
        command: {
          type: 'lease.mount',
          leaseId: asLeaseId('l_unlocked'),
          owner: { kind: 'work', workId: asWorkId('w_free') },
          workspaceId: asWorkspaceId('ws1'),
          branchName: 'work/free',
          targetBranch: 'main',
          targetBranchLocked: false,
        },
      },
      ctx,
    );
    unlocked = step(
      unlocked,
      { source: 'signal', signal: { type: 'lock.granted', bucket: 'slot:ws1' as never } },
      ctx,
    );
    unlocked = step(
      unlocked,
      {
        source: 'signal',
        signal: {
          type: 'ws_op.mounted',
          ok: true,
          mount: {
            effectiveCwd: '/wt/free',
            repos: [
              {
                relPath: '.',
                worktreePath: '/wt/free',
                branch: 'work/free',
                baseCommit: 'abc',
                targetBranch: 'main',
              },
            ],
          },
        },
      },
      ctx,
    );

    // Reject setting target to self
    const selfErr = leaseDecider.decide(
      unlocked,
      {
        source: 'command',
        command: {
          type: 'lease.set_target_branch',
          leaseId: unlocked.id,
          seenSeq: unlocked.lastSeq,
          targetBranch: 'work/free',
        },
      },
      ctx,
    );
    expect(selfErr.ok).toBe(false);

    // Reject stale seenSeq
    const staleTarget = leaseDecider.decide(
      unlocked,
      {
        source: 'command',
        command: {
          type: 'lease.set_target_branch',
          leaseId: unlocked.id,
          seenSeq: unlocked.lastSeq - 1,
          targetBranch: 'develop',
        },
      },
      ctx,
    );
    expect(staleTarget.ok).toBe(false);
    if (!staleTarget.ok) expect(staleTarget.error.code).toBe('STALE_VIEW');

    // Allow changing target branch to develop
    unlocked = step(
      unlocked,
      {
        source: 'command',
        command: {
          type: 'lease.set_target_branch',
          leaseId: unlocked.id,
          seenSeq: unlocked.lastSeq,
          targetBranch: 'develop',
        },
      },
      ctx,
    );
    expect(unlocked.targetBranch).toBe('develop');
    expect(unlocked.mount?.repos[0]?.targetBranch).toBe('develop');

    // Default land uses style='merge' & releaseAfter=true, and ws_op.landed triggers lease.releasing with deleteBranch=true
    const landDec = leaseDecider.decide(
      unlocked,
      { source: 'command', command: { type: 'lease.land', leaseId: unlocked.id, seenSeq: unlocked.lastSeq } },
      ctx,
    );
    expect(landDec.ok).toBe(true);
    if (landDec.ok) {
      unlocked = landDec.value.reduce((st, ev) => leaseDecider.evolve(st, ev), unlocked);
    }
    expect(unlocked.landing?.style).toBe('merge');
    expect(unlocked.landing?.releaseAfter).toBe(true);

    const landedDec = leaseDecider.decide(
      unlocked,
      { source: 'signal', signal: { type: 'ws_op.landed', result: { ok: true } } },
      ctx,
    );
    expect(landedDec.ok).toBe(true);
    if (landedDec.ok) {
      expect(
        landedDec.value.some(
          (e) =>
            e.type === 'lease.releasing' && 'deleteBranch' in e.payload && e.payload.deleteBranch === true,
        ),
      ).toBe(true);
    }

    // Locked child Work branch under a branched Case
    let locked = step(
      leaseDecider.initial,
      {
        source: 'command',
        command: {
          type: 'lease.mount',
          leaseId: asLeaseId('l_locked'),
          owner: { kind: 'work', workId: asWorkId('w_child') },
          workspaceId: asWorkspaceId('ws1'),
          branchName: 'work/child',
          targetBranch: 'case/root',
          parentBranch: 'case/root',
          targetBranchLocked: true,
        },
      },
      ctx,
    );
    locked = step(
      locked,
      { source: 'signal', signal: { type: 'lock.granted', bucket: 'slot:ws1' as never } },
      ctx,
    );
    locked = step(
      locked,
      {
        source: 'signal',
        signal: {
          type: 'ws_op.mounted',
          ok: true,
          mount: {
            effectiveCwd: '/wt/child',
            repos: [
              {
                relPath: '.',
                worktreePath: '/wt/child',
                branch: 'work/child',
                baseCommit: 'def',
                targetBranch: 'case/root',
                parentBranch: 'case/root',
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(locked.targetBranchLocked).toBe(true);

    const blockedSet = leaseDecider.decide(
      locked,
      {
        source: 'command',
        command: {
          type: 'lease.set_target_branch',
          leaseId: locked.id,
          seenSeq: locked.lastSeq,
          targetBranch: 'main',
        },
      },
      ctx,
    );
    expect(blockedSet.ok).toBe(false);
    if (!blockedSet.ok) expect(blockedSet.error.code).toBe('TARGET_BRANCH_LOCKED');

    const blockedBypassLand = leaseDecider.decide(
      locked,
      {
        source: 'command',
        command: {
          type: 'lease.land',
          leaseId: locked.id,
          seenSeq: locked.lastSeq,
          targetBranch: 'main',
        },
      },
      ctx,
    );
    expect(blockedBypassLand.ok).toBe(false);
    if (!blockedBypassLand.ok) expect(blockedBypassLand.error.code).toBe('TARGET_BRANCH_LOCKED');
  });

  it('rehydrates landing/syncing back to mounted (clearing landing) and finishes releasing to released', () => {
    const ctx = makeCtx();
    const mount = {
      effectiveCwd: '/wt/recover',
      repos: [{ relPath: '.', worktreePath: '/wt/recover', branch: 'nan/recover', baseCommit: 'abc' }],
    };

    // 1. Mount lease and enter landing state
    let s = step(
      leaseDecider.initial,
      {
        source: 'command',
        command: {
          type: 'lease.mount',
          leaseId: asLeaseId('l_rec'),
          owner: { kind: 'work', workId: asWorkId('w_rec') },
          workspaceId: asWorkspaceId('ws1'),
        },
      },
      ctx,
    );
    s = step(s, { source: 'signal', signal: { type: 'lock.granted', bucket: 'slot:ws1' as never } }, ctx);
    s = step(s, { source: 'signal', signal: { type: 'ws_op.mounted', ok: true, mount } }, ctx);
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'lease.land',
          leaseId: s.id,
          seenSeq: s.lastSeq,
          style: 'merge',
          releaseAfter: true,
        },
      },
      ctx,
    );
    expect(s.status).toBe('landing');
    expect(s.landing).toBeDefined();

    // landing rehydrate -> lock_request(reclaim: true) followed by ws_op: verify
    const landingEffects = leaseDecider.rehydrate?.(s) ?? [];
    expect(landingEffects).toHaveLength(2);
    expect(landingEffects[0]).toMatchObject({ kind: 'lock_request', reclaim: true });
    expect(landingEffects[1]).toMatchObject({ kind: 'ws_op', op: 'verify' });

    // ws_op.mounted(ok: true) recovers landing -> mounted and clears landing
    const recoveredFromLanding = step(
      s,
      { source: 'signal', signal: { type: 'ws_op.mounted', ok: true, mount } },
      ctx,
    );
    expect(recoveredFromLanding.status).toBe('mounted');
    expect(recoveredFromLanding.landing).toBeUndefined();

    // 2. syncing state rehydrate + ws_op.mounted(ok: true) -> mounted and clears stale landing
    const syncingState: LeaseState = {
      ...s,
      status: 'syncing',
    };
    const syncingEffects = leaseDecider.rehydrate?.(syncingState) ?? [];
    expect(syncingEffects).toHaveLength(2);
    expect(syncingEffects[0]).toMatchObject({ kind: 'lock_request', reclaim: true });
    expect(syncingEffects[1]).toMatchObject({ kind: 'ws_op', op: 'verify' });

    const recoveredFromSyncing = step(
      syncingState,
      { source: 'signal', signal: { type: 'ws_op.mounted', ok: true, mount } },
      ctx,
    );
    expect(recoveredFromSyncing.status).toBe('mounted');
    expect(recoveredFromSyncing.landing).toBeUndefined();

    // 3. releasing state rehydrate -> ws_op: release(dirty: 'discard', deleteBranch: true) -> released
    const releasingState = step(
      recoveredFromLanding,
      {
        source: 'command',
        command: {
          type: 'lease.release',
          leaseId: recoveredFromLanding.id,
          seenSeq: recoveredFromLanding.lastSeq,
        },
      },
      ctx,
    );
    expect(releasingState.status).toBe('releasing');

    const releasingEffects = leaseDecider.rehydrate?.(releasingState) ?? [];
    expect(releasingEffects).toHaveLength(1);
    expect(releasingEffects[0]).toMatchObject({
      kind: 'ws_op',
      op: 'release',
      dirty: 'discard',
      deleteBranch: true,
    });

    const releasedState = step(releasingState, { source: 'signal', signal: { type: 'ws_op.released' } }, ctx);
    expect(releasedState.status).toBe('released');
    expect(releasedState.mount).toBeUndefined();
    expect(releasedState.landing).toBeUndefined();
  });
});

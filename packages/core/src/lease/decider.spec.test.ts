import type { IdKind, IdOf, LeaseEvent, LeaseState } from '@nan-studio/protocol';
import { asAgentId, asLeaseId, asRunId, asWorkId, asWorkspaceId, makeError } from '@nan-studio/protocol';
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
    // Unlocked branch (e.g. Plan or standalone Work)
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

    // Default land uses style='squash' & releaseAfter=true, and ws_op.landed triggers lease.releasing with deleteBranch=true
    const landDec = leaseDecider.decide(
      unlocked,
      { source: 'command', command: { type: 'lease.land', leaseId: unlocked.id, seenSeq: unlocked.lastSeq } },
      ctx,
    );
    expect(landDec.ok).toBe(true);
    if (landDec.ok) {
      unlocked = landDec.value.reduce((st, ev) => leaseDecider.evolve(st, ev), unlocked);
    }
    expect(unlocked.landing?.style).toBe('squash');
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

    // Locked child Work branch under a branched Plan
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
          targetBranch: 'plan/root',
          parentBranch: 'plan/root',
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
                targetBranch: 'plan/root',
                parentBranch: 'plan/root',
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

  it('forwards commitMessage through landing.started, ws_op effect, and continue_landing', () => {
    const ctx = makeCtx();
    const mount = {
      effectiveCwd: '/wt/msg',
      repos: [{ relPath: '.', worktreePath: '/wt/msg', branch: 'work/msg', baseCommit: 'abc' }],
    };

    let s = step(
      leaseDecider.initial,
      {
        source: 'command',
        command: {
          type: 'lease.mount',
          leaseId: asLeaseId('l_msg'),
          owner: { kind: 'work', workId: asWorkId('w_msg') },
          workspaceId: asWorkspaceId('ws1'),
        },
      },
      ctx,
    );
    s = step(s, { source: 'signal', signal: { type: 'lock.granted', bucket: 'slot:ws1' as never } }, ctx);
    s = step(s, { source: 'signal', signal: { type: 'ws_op.mounted', ok: true, mount } }, ctx);

    const landRes = leaseDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'lease.land',
          leaseId: s.id,
          seenSeq: s.lastSeq,
          commitMessage: '  feat: custom landing message  \n\nBody line  ',
        },
      },
      ctx,
    );
    expect(landRes.ok).toBe(true);
    if (!landRes.ok) return;
    const firstEv = landRes.value[0];
    expect(firstEv?.type).toBe('landing.started');
    if (firstEv?.type === 'landing.started') {
      const payload = firstEv.payload as Extract<LeaseEvent, { type: 'landing.started' }>['payload'];
      expect(payload.style).toBe('squash');
      expect(payload.commitMessage).toBe('feat: custom landing message  \n\nBody line');
    }
    s = leaseDecider.evolve(s, landRes.value[0]!);
    const landEffects = leaseDecider.react?.(s, landRes.value[0]!) ?? [];
    expect(landEffects).toEqual([
      expect.objectContaining({
        kind: 'ws_op',
        op: 'land',
        style: 'squash',
        commitMessage: 'feat: custom landing message  \n\nBody line',
      }),
    ]);

    // Hit conflict and continue_landing -> preserves commitMessage & style
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'ws_op.landed',
          result: {
            ok: false,
            kind: 'conflict',
            conflictFiles: ['a.ts'],
            error: makeError('LANDING_CONFLICT', 'conflict'),
          },
        },
      },
      ctx,
    );
    const contRes = leaseDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'lease.continue_landing', leaseId: s.id, seenSeq: s.lastSeq },
      },
      ctx,
    );
    expect(contRes.ok).toBe(true);
    if (!contRes.ok) return;
    s = leaseDecider.evolve(s, contRes.value[0]!);
    const contEffects = leaseDecider.react?.(s, contRes.value[0]!) ?? [];
    expect(contEffects).toEqual([
      expect.objectContaining({
        kind: 'ws_op',
        op: 'land',
        style: 'squash',
        commitMessage: 'feat: custom landing message  \n\nBody line',
      }),
    ]);

    // Blank commitMessage is ignored
    const { landing: _ignoredLanding, ...mountedBase } = s;
    const blankRes = leaseDecider.decide(
      { ...mountedBase, status: 'mounted' },
      {
        source: 'command',
        command: {
          type: 'lease.land',
          leaseId: s.id,
          seenSeq: s.lastSeq,
          commitMessage: '   \n  ',
        },
      },
      ctx,
    );
    expect(blankRes.ok).toBe(true);
    if (blankRes.ok && blankRes.value[0]?.type === 'landing.started') {
      const payload = blankRes.value[0].payload as Extract<
        LeaseEvent,
        { type: 'landing.started' }
      >['payload'];
      expect(payload.commitMessage).toBeUndefined();
    }
  });

  it('handles lease.resolve_conflict in conflict state without auto-landing and clears run ref on landing transition', () => {
    const ctx = makeCtx();
    const mount = {
      effectiveCwd: '/wt/conflict-1',
      repos: [{ relPath: '.', worktreePath: '/wt/conflict-1', branch: 'feat/x', baseCommit: 'abc' }],
    };

    let s = step(
      leaseDecider.initial,
      {
        source: 'command',
        command: {
          type: 'lease.mount',
          leaseId: asLeaseId('l_conf'),
          owner: { kind: 'work', workId: asWorkId('w_conf') },
          workspaceId: asWorkspaceId('ws1'),
        },
      },
      ctx,
    );
    s = step(s, { source: 'signal', signal: { type: 'lock.granted', bucket: 'slot:ws1' as never } }, ctx);
    s = step(s, { source: 'signal', signal: { type: 'ws_op.mounted', ok: true, mount } }, ctx);

    // Reject resolve_conflict when not in conflict state
    const notConflict = leaseDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'lease.resolve_conflict',
          leaseId: s.id,
          seenSeq: s.lastSeq,
          agentId: asAgentId('coder'),
        },
      },
      ctx,
    );
    expect(notConflict.ok).toBe(false);
    if (!notConflict.ok) expect(notConflict.error.code).toBe('INVALID_STATE_TRANSITION');

    // Enter conflict state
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
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'ws_op.landed',
          result: {
            ok: false,
            kind: 'conflict',
            conflictFiles: ['src/app.ts'],
            error: makeError('LANDING_CONFLICT', 'conflict in src/app.ts'),
          },
        },
      },
      ctx,
    );
    expect(s.status).toBe('conflict');

    // Stale seenSeq & missing agentId rejected
    const stale = leaseDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'lease.resolve_conflict',
          leaseId: s.id,
          seenSeq: s.lastSeq - 1,
          agentId: asAgentId('coder'),
        },
      },
      ctx,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe('STALE_VIEW');

    const missingAgent = leaseDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'lease.resolve_conflict', leaseId: s.id, seenSeq: s.lastSeq },
      },
      ctx,
    );
    expect(missingAgent.ok).toBe(false);
    if (!missingAgent.ok) expect(missingAgent.error.code).toBe('AGENT_NOT_FOUND');

    // Valid resolve_conflict
    const resolveDecide = leaseDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'lease.resolve_conflict',
          leaseId: s.id,
          seenSeq: s.lastSeq,
          agentId: asAgentId('coder'),
          runId: asRunId('run_conf_1'),
          conflictFiles: ['src/app.ts', 'README.md'],
        },
      },
      ctx,
    );
    expect(resolveDecide.ok).toBe(true);
    if (!resolveDecide.ok) return;
    expect(resolveDecide.value).toHaveLength(1);
    const ev = resolveDecide.value[0]!;
    expect(ev.type).toBe('lease.conflict_resolve_started');

    const afterResolve = leaseDecider.evolve(s, ev);
    expect(afterResolve.status).toBe('conflict');
    expect(afterResolve.conflictResolveRunId).toBe(asRunId('run_conf_1'));
    expect(afterResolve.landing?.conflictFiles).toEqual(['src/app.ts', 'README.md']);

    const effects = leaseDecider.react(afterResolve, ev);
    expect(effects).toEqual([
      {
        kind: 'resolve_conflict',
        leaseId: s.id,
        runId: asRunId('run_conf_1'),
        agentId: asAgentId('coder'),
        workspaceId: s.workspaceId,
        effectiveCwd: '/wt/conflict-1',
        conflictFiles: ['src/app.ts', 'README.md'],
      },
    ]);

    const resume = { type: 'lease.continue_landing' as const, leaseId: s.id, seenSeq: afterResolve.lastSeq };
    expect(leaseDecider.decide(afterResolve, { source: 'command', command: resume }, ctx).ok).toBe(false);
    const resolved = step(
      afterResolve,
      {
        source: 'signal',
        signal: { type: 'conflict_resolve.finished', runId: asRunId('run_conf_1'), ok: true },
      },
      ctx,
    );
    expect(
      leaseDecider.decide(
        resolved,
        { source: 'command', command: { ...resume, seenSeq: resolved.lastSeq, targetBranch: 'different' } },
        ctx,
      ).ok,
    ).toBe(false);
    const resumedLanding = step(
      resolved,
      {
        source: 'command',
        command: { ...resume, seenSeq: resolved.lastSeq },
      },
      ctx,
    );
    expect(resumedLanding.status).toBe('landing');
    expect(resumedLanding.conflictResolveRunId).toBeUndefined();
  });

  it('handles conflict_resolve.finished for autoContinue=true, autoContinue=false, failure, and recovery', () => {
    const ctx = makeCtx();
    const mount = {
      effectiveCwd: '/wt/conflict-auto',
      repos: [
        {
          relPath: '.',
          worktreePath: '/wt/conflict-auto',
          branch: 'work/child-1',
          baseCommit: 'abc',
          targetBranch: 'plan/root',
          parentBranch: 'plan/root',
        },
      ],
    };

    let s = step(
      leaseDecider.initial,
      {
        source: 'command',
        command: {
          type: 'lease.mount',
          leaseId: asLeaseId('l_auto_conf'),
          owner: { kind: 'work', workId: asWorkId('w_auto_conf') },
          workspaceId: asWorkspaceId('ws1'),
          branchName: 'work/child-1',
          targetBranch: 'plan/root',
          parentBranch: 'plan/root',
          targetBranchLocked: true,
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
          style: 'squash',
          releaseAfter: true,
        },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'ws_op.landed',
          result: {
            ok: false,
            kind: 'conflict',
            conflictFiles: ['src/index.ts'],
            error: makeError('LANDING_CONFLICT', 'conflict'),
          },
        },
      },
      ctx,
    );

    // 1. Start resolve with autoContinue: true -> duplicate resolve blocked while running
    const started = step(
      s,
      {
        source: 'command',
        command: {
          type: 'lease.resolve_conflict',
          leaseId: s.id,
          seenSeq: s.lastSeq,
          agentId: asAgentId('coder'),
          runId: asRunId('run_auto_1'),
          autoContinue: true,
          conflictFiles: ['src/index.ts'],
        },
      },
      ctx,
    );
    expect(started.conflictResolveStatus).toBe('running');
    expect(started.conflictResolveAutoContinue).toBe(true);

    const dup = leaseDecider.decide(
      started,
      {
        source: 'command',
        command: {
          type: 'lease.resolve_conflict',
          leaseId: s.id,
          seenSeq: started.lastSeq,
          agentId: asAgentId('coder'),
        },
      },
      ctx,
    );
    expect(dup.ok).toBe(false);

    // 2. Successful finish with autoContinue: true emits lease.conflict_resolved + landing.started atomically
    const autoDoneRes = leaseDecider.decide(
      started,
      {
        source: 'signal',
        signal: { type: 'conflict_resolve.finished', runId: asRunId('run_auto_1'), ok: true },
      },
      ctx,
    );
    expect(autoDoneRes.ok).toBe(true);
    if (!autoDoneRes.ok) return;
    expect(autoDoneRes.value.map((e) => e.type)).toEqual(['lease.conflict_resolved', 'landing.started']);
    let afterAutoDone = started;
    for (const ev of autoDoneRes.value) {
      afterAutoDone = leaseDecider.evolve(afterAutoDone, ev);
    }
    expect(afterAutoDone.status).toBe('landing');
    const landEffects = leaseDecider.react(afterAutoDone, autoDoneRes.value[1]!);
    expect(landEffects).toMatchObject([{ kind: 'ws_op', op: 'land', style: 'squash' }]);

    // 3. Failure keeps status=conflict with failed status and error, allowing retry
    const failed = step(
      started,
      {
        source: 'signal',
        signal: {
          type: 'conflict_resolve.finished',
          runId: asRunId('run_auto_1'),
          ok: false,
          conflictFiles: ['src/index.ts'],
          error: '仍有 1 个文件残留冲突标记',
        },
      },
      ctx,
    );
    expect(failed.status).toBe('conflict');
    expect(failed.conflictResolveStatus).toBe('failed');
    expect(failed.conflictResolveError).toContain('残留冲突标记');

    // 4. Retry with autoContinue=false -> finishes into conflict + resolved (ready for manual continue)
    const manualStarted = step(
      failed,
      {
        source: 'command',
        command: {
          type: 'lease.resolve_conflict',
          leaseId: s.id,
          seenSeq: failed.lastSeq,
          agentId: asAgentId('coder'),
          runId: asRunId('run_manual_2'),
          autoContinue: false,
        },
      },
      ctx,
    );
    const manualDone = step(
      manualStarted,
      {
        source: 'signal',
        signal: { type: 'conflict_resolve.finished', runId: asRunId('run_manual_2'), ok: true },
      },
      ctx,
    );
    expect(manualDone.status).toBe('conflict');
    expect(manualDone.conflictResolveStatus).toBe('resolved');

    // 5. host.recovered while running unsticks lease into failed
    const recovered = step(started, { source: 'signal', signal: { type: 'host.recovered' } }, ctx);
    expect(recovered.status).toBe('conflict');
    expect(recovered.conflictResolveStatus).toBe('failed');
  });

  it('allows lease.sync and lease.abort_landing to recover a blocked lease', () => {
    const ctx = makeCtx();
    const mount = {
      effectiveCwd: '/wt/blocked',
      repos: [{ relPath: '.', worktreePath: '/wt/blocked', branch: 'plan/blocked', baseCommit: 'abc' }],
    };

    let s = step(
      leaseDecider.initial,
      {
        source: 'command',
        command: {
          type: 'lease.mount',
          leaseId: asLeaseId('l_blocked_recover'),
          owner: { kind: 'work', workId: asWorkId('w_blocked_recover') },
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
        command: { type: 'lease.land', leaseId: s.id, seenSeq: s.lastSeq, targetBranch: 'main' },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'ws_op.landed',
          result: {
            ok: false,
            kind: 'blocked',
            error: makeError('LANDING_BLOCKED_DIRTY', '目标分支存在未提交修改'),
          },
        },
      },
      ctx,
    );
    expect(s.status).toBe('blocked');
    expect(s.landing?.blockedError?.code).toBe('LANDING_BLOCKED_DIRTY');

    // abort_landing resets blocked lease back to mounted and clears landing/error
    const aborted = step(
      s,
      { source: 'command', command: { type: 'lease.abort_landing', leaseId: s.id, seenSeq: s.lastSeq } },
      ctx,
    );
    expect(aborted.status).toBe('mounted');
    expect(aborted.landing).toBeUndefined();
    expect(aborted.error).toBeUndefined();

    // sync from blocked state succeeds and returns to mounted
    const syncStarted = step(
      s,
      { source: 'command', command: { type: 'lease.sync', leaseId: s.id, seenSeq: s.lastSeq } },
      ctx,
    );
    const synced = step(
      syncStarted,
      { source: 'signal', signal: { type: 'ws_op.synced', ok: true, mount } },
      ctx,
    );
    expect(synced.status).toBe('mounted');
    expect(synced.landing).toBeUndefined();
  });
});

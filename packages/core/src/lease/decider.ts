import type {
  BranchCommit,
  BranchCommitResult,
  EventEnvelope,
  LandingStyle,
  LeaseCommand,
  LeaseEvent,
  LeaseId,
  LeaseMount,
  LeaseState,
  LockBucketId,
  Result,
  StudioError,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  asLockBucketId,
  err,
  evolveLease,
  initialLeaseState,
  isSyncBlock,
  makeError,
  makeStreamId,
  ok,
  syncBlockedError,
} from '@nan-studio/protocol';
import type { AggregateInput, DecideContext, Decider } from '../kernel/decider.js';

export type LeaseSignal =
  | { readonly type: 'lock.granted'; readonly bucket: LockBucketId }
  | {
      readonly type: 'ws_op.mounted';
      readonly ok: true;
      readonly mount: LeaseMount;
    }
  | {
      readonly type: 'ws_op.mounted';
      readonly ok: false;
      readonly error: StudioError;
    }
  | {
      readonly type: 'ws_op.synced';
      readonly ok: true;
      readonly mount: LeaseMount;
      readonly commit?: BranchCommitResult;
    }
  | {
      readonly type: 'ws_op.synced';
      readonly ok: false;
      readonly conflictFiles?: readonly string[];
      readonly error: StudioError;
    }
  | {
      readonly type: 'ws_op.land_repo_done';
      readonly relPath: string;
    }
  | {
      readonly type: 'ws_op.landed';
      readonly result:
        | { readonly ok: true; readonly keepBranch?: boolean }
        | {
            readonly ok: false;
            readonly kind: 'conflict';
            readonly conflictFiles: readonly string[];
            readonly error: StudioError;
          }
        | { readonly ok: false; readonly kind: 'blocked'; readonly error: StudioError };
    }
  | {
      readonly type: 'ws_op.released';
      readonly reason?: string;
      readonly error?: StudioError;
    }
  | { readonly type: 'host.recovered' };

export type LeaseCommandInput = LeaseCommand;

export type LeaseInput = AggregateInput<LeaseCommandInput, LeaseSignal>;

export type LeaseEffect =
  | {
      readonly kind: 'lock_request';
      readonly bucket: LockBucketId;
      readonly owner: { readonly kind: 'lease'; readonly leaseId: LeaseId };
      readonly capacity: number;
      readonly reclaim?: boolean;
    }
  | {
      readonly kind: 'lock_release';
      readonly bucket: LockBucketId;
      readonly owner: { readonly kind: 'lease'; readonly leaseId: LeaseId };
    }
  | {
      readonly kind: 'ws_op';
      readonly commit?: BranchCommit;
      readonly op:
        | 'mount'
        | 'sync'
        | 'update_target'
        | 'land'
        | 'continue_landing'
        | 'abort_landing'
        | 'release'
        | 'verify';
      readonly leaseId: LeaseId;
      readonly workspaceId: WorkspaceId;
      readonly strategy: 'worktree' | 'shadow';
      readonly style?: LandingStyle;
      readonly targetBranch?: string;
      readonly commitMessage?: string;
      readonly dirty?: 'snapshot' | 'discard';
      readonly deleteBranch?: boolean;
    }
  | {
      readonly kind: 'notify_owner_bound';
      readonly leaseId: LeaseId;
      readonly owner: LeaseState['owner'];
      readonly workspaceId: WorkspaceId;
      readonly cwd: string | null;
      /** Set when the mount failed, as opposed to a released lease. */
      readonly error?: StudioError;
    };

function makeEnv<E extends LeaseEvent>(
  leaseId: LeaseId,
  seq: number,
  ev: E,
  ctx: DecideContext,
): EventEnvelope<E['type'], E['payload']> {
  return {
    streamId: makeStreamId('lease', leaseId),
    seq,
    eventId: ctx.newId('event'),
    occurredAtMs: ctx.nowMs,
    type: ev.type,
    payload: ev.payload,
  };
}

export const leaseDecider: Decider<
  LeaseState,
  LeaseInput,
  EventEnvelope<LeaseEvent['type'], LeaseEvent['payload']>,
  LeaseEffect
> = {
  initial: initialLeaseState,

  decide(
    state,
    input,
    ctx,
  ): Result<readonly EventEnvelope<LeaseEvent['type'], LeaseEvent['payload']>[], StudioError> {
    if (input.source === 'command') {
      const cmd = input.command;
      if (cmd.type === 'lease.mount') {
        if (state.lastSeq > 0 && state.status !== 'released') {
          return err(makeError('LEASE_ALREADY_EXISTS', `Lease "${state.id}" is already active`));
        }
        const lid = cmd.leaseId ?? ctx.newId('lease');
        return ok([
          makeEnv(
            lid,
            state.lastSeq + 1,
            {
              type: 'lease.requested',
              payload: {
                leaseId: lid,
                owner: cmd.owner,
                workspaceId: cmd.workspaceId,
                strategy: cmd.strategy ?? 'worktree',
                ...(cmd.parent !== undefined ? { parent: cmd.parent } : {}),
                ...(cmd.branchName !== undefined ? { branchName: cmd.branchName } : {}),
                ...(cmd.targetBranch !== undefined ? { targetBranch: cmd.targetBranch } : {}),
                ...(cmd.parentBranch !== undefined ? { parentBranch: cmd.parentBranch } : {}),
                ...(cmd.targetBranchLocked !== undefined
                  ? { targetBranchLocked: cmd.targetBranchLocked }
                  : {}),
              },
            },
            ctx,
          ),
        ]);
      }

      if (state.lastSeq === 0) {
        return err(makeError('LEASE_NOT_FOUND', 'Lease not found'));
      }

      switch (cmd.type) {
        case 'lease.commit': {
          if (cmd.seenSeq !== state.lastSeq)
            return err(makeError('STALE_VIEW', '分支状态已变化，请刷新后重新确认提交范围'));
          if (
            !state.mount?.repos.length ||
            (state.status !== 'mounted' && !(state.status === 'blocked' && isSyncBlock(state.error)))
          ) {
            return err(makeError('INVALID_STATE_TRANSITION', '当前工作分支无法提交，请先处理未完成的操作'));
          }
          if (
            typeof cmd.pull !== 'boolean' ||
            (cmd.commitMessage !== undefined &&
              (typeof cmd.commitMessage !== 'string' ||
                cmd.commitMessage.length > 500 ||
                cmd.commitMessage.includes('\0')))
          )
            return err(makeError('INVALID_COMMAND_PAYLOAD', '请检查提交说明和拉取选项'));
          const commitMessage = cmd.commitMessage?.trim();
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'lease.commit_started',
                payload: { pull: cmd.pull, ...(commitMessage ? { commitMessage } : {}) },
              },
              ctx,
            ),
          ]);
        }
        case 'lease.sync': {
          if (cmd.seenSeq !== state.lastSeq) {
            return err(makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}`, { seenSeq: state.lastSeq }));
          }
          if (cmd.continueConflict === true) {
            if (
              state.status !== 'conflict' ||
              !state.landing?.syncConflict ||
              state.conflictResolveStatus === 'running'
            )
              return err(makeError('INVALID_STATE_TRANSITION', '当前无法继续拉取，请检查同步冲突状态'));
          } else if (state.status !== 'mounted' && state.status !== 'blocked') {
            return err(makeError('INVALID_STATE_TRANSITION', `Cannot sync lease in "${state.status}"`));
          }
          // Syncing stays valid; handled via ws_op
          return ok([makeEnv(state.id, state.lastSeq + 1, { type: 'lease.slot_granted', payload: {} }, ctx)]);
        }

        case 'lease.set_target_branch': {
          if (cmd.seenSeq !== state.lastSeq) {
            return err(makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}`, { seenSeq: state.lastSeq }));
          }
          if (state.status !== 'mounted' && state.status !== 'blocked') {
            return err(
              makeError('INVALID_STATE_TRANSITION', `Cannot update target branch in "${state.status}"`),
            );
          }
          if (state.targetBranchLocked) {
            const lockedTo = state.parentBranch ?? state.targetBranch ?? '';
            return err(
              makeError(
                'TARGET_BRANCH_LOCKED',
                `目标分支已锁定为父规划图分支 "${lockedTo}"，子子规划禁止修改目标分支`,
              ),
            );
          }
          const next = cmd.targetBranch.trim();
          if (!next) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', '目标分支名称不能为空'));
          }
          if (next === state.branchName) {
            return err(makeError('INVALID_COMMAND_PAYLOAD', '目标分支不能与当前工作分支相同'));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'lease.target_branch_updated', payload: { targetBranch: next } },
              ctx,
            ),
          ]);
        }

        case 'lease.land': {
          if (cmd.seenSeq !== state.lastSeq) {
            return err(makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}`, { seenSeq: state.lastSeq }));
          }
          if (state.status !== 'mounted' && state.status !== 'blocked') {
            return err(makeError('INVALID_STATE_TRANSITION', `Cannot land lease in "${state.status}"`));
          }
          const requestedTarget = cmd.targetBranch !== undefined ? cmd.targetBranch.trim() : undefined;
          if (requestedTarget !== undefined) {
            if (!requestedTarget || requestedTarget === state.branchName) {
              return err(makeError('INVALID_COMMAND_PAYLOAD', '目标分支无效或与当前工作分支相同'));
            }
            if (state.targetBranchLocked && state.targetBranch && requestedTarget !== state.targetBranch) {
              const lockedTo = state.parentBranch ?? state.targetBranch;
              return err(
                makeError(
                  'TARGET_BRANCH_LOCKED',
                  `目标分支已锁定为父规划图分支 "${lockedTo}"，禁止越级合并到 "${requestedTarget}"`,
                ),
              );
            }
          }
          const commitMessage =
            cmd.commitMessage !== undefined && cmd.commitMessage.trim().length > 0
              ? cmd.commitMessage.trim()
              : undefined;
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'landing.started',
                payload: {
                  style: cmd.style ?? 'squash',
                  releaseAfter: cmd.releaseAfter ?? true,
                  ...(requestedTarget ? { targetBranch: requestedTarget } : {}),
                  ...(commitMessage !== undefined ? { commitMessage } : {}),
                },
              },
              ctx,
            ),
          ]);
        }

        case 'lease.continue_landing': {
          if (cmd.seenSeq !== state.lastSeq) {
            return err(makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}`, { seenSeq: state.lastSeq }));
          }
          if (state.status !== 'conflict') {
            return err(makeError('INVALID_STATE_TRANSITION', `Cannot continue landing in "${state.status}"`));
          }
          if (state.landing?.syncConflict)
            return err(makeError('INVALID_STATE_TRANSITION', '当前是拉取冲突，请在来源工作树处理后继续拉取'));
          const targetBranch = state.landing?.targetBranch ?? state.targetBranch;
          if (state.conflictResolveStatus === 'running') {
            return err(makeError('INVALID_STATE_TRANSITION', '正在解决冲突，请等待处理完成'));
          }
          if (cmd.targetBranch !== undefined && cmd.targetBranch !== targetBranch) {
            return err(makeError('INVALID_STATE_TRANSITION', '继续合入时不能更换目标分支，请先中止原合入'));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'landing.started',
                payload: {
                  style: cmd.style ?? state.landing?.style ?? 'squash',
                  releaseAfter: cmd.releaseAfter ?? state.landing?.releaseAfter ?? true,
                  ...(targetBranch ? { targetBranch } : {}),
                  ...(state.landing?.commitMessage !== undefined
                    ? { commitMessage: state.landing.commitMessage }
                    : {}),
                },
              },
              ctx,
            ),
          ]);
        }

        case 'lease.abort_landing': {
          if (cmd.seenSeq !== state.lastSeq) {
            return err(makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}`, { seenSeq: state.lastSeq }));
          }
          if (state.status !== 'conflict' && state.status !== 'blocked') {
            return err(makeError('INVALID_STATE_TRANSITION', `Cannot abort landing in "${state.status}"`));
          }
          return ok([makeEnv(state.id, state.lastSeq + 1, { type: 'landing.aborted', payload: {} }, ctx)]);
        }

        case 'lease.release': {
          if (cmd.seenSeq !== state.lastSeq) {
            return err(makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}`, { seenSeq: state.lastSeq }));
          }
          if (
            state.status === 'landing' ||
            state.status === 'syncing' ||
            state.status === 'releasing' ||
            state.status === 'released'
          ) {
            return err(makeError('INVALID_STATE_TRANSITION', `Cannot release lease in "${state.status}"`));
          }
          const dirty = cmd.dirty ?? 'discard';
          const deleteBranch = cmd.deleteBranch ?? dirty !== 'snapshot';
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'lease.releasing', payload: { dirty, deleteBranch } },
              ctx,
            ),
          ]);
        }
      }
    }

    // Signals
    const sig = input.signal;
    if (state.lastSeq === 0) return ok([]);

    switch (sig.type) {
      case 'lock.granted': {
        if (state.status !== 'waiting_slot') return ok([]);
        return ok([makeEnv(state.id, state.lastSeq + 1, { type: 'lease.slot_granted', payload: {} }, ctx)]);
      }

      case 'ws_op.mounted': {
        if (
          state.status !== 'mounting' &&
          state.status !== 'mounted' &&
          state.status !== 'landing' &&
          state.status !== 'syncing'
        ) {
          return ok([]);
        }
        if (sig.ok) {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'lease.mounted', payload: { mount: sig.mount } },
              ctx,
            ),
          ]);
        }
        if (state.status !== 'mounting' && state.status !== 'mounted') {
          return ok([]);
        }
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'lease.mount_failed', payload: { error: sig.error } },
            ctx,
          ),
        ]);
      }

      case 'ws_op.synced': {
        if (sig.ok) {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'lease.synced',
                payload: {
                  mount: sig.mount,
                  ...(sig.commit ? { commit: sig.commit } : {}),
                  ...(state.landing?.syncConflict ? { continued: true } : {}),
                },
              },
              ctx,
            ),
          ]);
        }
        if (!sig.conflictFiles?.length) {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'landing.blocked', payload: { error: syncBlockedError(sig.error) } },
              ctx,
            ),
          ]);
        }
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            {
              type: 'lease.sync_conflict',
              payload: { conflictFiles: sig.conflictFiles, error: sig.error },
            },
            ctx,
          ),
        ]);
      }

      case 'ws_op.land_repo_done': {
        if (state.status !== 'landing') return ok([]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'landing.repo_done', payload: { relPath: sig.relPath } },
            ctx,
          ),
        ]);
      }

      case 'ws_op.landed': {
        if (state.status !== 'landing') return ok([]);
        if (sig.result.ok) {
          const events: EventEnvelope<LeaseEvent['type'], LeaseEvent['payload']>[] = [
            makeEnv(state.id, state.lastSeq + 1, { type: 'landing.completed', payload: {} }, ctx),
          ];
          if (state.landing?.releaseAfter) {
            events.push(
              makeEnv(
                state.id,
                state.lastSeq + 2,
                {
                  type: 'lease.releasing',
                  payload: sig.result.keepBranch
                    ? { dirty: 'snapshot', deleteBranch: false }
                    : { dirty: 'discard', deleteBranch: true },
                },
                ctx,
              ),
            );
          }
          return ok(events);
        }
        if (sig.result.kind === 'conflict') {
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'landing.conflict',
                payload: { conflictFiles: sig.result.conflictFiles, error: sig.result.error },
              },
              ctx,
            ),
          ]);
        }
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'landing.blocked', payload: { error: sig.result.error } },
            ctx,
          ),
        ]);
      }

      case 'ws_op.released': {
        if (state.status === 'released') return ok([]);
        if (sig.error)
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'lease.release_failed', payload: { error: sig.error } },
              ctx,
            ),
          ]);
        return ok([
          makeEnv(
            state.id,
            state.lastSeq + 1,
            { type: 'lease.released', payload: { ...(sig.reason ? { reason: sig.reason } : {}) } },
            ctx,
          ),
        ]);
      }

      case 'host.recovered': {
        if (
          state.status === 'conflict' &&
          state.conflictResolveStatus === 'running' &&
          state.conflictResolveRunId
        )
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'lease.conflict_resolve_failed',
                payload: { runId: state.conflictResolveRunId, error: '服务重启，冲突现场已保留' },
              },
              ctx,
            ),
          ]);
        return ok([]);
      }
    }
  },

  evolve: evolveLease,

  react(stateAfter, envelope): readonly LeaseEffect[] {
    const ev = { type: envelope.type, payload: envelope.payload } as LeaseEvent;
    const effects: LeaseEffect[] = [];
    const slotBucket = asLockBucketId(`slot:${stateAfter.workspaceId}`);

    if (ev.type === 'lease.requested') {
      effects.push({
        kind: 'lock_request',
        bucket: slotBucket,
        owner: { kind: 'lease', leaseId: stateAfter.id },
        capacity: 0,
      });
    } else if (ev.type === 'lease.slot_granted' || ev.type === 'lease.commit_started') {
      effects.push({
        kind: 'ws_op',
        op: stateAfter.mount ? 'sync' : 'mount',
        ...(ev.type === 'lease.commit_started' ? { commit: ev.payload } : {}),
        leaseId: stateAfter.id,
        workspaceId: stateAfter.workspaceId,
        strategy: stateAfter.strategy,
      });
    } else if (ev.type === 'lease.mounted') {
      effects.push({
        kind: 'notify_owner_bound',
        leaseId: stateAfter.id,
        owner: stateAfter.owner,
        workspaceId: stateAfter.workspaceId,
        cwd: ev.payload.mount.effectiveCwd,
      });
    } else if (ev.type === 'lease.mount_failed' || ev.type === 'lease.released') {
      effects.push({
        kind: 'lock_release',
        bucket: slotBucket,
        owner: { kind: 'lease', leaseId: stateAfter.id },
      });
      effects.push({
        kind: 'notify_owner_bound',
        leaseId: stateAfter.id,
        owner: stateAfter.owner,
        workspaceId: stateAfter.workspaceId,
        cwd: null,
        ...(ev.type === 'lease.mount_failed' ? { error: ev.payload.error } : {}),
      });
    } else if (ev.type === 'lease.target_branch_updated') {
      effects.push({
        kind: 'ws_op',
        op: 'update_target',
        leaseId: stateAfter.id,
        workspaceId: stateAfter.workspaceId,
        strategy: stateAfter.strategy,
        targetBranch: ev.payload.targetBranch,
      });
    } else if (ev.type === 'landing.started') {
      effects.push({
        kind: 'ws_op',
        op: 'land',
        leaseId: stateAfter.id,
        workspaceId: stateAfter.workspaceId,
        strategy: stateAfter.strategy,
        style: ev.payload.style,
        ...(ev.payload.targetBranch ? { targetBranch: ev.payload.targetBranch } : {}),
        ...(ev.payload.commitMessage !== undefined ? { commitMessage: ev.payload.commitMessage } : {}),
      });
    } else if (ev.type === 'landing.aborted') {
      effects.push({
        kind: 'ws_op',
        op: 'abort_landing',
        leaseId: stateAfter.id,
        workspaceId: stateAfter.workspaceId,
        strategy: stateAfter.strategy,
      });
    } else if (ev.type === 'lease.releasing') {
      effects.push({
        kind: 'ws_op',
        op: 'release',
        leaseId: stateAfter.id,
        workspaceId: stateAfter.workspaceId,
        strategy: stateAfter.strategy,
        dirty: ev.payload.dirty,
        ...(ev.payload.deleteBranch !== undefined ? { deleteBranch: ev.payload.deleteBranch } : {}),
      });
    }

    return effects;
  },

  rehydrate(state): readonly LeaseEffect[] {
    if (state.status === 'released') return [];
    const effects: LeaseEffect[] = [];
    if (
      state.status === 'mounted' ||
      state.status === 'conflict' ||
      state.status === 'blocked' ||
      state.status === 'landing' ||
      state.status === 'syncing'
    ) {
      effects.push({
        kind: 'lock_request',
        bucket: asLockBucketId(`slot:${state.workspaceId}`),
        owner: { kind: 'lease', leaseId: state.id },
        capacity: 0,
        reclaim: true,
      });
      // A failed cleanup can leave the branch behind after the worktree is gone.
      // A missing directory alone must not confirm that the branch was deleted.
      if (state.status === 'blocked' && state.error?.code === 'WORKTREE_RELEASE_FAILED') return effects;
      effects.push({
        kind: 'ws_op',
        op: 'verify',
        leaseId: state.id,
        workspaceId: state.workspaceId,
        strategy: state.strategy,
      });
    } else if (state.status === 'mounting') {
      effects.push({
        kind: 'ws_op',
        op: 'verify',
        leaseId: state.id,
        workspaceId: state.workspaceId,
        strategy: state.strategy,
      });
    } else if (state.status === 'releasing') {
      effects.push({
        kind: 'ws_op',
        op: 'release',
        leaseId: state.id,
        workspaceId: state.workspaceId,
        strategy: state.strategy,
        // States folded by older versions have no saved choice: keep the work.
        dirty: state.releasing?.dirty ?? 'snapshot',
        deleteBranch: state.releasing ? (state.releasing.deleteBranch ?? false) : false,
      });
    } else if (state.status === 'waiting_slot') {
      effects.push({
        kind: 'lock_request',
        bucket: asLockBucketId(`slot:${state.workspaceId}`),
        owner: { kind: 'lease', leaseId: state.id },
        capacity: 0,
      });
    }
    return effects;
  },
};

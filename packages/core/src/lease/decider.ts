import type {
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
  makeError,
  makeStreamId,
  ok,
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
        | { readonly ok: true }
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
    }
  | { readonly type: 'host.recovered' };

export type LeaseInput = AggregateInput<LeaseCommand, LeaseSignal>;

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
      readonly op: 'mount' | 'sync' | 'land' | 'continue_landing' | 'abort_landing' | 'release' | 'verify';
      readonly leaseId: LeaseId;
      readonly workspaceId: WorkspaceId;
      readonly strategy: 'worktree' | 'shadow';
      readonly style?: LandingStyle;
      readonly dirty?: 'snapshot' | 'discard';
    }
  | {
      readonly kind: 'notify_owner_bound';
      readonly leaseId: LeaseId;
      readonly owner: LeaseState['owner'];
      readonly workspaceId: WorkspaceId;
      readonly cwd: string | null;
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
        case 'lease.sync': {
          if (cmd.seenSeq !== state.lastSeq) {
            return err(makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}`, { seenSeq: state.lastSeq }));
          }
          if (state.status !== 'mounted') {
            return err(makeError('INVALID_STATE_TRANSITION', `Cannot sync lease in "${state.status}"`));
          }
          // Syncing stays valid; handled via ws_op
          return ok([makeEnv(state.id, state.lastSeq + 1, { type: 'lease.slot_granted', payload: {} }, ctx)]);
        }

        case 'lease.land': {
          if (cmd.seenSeq !== state.lastSeq) {
            return err(makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}`, { seenSeq: state.lastSeq }));
          }
          if (state.status !== 'mounted' && state.status !== 'blocked') {
            return err(makeError('INVALID_STATE_TRANSITION', `Cannot land lease in "${state.status}"`));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'landing.started',
                payload: { style: cmd.style ?? 'squash', releaseAfter: cmd.releaseAfter ?? false },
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
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              {
                type: 'landing.started',
                payload: {
                  style: state.landing?.style ?? 'squash',
                  releaseAfter: state.landing?.releaseAfter ?? false,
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
          if (state.status !== 'conflict') {
            return err(makeError('INVALID_STATE_TRANSITION', `Cannot abort landing in "${state.status}"`));
          }
          return ok([makeEnv(state.id, state.lastSeq + 1, { type: 'landing.aborted', payload: {} }, ctx)]);
        }

        case 'lease.release': {
          if (cmd.seenSeq !== state.lastSeq) {
            return err(makeError('STALE_VIEW', `Stale seenSeq ${cmd.seenSeq}`, { seenSeq: state.lastSeq }));
          }
          if (state.status === 'landing' || state.status === 'syncing' || state.status === 'released') {
            return err(makeError('INVALID_STATE_TRANSITION', `Cannot release lease in "${state.status}"`));
          }
          return ok([
            makeEnv(
              state.id,
              state.lastSeq + 1,
              { type: 'lease.releasing', payload: { dirty: cmd.dirty ?? 'snapshot' } },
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
        if (state.status !== 'mounting' && state.status !== 'mounted') return ok([]);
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
              { type: 'lease.synced', payload: { mount: sig.mount } },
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
              payload: { conflictFiles: sig.conflictFiles ?? [], error: sig.error },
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
                { type: 'lease.releasing', payload: { dirty: 'discard' } },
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
      if (ev.payload.parent) {
        effects.push({
          kind: 'ws_op',
          op: 'mount',
          leaseId: stateAfter.id,
          workspaceId: stateAfter.workspaceId,
          strategy: stateAfter.strategy,
        });
      } else {
        effects.push({
          kind: 'lock_request',
          bucket: slotBucket,
          owner: { kind: 'lease', leaseId: stateAfter.id },
          capacity: 0,
        });
      }
    } else if (ev.type === 'lease.slot_granted') {
      effects.push({
        kind: 'ws_op',
        op: stateAfter.mount ? 'sync' : 'mount',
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
      if (!stateAfter.parent) {
        effects.push({
          kind: 'lock_release',
          bucket: slotBucket,
          owner: { kind: 'lease', leaseId: stateAfter.id },
        });
      }
      effects.push({
        kind: 'notify_owner_bound',
        leaseId: stateAfter.id,
        owner: stateAfter.owner,
        workspaceId: stateAfter.workspaceId,
        cwd: null,
      });
    } else if (ev.type === 'landing.started') {
      effects.push({
        kind: 'ws_op',
        op: 'land',
        leaseId: stateAfter.id,
        workspaceId: stateAfter.workspaceId,
        strategy: stateAfter.strategy,
        style: ev.payload.style,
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
      });
    }

    return effects;
  },

  rehydrate(state): readonly LeaseEffect[] {
    if (state.status === 'released') return [];
    const effects: LeaseEffect[] = [];
    if (state.status === 'mounted' || state.status === 'conflict' || state.status === 'blocked') {
      if (!state.parent) {
        effects.push({
          kind: 'lock_request',
          bucket: asLockBucketId(`slot:${state.workspaceId}`),
          owner: { kind: 'lease', leaseId: state.id },
          capacity: 0,
          reclaim: true,
        });
      }
      effects.push({
        kind: 'ws_op',
        op: 'verify',
        leaseId: state.id,
        workspaceId: state.workspaceId,
        strategy: state.strategy,
      });
    } else if (
      state.status === 'mounting' ||
      state.status === 'syncing' ||
      state.status === 'landing' ||
      state.status === 'releasing'
    ) {
      effects.push({
        kind: 'ws_op',
        op: 'verify',
        leaseId: state.id,
        workspaceId: state.workspaceId,
        strategy: state.strategy,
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

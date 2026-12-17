import type { LeaseId, WorkspaceId } from '../kernel/brand.js';
import { asLeaseId, asWorkId, asWorkspaceId } from '../kernel/brand.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import type { StudioError } from '../kernel/error.js';
import { assertNever } from '../kernel/result.js';
import type { LandingStyle } from './config.js';
import type { LeaseMount, LeaseOwner, LeaseParentRef, LeaseState } from './lease.js';

export type LeaseCommand =
  | {
      readonly type: 'lease.mount';
      readonly leaseId?: LeaseId;
      readonly owner: LeaseOwner;
      readonly workspaceId: WorkspaceId;
      readonly strategy?: 'worktree' | 'shadow';
      readonly parent?: LeaseParentRef;
    }
  | {
      readonly type: 'lease.sync';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
    }
  | {
      readonly type: 'lease.land';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
      readonly style?: LandingStyle;
      readonly repos?: readonly string[];
      readonly releaseAfter?: boolean;
    }
  | {
      readonly type: 'lease.continue_landing';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
    }
  | {
      readonly type: 'lease.abort_landing';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
    }
  | {
      readonly type: 'lease.release';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
      readonly dirty?: 'snapshot' | 'discard';
    };

export type LeaseEvent =
  | {
      readonly type: 'lease.requested';
      readonly payload: {
        readonly leaseId: LeaseId;
        readonly owner: LeaseOwner;
        readonly workspaceId: WorkspaceId;
        readonly strategy: 'worktree' | 'shadow';
        readonly parent?: LeaseParentRef;
      };
    }
  | {
      readonly type: 'lease.slot_granted';
      readonly payload: Record<string, never>;
    }
  | {
      readonly type: 'lease.mounted';
      readonly payload: { readonly mount: LeaseMount };
    }
  | {
      readonly type: 'lease.mount_failed';
      readonly payload: { readonly error: StudioError };
    }
  | {
      readonly type: 'lease.synced';
      readonly payload: { readonly mount: LeaseMount };
    }
  | {
      readonly type: 'lease.sync_conflict';
      readonly payload: { readonly conflictFiles: readonly string[]; readonly error: StudioError };
    }
  | {
      readonly type: 'landing.started';
      readonly payload: { readonly style: LandingStyle; readonly releaseAfter: boolean };
    }
  | {
      readonly type: 'landing.repo_done';
      readonly payload: { readonly relPath: string };
    }
  | {
      readonly type: 'landing.conflict';
      readonly payload: { readonly conflictFiles: readonly string[]; readonly error: StudioError };
    }
  | {
      readonly type: 'landing.blocked';
      readonly payload: { readonly error: StudioError };
    }
  | {
      readonly type: 'landing.completed';
      readonly payload: Record<string, never>;
    }
  | {
      readonly type: 'landing.aborted';
      readonly payload: Record<string, never>;
    }
  | {
      readonly type: 'lease.releasing';
      readonly payload: { readonly dirty: 'snapshot' | 'discard' };
    }
  | {
      readonly type: 'lease.released';
      readonly payload: { readonly reason?: string };
    };

export type LeaseEventEnvelope = EventEnvelope<LeaseEvent['type'], LeaseEvent['payload']>;

export const initialLeaseState: LeaseState = {
  id: asLeaseId(''),
  owner: { kind: 'work', workId: asWorkId('') },
  workspaceId: asWorkspaceId(''),
  strategy: 'worktree',
  status: 'released',
  lastSeq: 0,
  createdAtMs: 0,
  updatedAtMs: 0,
};

export function evolveLease(
  state: LeaseState,
  envelope: EventEnvelope<LeaseEvent['type'], LeaseEvent['payload']>,
): LeaseState {
  const ev = { type: envelope.type, payload: envelope.payload } as LeaseEvent;
  const now = envelope.occurredAtMs;

  switch (ev.type) {
    case 'lease.requested': {
      const p = ev.payload;
      return {
        id: p.leaseId,
        owner: p.owner,
        workspaceId: p.workspaceId,
        strategy: p.strategy,
        ...(p.parent !== undefined ? { parent: p.parent } : {}),
        status: p.parent ? 'mounting' : 'waiting_slot',
        lastSeq: envelope.seq,
        createdAtMs: now,
        updatedAtMs: now,
      };
    }

    case 'lease.slot_granted': {
      return {
        ...state,
        status: 'mounting',
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.mounted': {
      const { error: _e, ...rest } = state;
      return {
        ...rest,
        status: 'mounted',
        mount: ev.payload.mount,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.mount_failed': {
      return {
        ...state,
        status: 'released',
        error: ev.payload.error,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.synced': {
      return {
        ...state,
        status: 'mounted',
        mount: ev.payload.mount,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.sync_conflict': {
      return {
        ...state,
        status: 'conflict',
        error: ev.payload.error,
        landing: {
          style: 'squash',
          releaseAfter: false,
          completedRepos: [],
          conflictFiles: ev.payload.conflictFiles,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'landing.started': {
      return {
        ...state,
        status: 'landing',
        landing: {
          style: ev.payload.style,
          releaseAfter: ev.payload.releaseAfter,
          completedRepos: [],
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'landing.repo_done': {
      if (!state.landing) return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      return {
        ...state,
        landing: {
          ...state.landing,
          completedRepos: [...state.landing.completedRepos, ev.payload.relPath],
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'landing.conflict': {
      return {
        ...state,
        status: 'conflict',
        error: ev.payload.error,
        landing: {
          ...(state.landing ?? { style: 'squash', releaseAfter: false, completedRepos: [] }),
          conflictFiles: ev.payload.conflictFiles,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'landing.blocked': {
      return {
        ...state,
        status: 'blocked',
        error: ev.payload.error,
        landing: {
          ...(state.landing ?? { style: 'squash', releaseAfter: false, completedRepos: [] }),
          blockedError: ev.payload.error,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'landing.completed': {
      const { landing: _l, error: _e, ...rest } = state;
      return {
        ...rest,
        status: 'mounted',
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'landing.aborted': {
      const { landing: _l, error: _e, ...rest } = state;
      return {
        ...rest,
        status: 'mounted',
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.releasing': {
      return {
        ...state,
        status: 'releasing',
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.released': {
      const { mount: _m, landing: _l, ...rest } = state;
      return {
        ...rest,
        status: 'released',
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    default:
      return assertNever(ev);
  }
}

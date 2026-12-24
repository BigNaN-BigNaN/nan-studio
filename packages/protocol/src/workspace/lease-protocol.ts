import type { AgentId, LeaseId, RunId, WorkspaceId } from '../kernel/brand.js';
import { asLeaseId, asWorkId, asWorkspaceId } from '../kernel/brand.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import type { StudioError } from '../kernel/error.js';
import { assertNever } from '../kernel/result.js';
import type { EngineId } from '../run/state.js';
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
      readonly branchName?: string;
      readonly targetBranch?: string;
      readonly parentBranch?: string;
      readonly targetBranchLocked?: boolean;
    }
  | {
      readonly type: 'lease.sync';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
    }
  | {
      readonly type: 'lease.set_target_branch';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
      readonly targetBranch: string;
    }
  | {
      readonly type: 'lease.land';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
      readonly style?: LandingStyle;
      readonly targetBranch?: string;
      readonly repos?: readonly string[];
      readonly releaseAfter?: boolean;
      readonly commitMessage?: string;
    }
  | {
      readonly type: 'lease.continue_landing';
      readonly targetBranch?: string;
      readonly style?: LandingStyle;
      readonly releaseAfter?: boolean;
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
    }
  | {
      readonly type: 'lease.abort_landing';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
    }
  | {
      readonly type: 'lease.resolve_conflict';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
      readonly agentId?: AgentId;
      readonly runId?: RunId;
      readonly engine?: EngineId;
      readonly modelConfig?: import('../config/model.js').ModelConfig;
      readonly model?: string;
      readonly prompt?: string;
      readonly autoContinue?: boolean;
    }
  | {
      readonly type: 'lease.release';
      readonly leaseId: LeaseId;
      readonly seenSeq: number;
      readonly dirty?: 'snapshot' | 'discard';
      readonly deleteBranch?: boolean;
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
        readonly branchName?: string;
        readonly targetBranch?: string;
        readonly parentBranch?: string;
        readonly targetBranchLocked?: boolean;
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
      readonly type: 'lease.target_branch_updated';
      readonly payload: { readonly targetBranch: string };
    }
  | {
      readonly type: 'landing.started';
      readonly payload: {
        readonly style: LandingStyle;
        readonly releaseAfter: boolean;
        readonly targetBranch?: string;
        readonly commitMessage?: string;
      };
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
      readonly type: 'lease.conflict_resolve_started';
      readonly payload: {
        readonly runId: RunId;
        readonly agentId: AgentId;
        readonly effectiveCwd: string;
        readonly conflictFiles: readonly string[];
        readonly engine?: EngineId;
        readonly modelConfig?: import('../config/model.js').ModelConfig;
        readonly model?: string;
        readonly prompt?: string;
        readonly autoContinue?: boolean;
      };
    }
  | {
      readonly type: 'lease.conflict_resolved';
      readonly payload: {
        readonly runId: RunId;
        readonly autoContinue: boolean;
      };
    }
  | {
      readonly type: 'lease.conflict_resolve_failed';
      readonly payload: {
        readonly runId: RunId;
        readonly conflictFiles?: readonly string[];
        readonly error: string;
      };
    }
  | {
      readonly type: 'lease.releasing';
      readonly payload: { readonly dirty: 'snapshot' | 'discard'; readonly deleteBranch?: boolean };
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
      const parentBranch = p.parentBranch ?? p.parent?.branch;
      const targetBranchLocked = p.targetBranchLocked ?? Boolean(parentBranch || p.parent);
      return {
        id: p.leaseId,
        owner: p.owner,
        workspaceId: p.workspaceId,
        strategy: p.strategy,
        ...(p.branchName !== undefined ? { branchName: p.branchName } : {}),
        ...(p.targetBranch !== undefined ? { targetBranch: p.targetBranch } : {}),
        ...(parentBranch !== undefined ? { parentBranch } : {}),
        targetBranchLocked,
        ...(p.parent !== undefined ? { parent: p.parent } : {}),
        status: 'waiting_slot',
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
      const {
        error: _e,
        landing: _l,
        conflictResolveRunId: _cr,
        conflictResolveStatus: _crs,
        conflictResolveAutoContinue: _cra,
        conflictResolveError: _cre,
        ...rest
      } = state;
      const firstRepo = ev.payload.mount.repos[0];
      const branchName = firstRepo?.branch ?? state.branchName;
      const targetBranch = state.targetBranch ?? firstRepo?.targetBranch ?? firstRepo?.baseBranch;
      const parentBranch = state.parentBranch ?? firstRepo?.parentBranch ?? state.parent?.branch;
      const ahead = firstRepo?.ahead ?? state.ahead;
      const behind = firstRepo?.behind ?? state.behind;
      const dirty = firstRepo?.dirty ?? state.dirty;
      return {
        ...rest,
        status: 'mounted',
        mount: ev.payload.mount,
        ...(branchName !== undefined ? { branchName } : {}),
        ...(targetBranch !== undefined ? { targetBranch } : {}),
        ...(parentBranch !== undefined ? { parentBranch } : {}),
        ...(ahead !== undefined ? { ahead } : {}),
        ...(behind !== undefined ? { behind } : {}),
        ...(dirty !== undefined ? { dirty } : {}),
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
      const {
        error: _e,
        landing: _l,
        conflictResolveRunId: _cr,
        conflictResolveStatus: _crs,
        conflictResolveAutoContinue: _cra,
        conflictResolveError: _cre,
        ...rest
      } = state;
      const firstRepo = ev.payload.mount.repos[0];
      const branchName = firstRepo?.branch ?? state.branchName;
      const targetBranch = state.targetBranch ?? firstRepo?.targetBranch ?? firstRepo?.baseBranch;
      const parentBranch = state.parentBranch ?? firstRepo?.parentBranch ?? state.parent?.branch;
      const ahead = firstRepo?.ahead ?? state.ahead;
      const behind = firstRepo?.behind ?? state.behind;
      const dirty = firstRepo?.dirty ?? state.dirty;
      return {
        ...rest,
        status: 'mounted',
        mount: ev.payload.mount,
        ...(branchName !== undefined ? { branchName } : {}),
        ...(targetBranch !== undefined ? { targetBranch } : {}),
        ...(parentBranch !== undefined ? { parentBranch } : {}),
        ...(ahead !== undefined ? { ahead } : {}),
        ...(behind !== undefined ? { behind } : {}),
        ...(dirty !== undefined ? { dirty } : {}),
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
          style: 'merge',
          releaseAfter: false,
          completedRepos: [],
          conflictFiles: ev.payload.conflictFiles,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.target_branch_updated': {
      const nextTarget = ev.payload.targetBranch;
      const nextMount = state.mount
        ? {
            ...state.mount,
            repos: state.mount.repos.map((r) => ({
              ...r,
              targetBranch: nextTarget,
              baseBranch: nextTarget,
            })),
          }
        : undefined;
      return {
        ...state,
        targetBranch: nextTarget,
        ...(nextMount ? { mount: nextMount } : {}),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'landing.started': {
      const {
        conflictResolveRunId: _cr,
        conflictResolveStatus: _crs,
        conflictResolveAutoContinue: _cra,
        conflictResolveError: _cre,
        ...rest
      } = state;
      const nextTarget = ev.payload.targetBranch ?? state.targetBranch;
      return {
        ...rest,
        status: 'landing',
        ...(nextTarget !== undefined ? { targetBranch: nextTarget } : {}),
        landing: {
          style: ev.payload.style,
          releaseAfter: ev.payload.releaseAfter,
          ...(nextTarget !== undefined ? { targetBranch: nextTarget } : {}),
          ...(ev.payload.commitMessage !== undefined ? { commitMessage: ev.payload.commitMessage } : {}),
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
          ...(state.landing ?? { style: 'merge', releaseAfter: false, completedRepos: [] }),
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
          ...(state.landing ?? { style: 'merge', releaseAfter: false, completedRepos: [] }),
          blockedError: ev.payload.error,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'landing.completed': {
      const {
        landing: _l,
        error: _e,
        conflictResolveRunId: _cr,
        conflictResolveStatus: _crs,
        conflictResolveAutoContinue: _cra,
        conflictResolveError: _cre,
        ...rest
      } = state;
      return {
        ...rest,
        status: 'mounted',
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'landing.aborted': {
      const {
        landing: _l,
        error: _e,
        conflictResolveRunId: _cr,
        conflictResolveStatus: _crs,
        conflictResolveAutoContinue: _cra,
        conflictResolveError: _cre,
        ...rest
      } = state;
      return {
        ...rest,
        status: 'mounted',
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.conflict_resolve_started': {
      const { conflictResolveError: _cre, ...rest } = state;
      return {
        ...rest,
        conflictResolveRunId: ev.payload.runId,
        conflictResolveStatus: 'running',
        conflictResolveAutoContinue: ev.payload.autoContinue ?? false,
        landing: {
          ...(state.landing ?? { style: 'merge', releaseAfter: false, completedRepos: [] }),
          conflictFiles: ev.payload.conflictFiles,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.conflict_resolved': {
      const { conflictResolveError: _cre, ...rest } = state;
      return {
        ...rest,
        conflictResolveRunId: ev.payload.runId,
        conflictResolveStatus: 'resolved',
        conflictResolveAutoContinue: ev.payload.autoContinue,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'lease.conflict_resolve_failed': {
      return {
        ...state,
        conflictResolveRunId: ev.payload.runId,
        conflictResolveStatus: 'failed',
        conflictResolveError: ev.payload.error,
        landing: {
          ...(state.landing ?? { style: 'merge', releaseAfter: false, completedRepos: [] }),
          ...(ev.payload.conflictFiles !== undefined ? { conflictFiles: ev.payload.conflictFiles } : {}),
        },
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
      const {
        mount: _m,
        landing: _l,
        conflictResolveRunId: _cr,
        conflictResolveStatus: _crs,
        conflictResolveAutoContinue: _cra,
        conflictResolveError: _cre,
        ...rest
      } = state;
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

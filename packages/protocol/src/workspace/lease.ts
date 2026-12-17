import type { LeaseId, NodeId, RunId, WorkId, WorkspaceId } from '../kernel/brand.js';
import type { StudioError } from '../kernel/error.js';
import type { LandingStyle } from './config.js';

export type LeaseOwner =
  { readonly kind: 'work'; readonly workId: WorkId } | { readonly kind: 'run'; readonly runId: RunId };

export type LeaseStatus =
  | 'waiting_slot'
  | 'mounting'
  | 'mounted'
  | 'syncing'
  | 'landing'
  | 'conflict'
  | 'blocked'
  | 'releasing'
  | 'released';

export interface RepoMount {
  readonly relPath: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly baseBranch?: string;
}

export interface LeaseMount {
  readonly effectiveCwd: string;
  readonly repos: readonly RepoMount[];
  readonly carried?: boolean;
}

export interface LandingState {
  readonly style: LandingStyle;
  readonly releaseAfter: boolean;
  readonly completedRepos: readonly string[];
  readonly conflictFiles?: readonly string[];
  readonly blockedError?: StudioError;
}

export interface LeaseParentRef {
  readonly leaseId: LeaseId;
  readonly forkId: NodeId;
  readonly branch: string;
}

export interface LeaseState {
  readonly id: LeaseId;
  readonly owner: LeaseOwner;
  readonly workspaceId: WorkspaceId;
  readonly strategy: 'worktree' | 'shadow';
  readonly parent?: LeaseParentRef;
  readonly status: LeaseStatus;
  readonly mount?: LeaseMount;
  readonly landing?: LandingState;
  readonly error?: StudioError;
  readonly lastSeq: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface LeaseSummary {
  readonly id: LeaseId;
  readonly owner: LeaseOwner;
  readonly workspaceId: WorkspaceId;
  readonly strategy: 'worktree' | 'shadow';
  readonly status: LeaseStatus;
  readonly effectiveCwd?: string;
  readonly dirty?: boolean;
  readonly lastSeq: number;
  readonly updatedAtMs: number;
}

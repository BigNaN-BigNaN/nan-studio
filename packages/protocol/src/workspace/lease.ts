import type { LeaseId, NodeId, PlanId, RunId, WorkId, WorkspaceId } from '../kernel/brand.js';
import type { StudioError } from '../kernel/error.js';
import type { LandingStyle } from './config.js';

export type LeaseOwner =
  | { readonly kind: 'work'; readonly workId: WorkId }
  | { readonly kind: 'run'; readonly runId: RunId }
  | { readonly kind: 'plan'; readonly planId: PlanId };

/** The exact branch list shown to the operator before discarding a plan. */
export type PlanDeleteReview = {
  readonly planId: PlanId;
  readonly planSeq: number;
  readonly leases: readonly {
    readonly id: LeaseId;
    readonly seq: number;
    readonly branches: readonly string[];
  }[];
};

export function isPlanDeleteReview(value: unknown): value is PlanDeleteReview {
  if (!value || typeof value !== 'object') return false;
  const review = value as Partial<PlanDeleteReview>;
  return (
    typeof review.planId === 'string' &&
    Number.isSafeInteger(review.planSeq) &&
    Array.isArray(review.leases) &&
    review.leases.length > 0 &&
    review.leases.every(
      (lease) =>
        lease &&
        typeof lease.id === 'string' &&
        Number.isSafeInteger(lease.seq) &&
        Array.isArray(lease.branches) &&
        lease.branches.length > 0 &&
        lease.branches.every((name: unknown) => typeof name === 'string' && name.length > 0),
    )
  );
}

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
  readonly targetBranch?: string;
  readonly parentBranch?: string;
  readonly ahead?: number;
  readonly behind?: number;
  readonly dirty?: boolean;
  /** The branch existed before this mount, so cleanup must never delete it. */
  readonly branchReused?: boolean;
}

export interface LeaseReleaseOptions {
  readonly dirty: 'snapshot' | 'discard';
  readonly deleteBranch?: boolean;
}

export interface LeaseMount {
  readonly effectiveCwd: string;
  readonly repos: readonly RepoMount[];
  readonly carried?: boolean;
}

export interface LandingState {
  readonly syncConflict?: boolean;
  readonly style: LandingStyle;
  readonly releaseAfter: boolean;
  readonly targetBranch?: string;
  readonly commitMessage?: string;
  readonly completedRepos: readonly string[];
  readonly conflictFiles?: readonly string[];
  readonly blockedError?: StudioError;
}

export interface LeaseParentRef {
  readonly leaseId: LeaseId;
  readonly forkId: NodeId;
  readonly branch: string;
}

export interface BranchCommit {
  readonly pull: boolean;
  readonly commitMessage?: string;
}

export interface BranchCommitResult {
  readonly commits: readonly string[];
  readonly pulled: boolean;
}

export interface LeaseState {
  readonly lastCommit?: BranchCommitResult;
  readonly id: LeaseId;
  readonly owner: LeaseOwner;
  readonly workspaceId: WorkspaceId;
  readonly strategy: 'worktree' | 'shadow';
  readonly branchName?: string;
  readonly targetBranch?: string;
  readonly parentBranch?: string;
  readonly targetBranchLocked?: boolean;
  readonly ahead?: number;
  readonly behind?: number;
  readonly dirty?: boolean;
  readonly parent?: LeaseParentRef;
  readonly status: LeaseStatus;
  readonly mount?: LeaseMount;
  readonly landing?: LandingState;
  /** Cleanup choices, kept so a restart finishes the same release. */
  readonly releasing?: LeaseReleaseOptions;
  readonly conflictResolveRunId?: RunId;
  readonly conflictResolveStatus?: 'running' | 'resolved' | 'failed';
  readonly conflictResolveAutoContinue?: boolean;
  readonly conflictResolveError?: string;
  readonly error?: StudioError;
  readonly lastSeq: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface LeaseSummary {
  readonly syncConflict?: StudioError;
  readonly lastCommit?: BranchCommitResult;
  readonly id: LeaseId;
  readonly owner: LeaseOwner;
  readonly workspaceId: WorkspaceId;
  readonly strategy: 'worktree' | 'shadow';
  readonly status: LeaseStatus;
  readonly branchName?: string;
  readonly targetBranch?: string;
  readonly parentBranch?: string;
  readonly targetBranchLocked?: boolean;
  readonly ahead?: number;
  readonly behind?: number;
  readonly effectiveCwd?: string;
  readonly dirty?: boolean;
  readonly conflictFiles?: readonly string[];
  readonly blockedError?: StudioError;
  readonly conflictResolveRunId?: RunId;
  readonly conflictResolveStatus?: 'running' | 'resolved' | 'failed';
  readonly conflictResolveAutoContinue?: boolean;
  readonly conflictResolveError?: string;
  readonly lastSeq: number;
  readonly updatedAtMs: number;
}

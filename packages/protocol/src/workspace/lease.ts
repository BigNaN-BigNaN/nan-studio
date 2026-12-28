import type { LeaseId, NodeId, PlanId, RunId, WorkId, WorkspaceId } from '../kernel/brand.js';
import type { StudioError } from '../kernel/error.js';
import type { LandingStyle } from './config.js';

export type LeaseOwner =
  | { readonly kind: 'work'; readonly workId: WorkId }
  | { readonly kind: 'run'; readonly runId: RunId }
  | { readonly kind: 'plan'; readonly planId: PlanId };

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

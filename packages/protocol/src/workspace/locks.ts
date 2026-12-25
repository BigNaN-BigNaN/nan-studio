import type {
  LeaseId,
  LockBucketId,
  PlanId,
  PlanNodeId,
  RunId,
  TurnId,
  WorkId,
  WorkspaceId,
} from '../kernel/brand.js';

export type LockOwner =
  | { readonly kind: 'work'; readonly workId: WorkId }
  | { readonly kind: 'run'; readonly runId: RunId; readonly turnId?: TurnId }
  | { readonly kind: 'lease'; readonly leaseId: LeaseId }
  | { readonly kind: 'plan_node'; readonly planId: PlanId; readonly planNodeId: PlanNodeId }
  | {
      readonly kind: 'external';
      readonly leaseToken: string;
      readonly label?: string;
      readonly pid?: number;
    };

export type LockNavigationTarget =
  | {
      readonly kind: 'plan_node';
      readonly workspaceId: WorkspaceId;
      readonly planId: PlanId;
      readonly planNodeId: PlanNodeId;
      readonly workId?: WorkId;
      readonly runId?: RunId;
    }
  | { readonly kind: 'chat'; readonly workspaceId: WorkspaceId; readonly runId: RunId }
  | { readonly kind: 'work'; readonly workspaceId: WorkspaceId; readonly workId: WorkId }
  | { readonly kind: 'external'; readonly label?: string; readonly pid?: number }
  | { readonly kind: 'unavailable'; readonly reason: 'deleted' | 'unresolved' };

export interface LockParticipantView {
  readonly title: string;
  readonly workspaceName?: string;
  readonly planTitle?: string;
  readonly nodeTitle?: string;
  readonly target: LockNavigationTarget;
}

export interface ResourceLockView {
  readonly id: string;
  readonly name: string;
  readonly scope: 'global' | 'workspace';
  readonly workspaceId?: WorkspaceId;
  readonly definition: 'configured' | 'disabled' | 'legacy';
}

export interface LockWaitRef {
  readonly bucket: LockBucketId;
  readonly ownerKey: string;
}

export interface LockHolderActiveUser {
  readonly kind: string;
  readonly id: string;
  readonly label: string;
  readonly participant?: LockParticipantView;
}

export interface LockHolder {
  readonly ownerKey: string;
  readonly owner: LockOwner;
  readonly participant?: LockParticipantView;
  readonly acquiredAtMs: number;
  readonly generation?: number;
  readonly activeUsers?: readonly LockHolderActiveUser[];
  readonly pendingRelease?: boolean;
}

export interface LockWaiter {
  readonly ownerKey: string;
  readonly owner: LockOwner;
  readonly participant?: LockParticipantView;
  readonly enqueuedAtMs: number;
}

export interface LockBucketState {
  readonly bucket: LockBucketId;
  readonly capacity: number;
  readonly resource?: ResourceLockView;
  readonly nextGeneration?: number;
  readonly scope?: 'global' | 'workspace';
  readonly holders: readonly LockHolder[];
  readonly waiters: readonly LockWaiter[];
}

export interface LandingQueueMember {
  readonly leaseId: LeaseId;
  readonly targetBranch: string;
  readonly planId?: PlanId;
  readonly planNodeId?: PlanNodeId;
  readonly status: 'queued' | 'running';
  readonly position: number;
}
export interface LockSnapshot {
  readonly landingQueues?: readonly {
    readonly repository: string;
    readonly targetBranch: string;
    readonly capacity: 1;
    readonly members: readonly LandingQueueMember[];
  }[];
  readonly buckets: Readonly<Record<LockBucketId, LockBucketState>>;
  readonly updatedAtMs: number;
  readonly revision?: number;
}

export interface ExternalLockAcquireRequest {
  readonly lockId: string;
  readonly workspaceId?: WorkspaceId;
  readonly label?: string;
  readonly pid?: number;
  readonly ttlMs?: number;
  readonly wait?: boolean;
  readonly waitTimeoutMs?: number;
  readonly leaseToken?: string;
}

export interface ExternalLockAcquireResult {
  readonly granted: boolean;
  readonly leaseToken: string;
  readonly bucket: LockBucketId;
  readonly capacity: number;
  readonly queuePosition?: number;
  readonly holders: readonly LockHolder[];
  readonly expiresAtMs?: number;
}

export interface ExternalLockHeartbeatRequest {
  readonly bucket: LockBucketId;
  readonly leaseToken: string;
  readonly ttlMs?: number;
}

export interface ExternalLockReleaseRequest {
  readonly bucket?: LockBucketId;
  readonly leaseToken: string;
}

export interface ForceReleaseLockRequest {
  readonly expectedGeneration?: number;
  readonly bucket: LockBucketId;
  readonly ownerKey: string;
}

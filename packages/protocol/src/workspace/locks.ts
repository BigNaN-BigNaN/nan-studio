import type { LeaseId, LockBucketId, RunId, WorkId } from '../kernel/brand.js';

export type LockOwner =
  | { readonly kind: 'work'; readonly workId: WorkId }
  | { readonly kind: 'run'; readonly runId: RunId }
  | { readonly kind: 'lease'; readonly leaseId: LeaseId };

export interface LockHolder {
  readonly ownerKey: string;
  readonly owner: LockOwner;
  readonly acquiredAtMs: number;
}

export interface LockWaiter {
  readonly ownerKey: string;
  readonly owner: LockOwner;
  readonly enqueuedAtMs: number;
}

export interface LockBucketState {
  readonly bucket: LockBucketId;
  readonly capacity: number;
  readonly holders: readonly LockHolder[];
  readonly waiters: readonly LockWaiter[];
}

export interface LockSnapshot {
  readonly buckets: Readonly<Record<LockBucketId, LockBucketState>>;
  readonly updatedAtMs: number;
}

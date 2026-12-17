import type {
  LockBucketId,
  LockBucketState,
  LockHolder,
  LockOwner,
  LockSnapshot,
  Result,
  StudioError,
} from '@nan-studio/protocol';
import { ok } from '@nan-studio/protocol';
import type { DecideContext, Decider } from '../kernel/decider.js';

export type LockSignal =
  | {
      readonly type: 'lock.request';
      readonly bucket: LockBucketId;
      readonly owner: LockOwner;
      readonly capacity: number;
      readonly reclaim?: boolean;
    }
  | {
      readonly type: 'lock.release';
      readonly bucket: LockBucketId;
      readonly owner: LockOwner;
    }
  | {
      readonly type: 'lock.cancel';
      readonly owner: LockOwner;
    };

export type LockEvent =
  | {
      readonly type: 'lock.granted';
      readonly bucket: LockBucketId;
      readonly owner: LockOwner;
      readonly capacity: number;
      readonly atMs: number;
    }
  | {
      readonly type: 'lock.queued';
      readonly bucket: LockBucketId;
      readonly owner: LockOwner;
      readonly capacity: number;
      readonly atMs: number;
    }
  | {
      readonly type: 'lock.released';
      readonly bucket: LockBucketId;
      readonly owner: LockOwner;
      readonly atMs: number;
    };

export type LockEffect = {
  readonly kind: 'notify_lock_granted';
  readonly bucket: LockBucketId;
  readonly owner: LockOwner;
};

export function ownerKeyOf(owner: LockOwner): string {
  switch (owner.kind) {
    case 'work':
      return `work:${owner.workId}`;
    case 'run':
      return `run:${owner.runId}`;
    case 'lease':
      return `lease:${owner.leaseId}`;
  }
}

export const initialLockSnapshot: LockSnapshot = {
  buckets: {},
  updatedAtMs: 0,
};

export const lockSchedulerDecider: Decider<LockSnapshot, LockSignal, LockEvent, LockEffect> = {
  initial: initialLockSnapshot,

  decide(state, signal, ctx: DecideContext): Result<readonly LockEvent[], StudioError> {
    switch (signal.type) {
      case 'lock.request': {
        const key = ownerKeyOf(signal.owner);
        const bucket = state.buckets[signal.bucket];
        if (bucket?.holders.some((h) => h.ownerKey === key)) {
          return ok([
            {
              type: 'lock.granted',
              bucket: signal.bucket,
              owner: signal.owner,
              capacity: signal.capacity,
              atMs: ctx.nowMs,
            },
          ]);
        }
        const cap = signal.capacity;
        const holdersCount = bucket?.holders.length ?? 0;
        const canGrant = signal.reclaim || cap === 0 || holdersCount < cap;
        if (canGrant) {
          return ok([
            {
              type: 'lock.granted',
              bucket: signal.bucket,
              owner: signal.owner,
              capacity: cap,
              atMs: ctx.nowMs,
            },
          ]);
        }
        if (bucket?.waiters.some((w) => w.ownerKey === key)) {
          return ok([]);
        }
        return ok([
          {
            type: 'lock.queued',
            bucket: signal.bucket,
            owner: signal.owner,
            capacity: cap,
            atMs: ctx.nowMs,
          },
        ]);
      }

      case 'lock.release': {
        const key = ownerKeyOf(signal.owner);
        const bucket = state.buckets[signal.bucket];
        if (!bucket) return ok([]);
        const events: LockEvent[] = [
          { type: 'lock.released', bucket: signal.bucket, owner: signal.owner, atMs: ctx.nowMs },
        ];
        const remainingHolders = bucket.holders.filter((h) => h.ownerKey !== key).length;
        const cap = bucket.capacity;
        if (bucket.waiters.length > 0 && (cap === 0 || remainingHolders < cap)) {
          const nextWaiter = bucket.waiters[0]!;
          events.push({
            type: 'lock.granted',
            bucket: signal.bucket,
            owner: nextWaiter.owner,
            capacity: cap,
            atMs: ctx.nowMs,
          });
        }
        return ok(events);
      }

      case 'lock.cancel': {
        const key = ownerKeyOf(signal.owner);
        const events: LockEvent[] = [];
        for (const [bId, bucket] of Object.entries(state.buckets)) {
          const wasHolder = bucket.holders.some((h) => h.ownerKey === key);
          const wasWaiter = bucket.waiters.some((w) => w.ownerKey === key);
          if (!wasHolder && !wasWaiter) continue;
          events.push({
            type: 'lock.released',
            bucket: bId as LockBucketId,
            owner: signal.owner,
            atMs: ctx.nowMs,
          });
          if (wasHolder && bucket.waiters.length > 0) {
            const nextWaiter = bucket.waiters[0]!;
            if (nextWaiter.ownerKey !== key) {
              events.push({
                type: 'lock.granted',
                bucket: bId as LockBucketId,
                owner: nextWaiter.owner,
                capacity: bucket.capacity,
                atMs: ctx.nowMs,
              });
            }
          }
        }
        return ok(events);
      }
    }
  },

  evolve(state, event): LockSnapshot {
    const existing: LockBucketState = state.buckets[event.bucket] ?? {
      bucket: event.bucket,
      capacity: 'capacity' in event ? event.capacity : 1,
      holders: [],
      waiters: [],
    };
    const key = ownerKeyOf(event.owner);

    let nextBucket: LockBucketState;
    if (event.type === 'lock.granted') {
      const holders: LockHolder[] = existing.holders.some((h) => h.ownerKey === key)
        ? [...existing.holders]
        : [...existing.holders, { ownerKey: key, owner: event.owner, acquiredAtMs: event.atMs }];
      nextBucket = {
        ...existing,
        capacity: event.capacity,
        holders,
        waiters: existing.waiters.filter((w) => w.ownerKey !== key),
      };
    } else if (event.type === 'lock.queued') {
      const waiters = existing.waiters.some((w) => w.ownerKey === key)
        ? existing.waiters
        : [...existing.waiters, { ownerKey: key, owner: event.owner, enqueuedAtMs: event.atMs }];
      nextBucket = { ...existing, capacity: event.capacity, waiters };
    } else {
      nextBucket = {
        ...existing,
        holders: existing.holders.filter((h) => h.ownerKey !== key),
        waiters: existing.waiters.filter((w) => w.ownerKey !== key),
      };
    }

    return {
      buckets: { ...state.buckets, [event.bucket]: nextBucket },
      updatedAtMs: event.atMs,
    };
  },

  react(_stateAfter, event): readonly LockEffect[] {
    if (event.type === 'lock.granted') {
      return [{ kind: 'notify_lock_granted', bucket: event.bucket, owner: event.owner }];
    }
    return [];
  },
};

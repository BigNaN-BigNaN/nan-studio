import type {
  LockBucketId,
  LockBucketState,
  LockHolder,
  LockHolderActiveUser,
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
      readonly scope?: 'global' | 'workspace';
    }
  | {
      readonly type: 'lock.release';
      readonly bucket: LockBucketId;
      readonly owner: LockOwner;
      readonly expectedGeneration?: number;
    }
  | {
      readonly type: 'lock.cancel';
      readonly owner: LockOwner;
    }
  | {
      readonly type: 'lock.force_release';
      readonly bucket: LockBucketId;
      readonly ownerKey: string;
    }
  | {
      readonly type: 'lock.set_capacity';
      readonly bucket: LockBucketId;
      readonly capacity: number;
    }
  | {
      readonly type: 'lock.update_holder_meta';
      readonly bucket: LockBucketId;
      readonly ownerKey: string;
      readonly activeUsers?: readonly LockHolderActiveUser[];
      readonly pendingRelease?: boolean;
    };

export type LockEvent =
  | {
      readonly type: 'lock.granted';
      readonly bucket: LockBucketId;
      readonly owner: LockOwner;
      readonly capacity: number;
      readonly scope?: 'global' | 'workspace';
      readonly atMs: number;
    }
  | {
      readonly type: 'lock.queued';
      readonly bucket: LockBucketId;
      readonly owner: LockOwner;
      readonly capacity: number;
      readonly scope?: 'global' | 'workspace';
      readonly atMs: number;
    }
  | {
      readonly type: 'lock.released';
      readonly bucket: LockBucketId;
      readonly owner: LockOwner;
      readonly atMs: number;
    }
  | {
      readonly type: 'lock.capacity_updated';
      readonly bucket: LockBucketId;
      readonly capacity: number;
      readonly atMs: number;
    }
  | {
      readonly type: 'lock.holder_meta_updated';
      readonly bucket: LockBucketId;
      readonly ownerKey: string;
      readonly activeUsers?: readonly LockHolderActiveUser[];
      readonly pendingRelease?: boolean;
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
    case 'plan_node':
      return `plan_node:${owner.planId}:${owner.planNodeId}`;
    case 'external':
      return `external:${owner.leaseToken}`;
  }
}

export function sortLockSpecsDeterministically<T extends { readonly bucket: LockBucketId }>(
  specs: readonly T[],
): readonly T[] {
  const byBucket = new Map<string, T>();
  for (const spec of specs) {
    if (!byBucket.has(spec.bucket)) {
      byBucket.set(spec.bucket, spec);
    }
  }
  return [...byBucket.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
}

/**
 * Detect whether `requesterOwnerKey` waiting on `requestedBucket` would form a wait cycle
 * across lock holders and waiters (GIT-Q05). Returns the readable dependency chain or `null`.
 */
export function detectLockWaitCycle(
  state: LockSnapshot,
  requesterOwnerKey: string,
  requestedBucket: LockBucketId,
  requesterHeldBuckets: readonly LockBucketId[] = [],
  requesterChainOwnerKeys: readonly string[] = [],
): readonly string[] | null {
  const targetBucket = state.buckets[requestedBucket];
  if (!targetBucket) return null;
  if (targetBucket.holders.some((h) => h.ownerKey === requesterOwnerKey)) return null;
  const cap = targetBucket.capacity;
  if (cap === 0 || targetBucket.holders.length < cap) {
    return null;
  }

  // Wait-for graph: ownerKey -> Set<ownerKey>
  const waitEdges = new Map<string, Set<string>>();
  const addEdge = (from: string, to: string) => {
    if (from === to) return;
    let set = waitEdges.get(from);
    if (!set) {
      set = new Set();
      waitEdges.set(from, set);
    }
    set.add(to);
  };

  for (const bucket of Object.values(state.buckets)) {
    for (const waiter of bucket.waiters) {
      for (const holder of bucket.holders) {
        addEdge(waiter.ownerKey, holder.ownerKey);
      }
    }
  }

  const requesterSet = new Set<string>([requesterOwnerKey, ...requesterChainOwnerKeys]);
  // Any waiter on a bucket already held by the requester (or its upstream chain) waits on the requester
  for (const heldBucketId of requesterHeldBuckets) {
    const heldBucket = state.buckets[heldBucketId];
    if (!heldBucket) continue;
    for (const waiter of heldBucket.waiters) {
      addEdge(waiter.ownerKey, requesterOwnerKey);
    }
  }

  // Proposed edges: requester -> holders of requestedBucket
  const startHolders = targetBucket.holders.map((h) => h.ownerKey);
  for (const holderKey of startHolders) {
    if (requesterSet.has(holderKey)) {
      return [requesterOwnerKey, requestedBucket, holderKey];
    }
    // BFS/DFS from holderKey to see if we can reach any node in requesterSet
    const visited = new Set<string>();
    const parent = new Map<string, string | null>([[holderKey, null]]);
    const queue: string[] = [holderKey];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const nexts = waitEdges.get(cur);
      if (!nexts) continue;
      for (const next of nexts) {
        if (requesterSet.has(next)) {
          const chain: string[] = [next];
          let p: string | null | undefined = cur;
          while (p) {
            chain.push(p);
            p = parent.get(p);
          }
          chain.reverse();
          return [requesterOwnerKey, requestedBucket, ...chain];
        }
        if (!visited.has(next) && !parent.has(next)) {
          parent.set(next, cur);
          queue.push(next);
        }
      }
    }
  }

  return null;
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
        const resolvedScope =
          signal.scope ?? (signal.bucket.startsWith('res:global:') ? 'global' : undefined);
        if (canGrant) {
          return ok([
            {
              type: 'lock.granted',
              bucket: signal.bucket,
              owner: signal.owner,
              capacity: cap,
              ...(resolvedScope ? { scope: resolvedScope } : {}),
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
            ...(resolvedScope ? { scope: resolvedScope } : {}),
            atMs: ctx.nowMs,
          },
        ]);
      }

      case 'lock.release': {
        const key = ownerKeyOf(signal.owner);
        const bucket = state.buckets[signal.bucket];
        if (!bucket) return ok([]);
        const holder = bucket.holders.find((h) => h.ownerKey === key);
        // Guard against late release from a revoked/stale generation (PLAN-C09)
        if (
          signal.expectedGeneration !== undefined &&
          holder?.generation !== undefined &&
          holder.generation !== signal.expectedGeneration
        ) {
          return ok([]);
        }
        if (
          signal.expectedGeneration !== undefined &&
          !holder &&
          bucket.waiters.every((w) => w.ownerKey !== key)
        ) {
          return ok([]);
        }
        const wasHolder = Boolean(holder);
        const events: LockEvent[] = [
          { type: 'lock.released', bucket: signal.bucket, owner: signal.owner, atMs: ctx.nowMs },
        ];
        if (wasHolder) {
          const remainingHolders = bucket.holders.filter((h) => h.ownerKey !== key).length;
          const cap = bucket.capacity;
          const nextWaiter = bucket.waiters.find((w) => w.ownerKey !== key);
          if (nextWaiter && (cap === 0 || remainingHolders < cap)) {
            events.push({
              type: 'lock.granted',
              bucket: signal.bucket,
              owner: nextWaiter.owner,
              capacity: cap,
              atMs: ctx.nowMs,
            });
          }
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

      case 'lock.force_release': {
        const bucket = state.buckets[signal.bucket];
        if (!bucket) return ok([]);
        const holder = bucket.holders.find((h) => h.ownerKey === signal.ownerKey);
        const waiter = bucket.waiters.find((w) => w.ownerKey === signal.ownerKey);
        const targetOwner = holder?.owner ?? waiter?.owner;
        if (!targetOwner) return ok([]);
        const events: LockEvent[] = [
          { type: 'lock.released', bucket: signal.bucket, owner: targetOwner, atMs: ctx.nowMs },
        ];
        if (holder) {
          const remainingHolders = bucket.holders.filter((h) => h.ownerKey !== signal.ownerKey).length;
          const nextWaiter = bucket.waiters.find((w) => w.ownerKey !== signal.ownerKey);
          if (nextWaiter && (bucket.capacity === 0 || remainingHolders < bucket.capacity)) {
            events.push({
              type: 'lock.granted',
              bucket: signal.bucket,
              owner: nextWaiter.owner,
              capacity: bucket.capacity,
              atMs: ctx.nowMs,
            });
          }
        }
        return ok(events);
      }

      case 'lock.set_capacity': {
        const bucket = state.buckets[signal.bucket];
        if (!bucket) return ok([]);
        const nextCap = Math.max(0, Math.floor(signal.capacity));
        if (bucket.capacity === nextCap) return ok([]);
        const events: LockEvent[] = [
          {
            type: 'lock.capacity_updated',
            bucket: signal.bucket,
            capacity: nextCap,
            atMs: ctx.nowMs,
          },
        ];
        // On scale-up, wake FIFO waiters up to the new capacity; on scale-down, keep all existing holders (WS-R04)
        let projectedHolders = bucket.holders.length;
        if (nextCap === 0 || projectedHolders < nextCap) {
          for (const w of bucket.waiters) {
            if (nextCap !== 0 && projectedHolders >= nextCap) break;
            if (bucket.holders.some((h) => h.ownerKey === w.ownerKey)) continue;
            events.push({
              type: 'lock.granted',
              bucket: signal.bucket,
              owner: w.owner,
              capacity: nextCap,
              atMs: ctx.nowMs,
            });
            projectedHolders++;
          }
        }
        return ok(events);
      }

      case 'lock.update_holder_meta': {
        const bucket = state.buckets[signal.bucket];
        if (!bucket?.holders.some((h) => h.ownerKey === signal.ownerKey)) return ok([]);
        return ok([
          {
            type: 'lock.holder_meta_updated',
            bucket: signal.bucket,
            ownerKey: signal.ownerKey,
            ...(signal.activeUsers !== undefined ? { activeUsers: signal.activeUsers } : {}),
            ...(signal.pendingRelease !== undefined ? { pendingRelease: signal.pendingRelease } : {}),
            atMs: ctx.nowMs,
          },
        ]);
      }
    }
  },

  evolve(state, event): LockSnapshot {
    const existing: LockBucketState = state.buckets[event.bucket] ?? {
      bucket: event.bucket,
      capacity: 'capacity' in event ? event.capacity : 1,
      nextGeneration: 1,
      holders: [],
      waiters: [],
    };

    let nextBucket: LockBucketState;
    if (event.type === 'lock.granted') {
      const key = ownerKeyOf(event.owner);
      const alreadyHolder = existing.holders.some((h) => h.ownerKey === key);
      const gen = existing.nextGeneration ?? 1;
      const holders: LockHolder[] = alreadyHolder
        ? [...existing.holders]
        : [
            ...existing.holders,
            { ownerKey: key, owner: event.owner, acquiredAtMs: event.atMs, generation: gen },
          ];
      nextBucket = {
        ...existing,
        capacity: event.capacity,
        ...(event.scope ? { scope: event.scope } : existing.scope ? { scope: existing.scope } : {}),
        nextGeneration: alreadyHolder ? gen : gen + 1,
        holders,
        waiters: existing.waiters.filter((w) => w.ownerKey !== key),
      };
    } else if (event.type === 'lock.queued') {
      const key = ownerKeyOf(event.owner);
      const waiters = existing.waiters.some((w) => w.ownerKey === key)
        ? existing.waiters
        : [...existing.waiters, { ownerKey: key, owner: event.owner, enqueuedAtMs: event.atMs }];
      nextBucket = {
        ...existing,
        capacity: event.capacity,
        ...(event.scope ? { scope: event.scope } : existing.scope ? { scope: existing.scope } : {}),
        waiters,
      };
    } else if (event.type === 'lock.capacity_updated') {
      nextBucket = {
        ...existing,
        capacity: event.capacity,
      };
    } else if (event.type === 'lock.holder_meta_updated') {
      nextBucket = {
        ...existing,
        holders: existing.holders.map((h) => {
          if (h.ownerKey !== event.ownerKey) return h;
          return {
            ...h,
            ...(event.activeUsers !== undefined ? { activeUsers: event.activeUsers } : {}),
            ...(event.pendingRelease !== undefined ? { pendingRelease: event.pendingRelease } : {}),
          };
        }),
      };
    } else {
      const key = ownerKeyOf(event.owner);
      nextBucket = {
        ...existing,
        nextGeneration: (existing.nextGeneration ?? 1) + 1,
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

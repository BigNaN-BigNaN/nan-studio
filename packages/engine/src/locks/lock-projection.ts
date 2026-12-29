import type {
  LockBucketId,
  LockBucketState,
  LockOwner,
  LockParticipantView,
  LockSnapshot,
  PlanNodeId,
  ResourceLockView,
  WorkspaceId,
} from '@nan-studio/protocol';
import { isWorkspaceResourceLocksEnabled } from '@nan-studio/protocol';
import type { CompileEnvReader } from '../ports/index.js';

export function projectResourceLocks(
  snapshot: LockSnapshot,
  revision: number,
  config: CompileEnvReader,
  participant: (owner: LockOwner) => LockParticipantView,
): LockSnapshot {
  const buckets: Record<LockBucketId, LockBucketState> = {};
  const global = config.getGlobalResourceLocks?.() ?? [];
  for (const bucket of Object.values(snapshot.buckets)) {
    if (!bucket.bucket.startsWith('res:')) continue;
    const [, scopeId, ...idParts] = bucket.bucket.split(':');
    const id = idParts.join(':');
    const workspaceId = scopeId === 'global' ? undefined : (scopeId as WorkspaceId);
    const workspace = workspaceId ? config.getWorkspace(workspaceId) : undefined;
    const rules = workspaceId ? workspace?.resourceLocks : global;
    const rule = rules?.find((candidate) => candidate.id.trim() === id);
    const disabled = rule?.enabled === false || (workspace && !isWorkspaceResourceLocksEnabled(workspace));
    const resource: ResourceLockView = {
      id,
      name: rule?.label?.trim() || id,
      scope: workspaceId ? 'workspace' : 'global',
      ...(workspaceId ? { workspaceId } : {}),
      definition: disabled ? 'disabled' : rule ? 'configured' : 'legacy',
    };
    buckets[bucket.bucket] = {
      ...bucket,
      resource,
      holders: bucket.holders.map((holder) => {
        const owner = holder.owner;
        return {
          ...holder,
          participant: participant(holder.owner),
          ...(holder.activeUsers && owner.kind === 'plan_node'
            ? {
                activeUsers: holder.activeUsers.map((user) => ({
                  ...user,
                  participant: participant({
                    kind: 'plan_node',
                    planId: owner.planId,
                    planNodeId: user.id as PlanNodeId,
                  }),
                })),
              }
            : {}),
        };
      }),
      waiters: bucket.waiters.map((waiter) => ({ ...waiter, participant: participant(waiter.owner) })),
    };
  }
  return { ...snapshot, buckets, revision };
}

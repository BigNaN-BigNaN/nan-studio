import { createHash } from 'node:crypto';
import type { AggregateHost } from '@nan-studio/engine';
import {
  err,
  isWorkspaceResourceLocksEnabled,
  makeError,
  ok,
  resolveResourceLockSpec,
  type WorkspaceConfig,
} from '@nan-studio/protocol';

export async function lockOperation(
  host: AggregateHost,
  ws: WorkspaceConfig,
  scope: string,
  op: 'lock.acquire' | 'lock.heartbeat' | 'lock.release' | 'lock.list',
  p: Record<string, unknown>,
) {
  const rules = isWorkspaceResourceLocksEnabled(ws)
    ? (ws.resourceLocks ?? []).filter((r) => r.scope !== 'global' && r.enabled !== false)
    : [];
  if (op === 'lock.list') {
    const snapshot = host.getLocks();
    return ok(
      rules.map((rule) => {
        const spec = resolveResourceLockSpec('workspace:' + rule.id, ws);
        const state = snapshot.buckets[spec.bucket];
        return {
          id: rule.id,
          capacity: spec.capacity,
          holders: state?.holders.length ?? 0,
          waiting: state?.waiters.length ?? 0,
        };
      }),
    );
  }
  const rule = rules.find((r) => r.id === p['lockId']);
  if (!rule) return err(makeError('FORBIDDEN', '请指定已启用的工作区私有锁'));
  const lockId = 'workspace:' + rule.id;
  const { bucket } = resolveResourceLockSpec(lockId, ws);
  const ttlMs = Number(p['ttlMs'] ?? 60000);
  const leaseToken =
    'op_' +
    createHash('sha256')
      .update(JSON.stringify([scope, lockId, p['requestId']]))
      .digest('hex');
  if (op === 'lock.release') return ok(host.releaseExternalLock({ bucket, leaseToken }));
  if (op === 'lock.heartbeat') return ok(host.heartbeatExternalLock({ bucket, leaseToken, ttlMs }));
  const { granted, queuePosition, expiresAtMs } = await host.acquireExternalLock({
    workspaceId: ws.id,
    lockId,
    leaseToken,
    ttlMs,
  });
  return ok({ granted, queuePosition, expiresAtMs });
}

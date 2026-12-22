import { asLockBucketId, asWorkspaceId, err, makeError } from '@nan-studio/protocol';
import { boolFlag, numFlag, type ParsedArgs, strFlag } from '../args.js';
import { connectClient, type ResolvedTarget } from '../connect.js';
import { emitResult } from '../output.js';

export async function runLocksCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('locks', conn, json);
  try {
    const client = conn.value;
    if (!action || action === 'list') {
      const res = await client.getLocks();
      return emitResult('locks.list', res, json, (snap) => {
        const entries = Object.values(snap.buckets);
        if (entries.length === 0) return '(no active locks)';
        return entries
          .map((b) => {
            const holders = b.holders.map((h) => h.ownerKey).join(', ') || '-';
            const waiters = b.waiters.map((w) => w.ownerKey).join(', ') || '-';
            return `${b.bucket}  ${b.holders.length}/${b.capacity}  holders=[${holders}]  waiters=[${waiters}]`;
          })
          .join('\n');
      });
    }

    if (action === 'acquire') {
      const lockId = args.positionals[2] ?? strFlag(args, 'lock');
      if (!lockId) {
        return emitResult(
          'locks.acquire',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              'Usage: nan locks acquire <lockId> [--wait] [--timeout <ms>] [--label <text>]',
            ),
          ),
          json,
        );
      }
      const wsRaw = strFlag(args, 'workspace');
      const label = strFlag(args, 'label');
      const wait = boolFlag(args, 'wait');
      const timeoutMs = numFlag(args, 'timeout');
      const ttlMs = numFlag(args, 'ttl');
      const pid = numFlag(args, 'pid') ?? process.pid;
      const res = await client.acquireExternalLock({
        lockId,
        ...(wsRaw ? { workspaceId: asWorkspaceId(wsRaw) } : {}),
        ...(label ? { label } : {}),
        pid,
        ...(ttlMs !== undefined ? { ttlMs } : {}),
        ...(wait ? { wait: true } : {}),
        ...(timeoutMs !== undefined ? { waitTimeoutMs: timeoutMs } : {}),
      });
      return emitResult('locks.acquire', res, json, (r) =>
        r.granted
          ? `granted bucket=${r.bucket} token=${r.leaseToken}`
          : `busy bucket=${r.bucket} queuePosition=${r.queuePosition ?? '?'}`,
      );
    }

    if (action === 'release') {
      const token = args.positionals[2] ?? strFlag(args, 'token');
      if (!token) {
        return emitResult(
          'locks.release',
          err(
            makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan locks release <leaseToken> [--bucket <bucket>]'),
          ),
          json,
        );
      }
      const bucketRaw = strFlag(args, 'bucket');
      const res = await client.releaseExternalLock({
        leaseToken: token,
        ...(bucketRaw ? { bucket: asLockBucketId(bucketRaw) } : {}),
      });
      return emitResult('locks.release', res, json, () => 'released');
    }

    if (action === 'force-release') {
      const bucketRaw = args.positionals[2] ?? strFlag(args, 'bucket');
      const ownerKey = args.positionals[3] ?? strFlag(args, 'owner');
      if (!bucketRaw || !ownerKey) {
        return emitResult(
          'locks.force-release',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan locks force-release <bucket> <ownerKey>')),
          json,
        );
      }
      const res = await client.forceReleaseLock({
        bucket: asLockBucketId(bucketRaw),
        ownerKey,
      });
      return emitResult(
        'locks.force-release',
        res,
        json,
        () => `force-released ${ownerKey} from ${bucketRaw}`,
      );
    }

    return emitResult(
      'locks',
      err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown locks action "${action}"`)),
      json,
    );
  } finally {
    conn.value.dispose();
  }
}

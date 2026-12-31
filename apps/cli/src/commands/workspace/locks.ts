import { asLockBucketId, asWorkspaceId, err, makeError } from '@nan-studio/protocol';
import { boolFlag, numFlag, type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult, exitCodeForError } from '../../output.js';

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
            const holders = b.holders.map((h) => h.participant?.title ?? '任务').join('、') || '无';
            const waiters =
              b.waiters.map((w, index) => `#${index + 1} ${w.participant?.title ?? '任务'}`).join('、') ||
              '无';
            const scope = b.resource?.scope === 'global' ? '全局' : '工作区';
            return `${b.resource?.name ?? '资源锁'} (${b.resource?.id ?? b.bucket}) [${scope}] 占用 ${b.holders.length}/${b.capacity} · 持有 ${holders} · 排队 ${waiters}`;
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
      const pid = numFlag(args, 'pid');
      const res = await client.acquireExternalLock({
        lockId,
        ...(wsRaw ? { workspaceId: asWorkspaceId(wsRaw) } : {}),
        ...(label ? { label } : {}),
        ...(pid !== undefined ? { pid } : {}),
        ...(ttlMs !== undefined ? { ttlMs } : {}),
        ...(wait ? { wait: true } : {}),
        ...(timeoutMs !== undefined ? { waitTimeoutMs: timeoutMs } : {}),
      });
      const code = emitResult('locks.acquire', res, json, (r) =>
        r.granted
          ? `granted bucket=${r.bucket} token=${r.leaseToken}`
          : `busy bucket=${r.bucket} queuePosition=${r.queuePosition ?? '?'}`,
      );
      // Scripts chain on the exit code, so a busy lock must not look like success.
      return res.ok && !res.value.granted ? exitCodeForError('LOCKED') : code;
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
      const expectedGeneration = numFlag(args, 'generation');
      if (!bucketRaw || !ownerKey || expectedGeneration === undefined) {
        return emitResult(
          'locks.force-release',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              'Usage: nan locks force-release <bucket> <ownerKey> --generation <generation> (see locks list --json)',
            ),
          ),
          json,
        );
      }
      const res = await client.forceReleaseLock({
        bucket: asLockBucketId(bucketRaw),
        ownerKey,
        expectedGeneration,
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

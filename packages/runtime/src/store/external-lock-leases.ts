import type { ExternalLockLeaseRecord, ExternalLockLeaseStore } from '@nan-studio/engine';
import { asLockBucketId } from '@nan-studio/protocol';
import type { SqliteDb } from '../sqlite/driver.js';

function parseRecord(value: unknown): ExternalLockLeaseRecord {
  if (
    !value ||
    typeof value !== 'object' ||
    !('bucket' in value) ||
    typeof value.bucket !== 'string' ||
    !value.bucket.startsWith('res:') ||
    !('expiresAtMs' in value) ||
    typeof value.expiresAtMs !== 'number' ||
    !Number.isFinite(value.expiresAtMs) ||
    !('owner' in value)
  ) {
    throw new Error('Invalid stored external lock lease');
  }
  const owner = value.owner;
  if (
    !owner ||
    typeof owner !== 'object' ||
    !('leaseToken' in owner) ||
    typeof owner.leaseToken !== 'string' ||
    !owner.leaseToken
  ) {
    throw new Error('Invalid stored external lock lease owner');
  }
  const label = 'label' in owner && typeof owner.label === 'string' ? owner.label : undefined;
  const pid =
    'pid' in owner && typeof owner.pid === 'number' && Number.isSafeInteger(owner.pid) && owner.pid > 0
      ? owner.pid
      : undefined;
  return {
    bucket: asLockBucketId(value.bucket),
    owner: {
      kind: 'external',
      leaseToken: owner.leaseToken,
      ...(label !== undefined ? { label } : {}),
      ...(pid !== undefined ? { pid } : {}),
    },
    expiresAtMs: value.expiresAtMs,
  };
}

export class SqliteExternalLockLeaseStore implements ExternalLockLeaseStore {
  constructor(private readonly db: SqliteDb) {}

  load(): readonly ExternalLockLeaseRecord[] {
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key = 'external_lock_leases'")
      .get<{ value: string }>();
    const raw: unknown = row ? JSON.parse(row.value) : [];
    if (!Array.isArray(raw)) throw new Error('Invalid stored external lock leases');
    return raw.map(parseRecord);
  }

  save(records: readonly ExternalLockLeaseRecord[]): void {
    this.db
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('external_lock_leases', ?)")
      .run(JSON.stringify(records));
  }
}

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AnyEnvelope } from '@nan-studio/protocol';
import { asEventId, asStreamId, asTurnId, asWorkId, makeStreamId } from '@nan-studio/protocol';
import { proc } from '@nan-studio/sys-ops';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeSqliteDriver } from '../sqlite/driver.js';
import { FsBlobStore } from '../store/blob-store.js';
import { SqliteEventStore } from '../store/event-store.js';
import { ExclusiveFileLock } from '../store/lock.js';
import { ProcessRegistry } from '../store/process-registry.js';
import { JsonlStreamStore } from '../store/stream-store.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = join(tmpdir(), `nan-rt-store-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  }
});

describe('runtime persistence & recovery (T2)', () => {
  it('enforces atomic append rollback, Upcaster read, projection rebuild, and migration backup (AC-P1, P6, P7, P9)', async () => {
    const dir = makeTempDir();
    const driver = new NodeSqliteDriver();
    const db = driver.open(join(dir, 'studio.db'));
    const store = new SqliteEventStore(
      db,
      dir,
      undefined,
      [
        {
          type: 'work.created',
          fromV: 1,
          up: (p) => ({ ...(p as Record<string, unknown>), upcasted: true }),
        },
      ],
      1,
    );
    store.initAndMigrate();

    const wid = asWorkId('w1');
    const sid = makeStreamId('work', wid);
    const ev1: AnyEnvelope = {
      streamId: sid,
      seq: 1,
      eventId: asEventId('ev1'),
      occurredAtMs: 1000,
      schemaV: 1,
      type: 'work.created',
      payload: { title: 'Demo', goal: 'G' },
    };
    await store.append(sid, 0, [ev1]);

    // AC-P1: conflict mid-append leaves zero partial writes
    await expect(
      store.append(sid, 99, [
        { ...ev1, seq: 2, eventId: asEventId('ev2'), type: 'work.started', payload: {} },
      ]),
    ).rejects.toThrow();
    expect(await store.read(sid, 0)).toHaveLength(1);

    // AC-P6: Upcaster upgrades v1 -> v2 on read
    const readBack = await store.read(sid, 0);
    expect((readBack[0]?.payload as { upcasted?: boolean } | undefined)?.upcasted).toBe(true);

    // AC-P7: rebuildAllProjections matches work_index
    const before = db.prepare('SELECT * FROM work_index').all();
    db.exec('DELETE FROM work_index;');
    store.rebuildAllProjections();
    const after = db.prepare('SELECT * FROM work_index').all();
    expect(after).toEqual(before);

    // AC-P9: failing migration creates backup first and preserves pre-migration schema_version
    expect(() =>
      store.initAndMigrate([
        { version: 1, name: '0001_initial', sql: '' },
        { version: 2, name: '0002_bad', sql: 'INVALID SQL SYNTAX;' },
      ]),
    ).toThrow();
    const ver = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get<{ value: string }>();
    expect(ver?.value).toBe('1');
    expect(existsSync(join(dir, 'backups'))).toBe(true);

    db.close();
  });

  it('writes 10,000 stream frames and seeks via sparse turn_log_index (AC-P8)', async () => {
    const dir = makeTempDir();
    const db = new NodeSqliteDriver().open(join(dir, 'studio.db'));
    const evStore = new SqliteEventStore(db, dir);
    evStore.initAndMigrate();

    const streamStore = new JsonlStreamStore(dir, db);
    const tid = asTurnId('turn_10k');
    const batch = Array.from({ length: 10_000 }, (_, i) => ({
      turnId: tid,
      offset: i,
      atMs: 1000 + i,
      kind: 'text' as const,
      data: `frame-${i}`,
    }));
    await streamStore.append(tid, batch);
    const logRef = await streamStore.close(tid);
    expect(logRef.frameCount).toBe(10_000);

    const idxCount = db
      .prepare('SELECT COUNT(*) AS c FROM turn_log_index WHERE turn_id = ?')
      .get<{ c: number }>(tid);
    expect(idxCount?.c).toBe(Math.ceil(10_000 / 256));

    const tail = await streamStore.read(tid, 9990);
    expect(tail.map((f) => f.offset)).toEqual([9991, 9992, 9993, 9994, 9995, 9996, 9997, 9998, 9999]);
    db.close();
  });

  it('enforces exclusive studio.lock, FsBlobStore, and ProcessRegistry orphan cleanup (AC-P4)', async () => {
    const dir = makeTempDir();
    const lockPath = join(dir, 'studio.lock');
    const l1 = ExclusiveFileLock.acquire(lockPath);
    expect(l1.ok).toBe(true);
    const l2 = ExclusiveFileLock.acquire(lockPath);
    expect(l2.ok).toBe(false);
    if (!l2.ok) expect(l2.error.code).toBe('LOCKED');
    if (l1.ok) l1.value.release();

    const blobs = new FsBlobStore(dir);
    const ref = await blobs.put(new TextEncoder().encode('hello blob'), 'text/plain');
    const got = await blobs.get(ref.sha256);
    expect(new TextDecoder().decode(got!)).toBe('hello blob');

    const db = new NodeSqliteDriver().open(join(dir, 'studio.db'));
    new SqliteEventStore(db, dir).initAndMigrate();
    const procReg = new ProcessRegistry(db);

    // Mismatched proc_start_at (PID reuse guard): deletes row without killing current process
    procReg.register({
      turnId: 't_reused',
      runId: null,
      pid: process.pid,
      procStartAt: 12345,
      command: 'fake',
    });
    // Real spawned sleeper process
    const spawned = await proc.spawnManaged({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 60000)'],
    });
    expect(spawned.ok).toBe(true);
    if (spawned.ok && spawned.data) {
      procReg.register({
        turnId: 't_orphan',
        runId: null,
        pid: spawned.data.pid,
        procStartAt: spawned.data.startedAt,
        command: 'sleeper',
      });
    }

    const cleaned = await procReg.cleanupOrphans();
    expect(cleaned.pruned).toBe(2);
    expect(cleaned.killed).toBe(1);
    expect(procReg.listAll()).toHaveLength(0);
    db.close();
  });

  it('guards non-prod channel home against prod home with case-insensitivity (AC-I5)', async () => {
    const { resolveStudioHome } = await import('../channels/home.js');
    const { homedir } = await import('node:os');
    const prod = join(homedir(), '.ns');
    const devRes = resolveStudioHome({}, 'dev', prod.toUpperCase());
    expect(devRes.ok).toBe(false);
    if (!devRes.ok) expect(devRes.error.code).toBe('HOME_FORBIDDEN');
    const testMissing = resolveStudioHome({}, 'test');
    expect(testMissing.ok).toBe(false);
    if (!testMissing.ok) expect(testMissing.error.code).toBe('HOME_REQUIRED');
    void asStreamId;
  });
});

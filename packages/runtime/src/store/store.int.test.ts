import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AnyEnvelope, PlanCanvasSidecarState, PlanEventEnvelope } from '@nan-studio/protocol';
import {
  asCanvasGroupId,
  asEventId,
  asMaterialBatchId,
  asMaterialDraftId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asStreamId,
  asTurnId,
  asWorkId,
  createEmptyCanvasSidecar,
  evolvePlan,
  initialPlanState,
  makeStreamId,
} from '@nan-studio/protocol';
import { proc } from '@nan-studio/sys-ops';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeSqliteDriver } from '../sqlite/driver.js';
import { FsBlobStore } from '../store/blob-store.js';
import { DEFAULT_MIGRATIONS, SqliteEventStore } from '../store/event-store.js';
import { ExclusiveFileLock } from '../store/lock.js';
import { FsPlanCanvasSidecarStore } from '../store/plan-canvas-sidecar-store.js';
import { ProcessRegistry } from '../store/process-registry.js';
import { JsonlStreamStore } from '../store/stream-store.js';
import { canvasDisplay, mergeCanvasDisplay } from './plan-canvas-display.js';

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
  it('[PLAN-B23] [PLAN-B27] keeps unloaded snapshots on moves and requires explicit deletion', () => {
    const dir = makeTempDir();
    const store = new FsPlanCanvasSidecarStore(dir);
    const pid = asPlanId('display-preserve');
    const material = {
      id: 'mat',
      title: '文档',
      x: 0,
      y: 0,
      width: 240,
      height: 120,
      createdAtMs: 2,
      source: { kind: 'text' as const, snapshotHash: '1'.repeat(64) },
      snapshot: { kind: 'text' as const, text: 'PRIVATE_BODY' },
    };
    const saved = store.writeChecked(pid, { ...createEmptyCanvasSidecar(), materials: [material] }, 0);
    if (!saved.ok) throw Error(saved.error.message);
    const display = canvasDisplay(saved.value);
    expect(JSON.stringify(display)).not.toContain('PRIVATE_BODY');
    const move = {
      ...display,
      state: { ...display.state, materials: display.state.materials.map((m) => ({ ...m, x: 50 })) },
      upsertMaterials: [],
      removeMaterialIds: [],
    };
    const next = mergeCanvasDisplay(saved.value, move);
    if (!next.ok) throw Error(next.error.message);
    expect(store.writeChecked(pid, next.value, 1).ok).toBe(true);
    expect(new FsPlanCanvasSidecarStore(dir).readWithRevision(pid)).toMatchObject({
      value: { revision: 2, state: { materials: [{ ...material, x: 50 }] } },
    });
    expect(mergeCanvasDisplay(saved.value, { ...move, revision: 0 })).toMatchObject({
      ok: false,
      error: { details: { reason: 'sidecar_revision_conflict' } },
    });
    const empty = { ...move, state: { ...move.state, materials: [] } };
    expect(mergeCanvasDisplay(saved.value, empty).ok).toBe(false);
    expect(mergeCanvasDisplay(saved.value, { ...empty, removeMaterialIds: ['mat'] })).toMatchObject({
      ok: true,
      value: { materials: [] },
    });
    const updated = { ...material, snapshot: { kind: 'text' as const, text: '更新' } };
    expect(mergeCanvasDisplay(saved.value, { ...move, upsertMaterials: [updated] })).toMatchObject({
      ok: true,
      value: { materials: [{ ...updated, x: 50 }] },
    });
  });
  it('[PLAN-B19] persists and restores a turn edit while protecting the complete original', async () => {
    const dir = makeTempDir();
    const store = new FsPlanCanvasSidecarStore(dir);
    const blobs = new FsBlobStore(dir);
    const planId = asPlanId('turn-edit');
    const originalRef = await blobs.put(new TextEncoder().encode('- [ ] Original'), 'text/plain');
    const snapshot = {
      kind: 'turn' as const,
      userPrompt: 'Original prompt',
      assistantText: '- [ ] Ori',
      fullContent: originalRef,
      partCount: 1,
      truncated: true,
    };
    const material = {
      id: 'turn-1',
      title: 'Turn',
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      createdAtMs: 10,
      source: {
        kind: 'turn' as const,
        runId: asRunId('run'),
        turnId: asTurnId('turn'),
        turnIndex: 1,
        planNodeId: asPlanNodeId('source'),
        snapshotHash: '1'.repeat(64),
      },
      snapshot,
    };
    const state = { ...createEmptyCanvasSidecar(), materials: [material] };
    expect(store.writeChecked(planId, state, 0)).toEqual({ ok: true, value: { state, revision: 1 } });
    const editedRef = await blobs.put(new TextEncoder().encode(`- [x] ${'改'.repeat(12_000)}`), 'text/plain');
    const edited = {
      ...material,
      snapshot: { ...snapshot, editedBody: { kind: 'blob' as const, ref: editedRef } },
    };
    const editedState = { ...state, materials: [edited] };
    expect(store.writeChecked(planId, editedState, 1)).toEqual({
      ok: true,
      value: { state: editedState, revision: 2 },
    });
    const reopened = new FsPlanCanvasSidecarStore(dir);
    expect(reopened.readWithRevision(planId)).toEqual({
      ok: true,
      value: { state: editedState, revision: 2 },
    });
    const blankRef = await blobs.put(new TextEncoder().encode(' \n'), 'text/plain');
    const missingRef = { ...editedRef, sha256: 'a'.repeat(64) };
    for (const [ref, code] of [
      [blankRef, 'INVALID_COMMAND_PAYLOAD'],
      [missingRef, 'BLOB_NOT_FOUND'],
    ] as const) {
      expect(
        reopened.writeChecked(
          planId,
          {
            ...state,
            materials: [{ ...edited, snapshot: { ...snapshot, editedBody: { kind: 'blob', ref } } }],
          },
          2,
        ),
      ).toMatchObject({ ok: false, error: { code } });
    }
    expect(
      reopened.writeChecked(
        planId,
        {
          ...state,
          materials: [{ ...edited, snapshot: { ...edited.snapshot, fullContent: editedRef } }],
        },
        2,
      ),
    ).toMatchObject({ ok: false, error: { details: { reason: 'material_original_immutable' } } });
    expect(reopened.writeChecked(planId, state, 1)).toMatchObject({
      ok: false,
      error: { details: { reason: 'sidecar_revision_conflict' } },
    });
    expect(reopened.writeChecked(planId, state, 2)).toEqual({ ok: true, value: { state, revision: 3 } });
    expect(await blobs.get(editedRef.sha256)).not.toBeNull();
    expect(new TextDecoder().decode((await blobs.get(originalRef.sha256))!)).toBe('- [ ] Original');

    const diskPath = join(dir, 'plan-canvas-sidecars', `${planId}.json`);
    const damaged = JSON.stringify({
      ...state,
      revision: 3,
      materials: [{ ...material, snapshot: { ...snapshot, editedBody: { kind: 'inline', text: '' } } }],
    });
    writeFileSync(diskPath, damaged, 'utf8');
    expect(reopened.readWithRevision(planId)).toMatchObject({
      ok: false,
      error: { code: 'STORE_UNAVAILABLE' },
    });
    expect(reopened.writeChecked(planId, state, 3)).toMatchObject({
      ok: false,
      error: { code: 'STORE_UNAVAILABLE' },
    });
    expect(readFileSync(diskPath, 'utf8')).toBe(damaged);
  });

  it('opens the frozen v1 database, keeps the pre-upgrade backup and rejects a newer database', async () => {
    const dir = makeTempDir();
    const driver = new NodeSqliteDriver();
    const db = driver.open(join(dir, 'studio.db'));
    try {
      db.exec(
        readFileSync(new URL('../../../../tests/fixtures/compat/db/v1/studio.sql', import.meta.url), 'utf8'),
      );
      const store = new SqliteEventStore(db, dir);
      store.initAndMigrate();
      const sid = makeStreamId('work', asWorkId('w1'));
      expect(await store.read(sid, 0)).toMatchObject([
        { seq: 1, type: 'work.created', payload: { title: 'Demo' } },
      ]);
      const copy = driver.open(join(dir, 'backups', readdirSync(join(dir, 'backups'))[0]!));
      try {
        expect(copy.prepare("SELECT value FROM meta WHERE key='schema_version'").get()).toMatchObject({
          value: '1',
        });
      } finally {
        copy.close();
      }
      expect(DEFAULT_MIGRATIONS[1]?.sql.trim()).toBe(
        readFileSync(new URL('./migrations/0002_command_receipts.sql', import.meta.url), 'utf8')
          .replaceAll('\r\n', '\n')
          .trim(),
      );
      expect(store.getReceipt('old')).toBeUndefined();
      expect(() => store.initAndMigrate(DEFAULT_MIGRATIONS.slice(0, 1))).toThrow(/newer than supported/);
    } finally {
      db.close();
    }
  });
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
    store.initAndMigrate(DEFAULT_MIGRATIONS.slice(0, 1));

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
    store.initAndMigrate();
    expect(readdirSync(join(dir, 'backups'))).toHaveLength(1);

    // AC-P1: conflict mid-append leaves zero partial writes
    await expect(
      store.append(
        sid,
        99,
        [{ ...ev1, seq: 2, eventId: asEventId('ev2'), type: 'work.started', payload: {} }],
        { key: 'rolled-back', digest: 'abc' },
      ),
    ).rejects.toThrow();
    expect(store.getReceipt('rolled-back')).toBeUndefined();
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
        { version: 3, name: '0003_bad', sql: 'INVALID SQL SYNTAX;' },
      ]),
    ).toThrow();
    const ver = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get<{ value: string }>();
    expect(ver?.value).toBe('2');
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

  it('guards prod home and descendants, including Windows case variants (AC-I5)', async () => {
    const { resolveStudioHome } = await import('../channels/home.js');
    const { homedir } = await import('node:os');
    const prod = join(homedir(), '.ns');
    const candidates = [prod, join(prod, 'nested')];
    if (process.platform === 'win32') candidates.push(prod.toUpperCase());
    for (const candidate of candidates) {
      expect(resolveStudioHome({}, 'dev', candidate)).toMatchObject({
        ok: false,
        error: { code: 'HOME_FORBIDDEN' },
      });
    }
    const testMissing = resolveStudioHome({}, 'test');
    expect(testMissing.ok).toBe(false);
    if (!testMissing.ok) expect(testMissing.error.code).toBe('HOME_REQUIRED');
    void asStreamId;
  });

  it('migrates legacy case:* streams, case.* events, assistant run origins, and case lease owners to plan:* on initAndMigrate', async () => {
    const dir = makeTempDir();
    const db = new NodeSqliteDriver().open(join(dir, 'studio.db'));
    try {
      const store1 = new SqliteEventStore(db, dir);
      store1.initAndMigrate();

      // Seed pre-rename v0.1.7 rows directly in SQLite
      db.prepare(
        'INSERT INTO streams (stream_id, kind, last_seq, terminal, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('case:c_hist', 'case', 6, 1, 1000, 5000);
      db.prepare(
        'INSERT INTO streams (stream_id, kind, last_seq, terminal, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('run:assistant_c_hist', 'run', 2, 0, 1100, 1200);
      db.prepare(
        'INSERT INTO streams (stream_id, kind, last_seq, terminal, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('lease:l_hist', 'lease', 1, 0, 1300, 1300);

      const insertEvent = db.prepare(
        'INSERT INTO events (stream_id, seq, event_id, type, schema_v, occurred_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      insertEvent.run(
        'case:c_hist',
        1,
        'ev_c1',
        'case.created',
        1,
        1000,
        JSON.stringify({
          caseId: 'c_hist',
          scope: { kind: 'global' },
          brief: { title: 'Legacy Historical Plan', goal: 'Verify migration', revision: 1 },
          rootNodeId: 'root',
          canvasIsolation: 'parallel',
          branchAssist: 'propose',
          joinAssist: 'propose',
        }),
      );
      insertEvent.run(
        'case:c_hist',
        2,
        'ev_c2',
        'case.branch_added',
        1,
        2000,
        JSON.stringify({
          node: { id: 'n_1', kind: 'work', title: 'Branch 1', draft: false, status: 'pending', folded: true },
          edge: { id: 'e_1', from: 'root', to: 'n_1', kind: 'branch', draft: false },
          by: 'human',
        }),
      );
      insertEvent.run(
        'case:c_hist',
        3,
        'ev_c2b',
        'case.branch_patched',
        1,
        2500,
        JSON.stringify({ caseNodeId: 'n_1', title: 'Branch 1 (Patched)' }),
      );
      insertEvent.run(
        'case:c_hist',
        4,
        'ev_c3',
        'case.plan_proposed',
        1,
        3000,
        JSON.stringify({
          plan: {
            summary: 'Propose next',
            steps: [
              { kind: 'propose_patch_node', caseNodeId: 'n_1', title: 'Patched' },
              { kind: 'close_case', reason: 'done' },
            ],
          },
        }),
      );
      insertEvent.run(
        'case:c_hist',
        5,
        'ev_c4',
        'case.meta_updated',
        1,
        4000,
        JSON.stringify({ title: 'Legacy Historical Plan (Edited)', pinned: true, tags: ['legacy'] }),
      );
      insertEvent.run(
        'case:c_hist',
        6,
        'ev_c5',
        'case.closed',
        1,
        5000,
        JSON.stringify({ status: 'done', reason: 'shipped' }),
      );

      insertEvent.run(
        'run:assistant_c_hist',
        1,
        'ev_r1',
        'run.opened',
        1,
        1100,
        JSON.stringify({
          runId: 'assistant_c_hist',
          title: 'Assistant',
          origin: { kind: 'assistant', caseId: 'c_hist', agentId: 'orchestrator' },
          config: { engine: 'codex', model: 'gpt-5', cwd: dir, permission: { mode: 'read_only' } },
        }),
      );
      insertEvent.run(
        'run:assistant_c_hist',
        2,
        'ev_r2',
        'turn.started',
        1,
        1200,
        JSON.stringify({
          turnId: 't_hist',
          index: 1,
          origin: { kind: 'assistant', caseId: 'c_hist' },
          session: 'new',
          model: 'gpt-5',
          permission: { mode: 'read_only' },
          inputRef: { sha256: 'abc', size: 3, mime: 'text/plain' },
        }),
      );
      insertEvent.run(
        'lease:l_hist',
        1,
        'ev_l1',
        'lease.requested',
        1,
        1300,
        JSON.stringify({
          leaseId: 'l_hist',
          owner: { kind: 'case', caseId: 'c_hist' },
          workspaceId: 'ws_1',
          strategy: 'worktree',
        }),
      );

      // Seed stale snapshot that must be purged during migration
      store1.saveSnapshot(asStreamId('case:c_hist'), 5, 1, { id: 'c_hist', legacy: true });

      const store2 = new SqliteEventStore(db, dir);
      store2.initAndMigrate();

      expect(existsSync(join(dir, 'backups'))).toBe(true);
      expect(await store2.listStreams('case:')).toEqual([]);
      expect(await store2.listStreams('plan:')).toEqual([asStreamId('plan:c_hist')]);

      const planEvents = await store2.read(asStreamId('plan:c_hist'), 0);
      expect(planEvents).toHaveLength(6);
      expect(planEvents.map((e) => e.type)).toEqual([
        'plan.created',
        'plan.branch_added',
        'plan.branch_patched',
        'plan.proposal_proposed',
        'plan.meta_updated',
        'plan.closed',
      ]);

      let planState = initialPlanState;
      for (const ev of planEvents) {
        planState = evolvePlan(planState, ev as PlanEventEnvelope);
      }
      expect(planState.id).toBe('c_hist');
      expect(planState.status).toBe('done');
      expect(planState.brief.title).toBe('Legacy Historical Plan (Edited)');
      expect(planState.nodes.find((n) => n.id === 'n_1')?.title).toBe('Branch 1 (Patched)');
      expect(planState.pinned).toBe(true);
      expect(planState.tags).toEqual(['legacy']);
      expect(planEvents[3]?.payload).toEqual({
        proposal: {
          summary: 'Propose next',
          steps: [
            { kind: 'propose_patch_node', planNodeId: 'n_1', title: 'Patched' },
            { kind: 'close_plan', reason: 'done' },
          ],
        },
      });
      expect(planState.timeline.some((t) => t.kind === 'decision' && t.summary === 'Propose next')).toBe(
        true,
      );

      const runEvents = await store2.read(asStreamId('run:assistant_c_hist'), 0);
      expect((runEvents[0]?.payload as { origin?: unknown } | undefined)?.origin).toEqual({
        kind: 'assistant',
        planId: 'c_hist',
        agentId: 'orchestrator',
      });
      expect((runEvents[1]?.payload as { origin?: unknown } | undefined)?.origin).toEqual({
        kind: 'assistant',
        planId: 'c_hist',
      });

      const leaseEvents = await store2.read(asStreamId('lease:l_hist'), 0);
      expect((leaseEvents[0]?.payload as { owner?: unknown } | undefined)?.owner).toEqual({
        kind: 'plan',
        planId: 'c_hist',
      });
      expect(store2.loadSnapshot(asStreamId('case:c_hist'), 1)).toBeNull();

      // Idempotent second run creates no duplicate work or failure
      store2.initAndMigrate();
      expect(await store2.listStreams('plan:')).toEqual([asStreamId('plan:c_hist')]);
    } finally {
      db.close();
    }
  });

  it('[PLAN-B09] reads v1.2.0 sticky canvases without rewriting the file or losing positions', () => {
    const dir = makeTempDir();
    const store = new FsPlanCanvasSidecarStore(dir);
    const id = asPlanId('plan-sticky');
    const path = join(dir, 'plan-canvas-sidecars', `${id}.json`);
    const base = { schemaVersion: 1, strokes: [], workOverrides: { work1: { x: 12, y: 34 } } };
    const raw = JSON.stringify({ ...base, stickies: [{ id: 'sticky-1', text: 'note' }] });
    writeFileSync(path, raw);
    expect(store.read(id)).toEqual({
      ok: true,
      value: { ...base, materials: [], workOverrides: { work1: { position: { x: 12, y: 34 } } } },
    });
    expect(readFileSync(path, 'utf8')).toBe(raw);
    writeFileSync(path, JSON.stringify({ ...base, stickies: [], materials: null }));
    expect(store.read(id).ok).toBe(false);
  });

  it('[PLAN-B09] [PLAN-B23] recovers each plan independently and discards damaged display fields on reopen', () => {
    const dir = makeTempDir();
    const store = new FsPlanCanvasSidecarStore(dir);
    const a = asPlanId('display-a');
    const b = asPlanId('display-b');
    const state = {
      ...createEmptyCanvasSidecar(),
      workOverrides: {
        root: {
          position: { x: -44, y: 90 },
          width: 305,
          height: 160,
          collapsed: true,
          bodyExpanded: false,
          stagesOpen: true,
          stageHistoryOpen: false,
        },
      },
      groups: [
        {
          id: asCanvasGroupId('group'),
          name: '联调',
          anchor: { x: 81, y: -42 },
          members: [
            { nodeId: asPlanNodeId('a'), offset: { x: 0, y: 20 } },
            { nodeId: asPlanNodeId('b'), offset: { x: 31, y: -5 } },
          ],
        },
      ],
      groupOverrides: { group: { collapsed: false } },
      viewport: { x: -1, y: 3, zoom: 1.6 },
    };
    expect(store.write(a, state)).toEqual({ ok: true, value: state });
    writeFileSync(
      join(dir, 'plan-canvas-sidecars', `${b}.json`),
      JSON.stringify({
        ...state,
        revision: 7,
        groups: [{ ...state.groups[0], members: [state.groups[0]?.members[0]] }],
        viewport: { x: 0, y: 0, zoom: 1.61 },
        workOverrides: {
          root: {
            position: { x: 1 },
            width: 0,
            height: 170,
            collapsed: 'true',
            bodyExpanded: true,
            executionMode: 'inherit',
          },
          ['__proto__']: { collapsed: true },
        },
      }),
    );
    const reopened = new FsPlanCanvasSidecarStore(dir);
    expect(reopened.readWithRevision(b)).toEqual({
      ok: true,
      value: {
        revision: 7,
        state: {
          ...createEmptyCanvasSidecar(),
          groups: [],
          groupOverrides: state.groupOverrides,
          workOverrides: { root: { height: 170, bodyExpanded: true } },
        },
      },
    });
    expect(reopened.read(a)).toEqual({ ok: true, value: state });
  });

  it('[PLAN-B24] persists independent card collapse preferences and guards sidecar updates and deletion', () => {
    const dir = makeTempDir();
    const store = new FsPlanCanvasSidecarStore(dir);
    const planId = asPlanId('plan-sidecar-1');

    const emptyRead = store.read(planId);
    expect(emptyRead).toEqual({ ok: true, value: null });

    const sample: PlanCanvasSidecarState = {
      schemaVersion: 1,
      materials: [
        {
          id: 'mat-1',
          x: 80,
          y: 120,
          width: 280,
          height: 160,
          title: 'Pinned turn note',
          createdAtMs: 1700000000000,
          source: {
            kind: 'turn',
            runId: 'run-1' as never,
            turnId: 'turn-1' as never,
            turnIndex: 0,
            snapshotHash: '0123456789abcdef0123456789abcdef',
          },
          snapshot: {
            kind: 'turn',
            userPrompt: 'Prompt',
            assistantText: 'Keep sidecar separate from FlowIR',
            partCount: 1,
            truncated: false,
          },
        },
      ],
      strokes: [
        {
          id: 'stroke-1',
          ownerType: 'global',
          ownerId: null,
          color: '#2563eb',
          points: [
            [10, 20],
            [35, 45],
          ],
        },
      ],
      workOverrides: {
        'node-1': { width: 320, height: 180, collapsed: false, bodyExpanded: true, stagesOpen: true },
        root: { collapsed: true },
      },
      materialOverrides: { 'mat-1': { collapsed: true, bodyExpanded: true } },
    };

    const write1 = store.write(planId, sample);
    expect(write1).toEqual({ ok: true, value: sample });
    expect(store.read(planId)).toEqual({ ok: true, value: sample });

    const updated: PlanCanvasSidecarState = {
      ...sample,
      workOverrides: {
        ...sample.workOverrides,
        'node-1': { ...sample.workOverrides['node-1'], collapsed: true },
      },
    };
    expect(store.write(planId, updated)).toEqual({ ok: true, value: updated });
    expect(store.read(planId)).toEqual({ ok: true, value: updated });
    const expanded = {
      ...updated,
      materialOverrides: { 'mat-1': { collapsed: false, bodyExpanded: true } },
    };
    expect(store.write(planId, expanded)).toEqual({ ok: true, value: expanded });
    expect(new FsPlanCanvasSidecarStore(dir).read(planId)).toEqual({ ok: true, value: expanded });

    const sidecarsDir = join(dir, 'plan-canvas-sidecars');
    expect(readdirSync(sidecarsDir).filter((f) => f.includes('.tmp-'))).toEqual([]);

    // Legacy sidecar JSON containing areas / areaId / area-owned strokes is silently normalized
    const legacyPlanId = asPlanId('plan-sidecar-legacy');
    writeFileSync(
      join(sidecarsDir, `${legacyPlanId}.json`),
      JSON.stringify({
        schemaVersion: 1,
        areas: [
          {
            id: 'area-1',
            title: 'Legacy Area',
            color: 'blue',
            x: 40,
            y: 60,
            width: 420,
            height: 300,
            collapsed: false,
          },
        ],
        materials: [
          {
            id: 'mat-legacy',
            x: 80,
            y: 120,
            width: 280,
            height: 160,
            title: 'Preserved material',
            createdAtMs: 1700000000000,
            source: {
              kind: 'artifact',
              sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
              size: 12,
              mime: 'text/plain',
              snapshotHash: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
            },
            snapshot: {
              kind: 'artifact',
              text: 'hello world!',
              binary: false,
              truncated: false,
            },
          },
        ],
        strokes: [
          {
            id: 'stroke-legacy-area',
            ownerType: 'area',
            ownerId: 'area-1',
            color: '#2563eb',
            points: [
              [10, 20],
              [35, 45],
            ],
          },
          {
            id: 'stroke-legacy-work',
            ownerType: 'work',
            ownerId: 'node-1',
            color: '#16a34a',
            points: [[50, 60]],
          },
        ],
        workOverrides: {
          'node-1': { width: 320, height: 180, collapsed: false, areaId: 'area-1' },
        },
      }),
      'utf8',
    );
    expect(store.read(legacyPlanId)).toEqual({
      ok: true,
      value: {
        schemaVersion: 1,
        materials: [
          {
            id: 'mat-legacy',
            x: 80,
            y: 120,
            width: 280,
            height: 160,
            title: 'Preserved material',
            createdAtMs: 1700000000000,
            source: {
              kind: 'artifact',
              sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
              size: 12,
              mime: 'text/plain',
              snapshotHash: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
            },
            snapshot: {
              kind: 'artifact',
              text: 'hello world!',
              binary: false,
              truncated: false,
            },
          },
        ],
        strokes: [
          {
            id: 'stroke-legacy-area',
            ownerType: 'global',
            ownerId: null,
            color: '#2563eb',
            points: [
              [10, 20],
              [35, 45],
            ],
          },
          {
            id: 'stroke-legacy-work',
            ownerType: 'work',
            ownerId: 'node-1',
            color: '#16a34a',
            points: [[50, 60]],
          },
        ],
        workOverrides: {
          'node-1': { width: 320, height: 180, collapsed: false },
        },
      },
    });

    // Traversal-like planId stays safely inside sidecarsDir
    const traversalId = asPlanId('../escape/attempt');
    expect(store.write(traversalId, sample).ok).toBe(true);
    expect(existsSync(join(dir, 'escape', 'attempt.json'))).toBe(false);
    expect(store.read(traversalId)).toEqual({ ok: true, value: sample });

    // Invalid material node (mismatched source/snapshot kind) is rejected on write
    const invalidMaterialRes = store.write(planId, {
      ...sample,
      materials: [
        {
          ...sample.materials[0]!,
          snapshot: { kind: 'artifact', text: 'mismatch', binary: false, truncated: false },
        },
      ],
    });
    expect(invalidMaterialRes.ok).toBe(false);
    if (!invalidMaterialRes.ok) {
      expect(invalidMaterialRes.error.code).toBe('INVALID_COMMAND_PAYLOAD');
    }

    // Empty planId is rejected
    expect(store.read(asPlanId('')).ok).toBe(false);
    expect(store.write(asPlanId(''), sample).ok).toBe(false);

    // Corrupted JSON file returns STORE_UNAVAILABLE
    writeFileSync(join(sidecarsDir, `${planId}.json`), '{broken-json', 'utf8');
    const corruptRes = store.read(planId);
    expect(corruptRes.ok).toBe(false);
    if (!corruptRes.ok) {
      expect(corruptRes.error.code).toBe('STORE_UNAVAILABLE');
    }

    // Delete removes sidecar and is idempotent
    expect(store.delete(planId)).toEqual({ ok: true, value: undefined });
    expect(store.read(planId)).toEqual({ ok: true, value: null });
    expect(store.delete(planId)).toEqual({ ok: true, value: undefined });
  });

  it('[PLAN-B13] persists, validates, and normalizes annotation regions in FsPlanCanvasSidecarStore without areas collision', () => {
    const dir = makeTempDir();
    const store = new FsPlanCanvasSidecarStore(dir);
    const planId = asPlanId('plan-sidecar-annotations');

    const withAnnotations: PlanCanvasSidecarState = {
      schemaVersion: 1,
      materials: [],
      strokes: [],
      workOverrides: {},
      annotations: [
        {
          id: 'ann-1',
          x: 40,
          y: 80,
          width: 360,
          height: 240,
          color: '#fef08a',
          label: '核心流程说明',
        },
        {
          id: 'ann-2',
          x: 440,
          y: 80,
          width: 220,
          height: 160,
          color: 'rgba(59, 130, 246, 0.14)',
        },
      ],
    };

    expect(store.write(planId, withAnnotations)).toEqual({ ok: true, value: withAnnotations });
    expect(store.read(planId)).toEqual({ ok: true, value: withAnnotations });

    // Invalid annotation region (non-positive dimension or empty color) is rejected on write
    const badSizeRes = store.write(planId, {
      ...withAnnotations,
      annotations: [{ id: 'ann-bad', x: 0, y: 0, width: 0, height: 100, color: '#fff' }],
    });
    expect(badSizeRes.ok).toBe(false);
    if (!badSizeRes.ok) expect(badSizeRes.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    const badColorRes = store.write(planId, {
      ...withAnnotations,
      annotations: [{ id: 'ann-bad-color', x: 0, y: 0, width: 100, height: 100, color: '   ' }],
    });
    expect(badColorRes.ok).toBe(false);
    if (!badColorRes.ok) expect(badColorRes.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    // Mixed snapshot containing both deprecated areas and new annotations strips areas & keeps valid annotations
    const sidecarsDir = join(dir, 'plan-canvas-sidecars');
    const mixedPlanId = asPlanId('plan-sidecar-mixed-ann');
    writeFileSync(
      join(sidecarsDir, `${mixedPlanId}.json`),
      JSON.stringify({
        schemaVersion: 1,
        areas: [{ id: 'old-area', title: 'Old', color: 'red', x: 0, y: 0, width: 100, height: 100 }],
        materials: [],
        strokes: [],
        workOverrides: {},
        annotations: [
          {
            id: 'ann-valid',
            x: 10,
            y: 20,
            width: 200,
            height: 150,
            color: '#dcfce7',
            extraIgnoredField: 'strip-me',
          },
          {
            id: 'ann-corrupt-filtered',
            x: 0,
            y: 0,
            width: -5,
            height: 100,
            color: '#fff',
          },
        ],
      }),
      'utf8',
    );
    expect(store.read(mixedPlanId)).toEqual({
      ok: true,
      value: {
        schemaVersion: 1,
        materials: [],
        strokes: [],
        workOverrides: {},
        annotations: [
          {
            id: 'ann-valid',
            x: 10,
            y: 20,
            width: 200,
            height: 150,
            color: '#dcfce7',
          },
        ],
      },
    });

    // Non-array annotations field on disk is treated as corrupted snapshot
    writeFileSync(
      join(sidecarsDir, `${mixedPlanId}.json`),
      JSON.stringify({
        schemaVersion: 1,
        materials: [],
        strokes: [],
        workOverrides: {},
        annotations: 'not-an-array',
      }),
      'utf8',
    );
    const nonArrayRes = store.read(mixedPlanId);
    expect(nonArrayRes.ok).toBe(false);
    if (!nonArrayRes.ok) expect(nonArrayRes.error.code).toBe('STORE_UNAVAILABLE');
  });

  it('[PLAN-A07] commits material batches atomically with revision checks, idempotent receipts, and receipt preservation across writeChecked', () => {
    const dir = makeTempDir();
    const store = new FsPlanCanvasSidecarStore(dir);
    const planId = asPlanId('plan-mat-atomic');

    const initRev = store.readWithRevision(planId);
    expect(initRev.ok).toBe(true);
    if (!initRev.ok) return;
    expect(initRev.value.revision).toBe(0);
    expect(initRev.value.state.materials).toEqual([]);

    const batchId = asMaterialBatchId('mb_1');
    const draftId1 = asMaterialDraftId('md_1');
    const draftId2 = asMaterialDraftId('md_2');
    const srcNode = asPlanNodeId('node_src');

    // Revision conflict rejected before modifying sidecar
    const conflictCommit = store.commitMaterialBatch({
      planId,
      batchId,
      expectedRevision: 99,
      requestDigestInput: 'digest-v1',
      sourceRefs: { nodeIds: [srcNode], materialIds: ['mat_src_0'] },
      createdAtMs: 1000,
      items: [
        {
          draftId: draftId1,
          materialId: 'mat_mb_1_md_1',
          title: '拆分一',
          text: '# 拆分一\n内容',
          rect: { x: 400, y: 100, width: 280, height: 180 },
        },
      ],
    });
    expect(conflictCommit.ok).toBe(false);
    if (!conflictCommit.ok) expect(conflictCommit.error.code).toBe('INVALID_STATE_TRANSITION');

    // Atomic commit succeeds and increments revision
    const commit1 = store.commitMaterialBatch({
      planId,
      batchId,
      expectedRevision: 0,
      requestDigestInput: 'digest-v1',
      sourceRefs: { nodeIds: [srcNode], materialIds: ['mat_src_0'] },
      createdAtMs: 1000,
      items: [
        {
          draftId: draftId1,
          materialId: 'mat_mb_1_md_1',
          title: '拆分一',
          text: '# 拆分一\n内容',
          rect: { x: 400, y: 100, width: 280, height: 180 },
        },
        {
          draftId: draftId2,
          materialId: 'mat_mb_1_md_2',
          title: '拆分二',
          text: '# 拆分二\n内容',
          rect: { x: 400, y: 310, width: 280, height: 180 },
        },
      ],
    });
    expect(commit1).toEqual({
      ok: true,
      value: {
        materialIds: ['mat_mb_1_md_1', 'mat_mb_1_md_2'],
        revision: 1,
        alreadyCommitted: false,
      },
    });

    // Public read() strips internal revision & materialBatchReceipts
    const pubRead = store.read(planId);
    expect(pubRead.ok).toBe(true);
    if (pubRead.ok && pubRead.value) {
      expect('revision' in pubRead.value).toBe(false);
      expect('materialBatchReceipts' in pubRead.value).toBe(false);
      expect(pubRead.value.materials).toHaveLength(2);
      expect(pubRead.value.materials[0]?.source).toEqual({
        kind: 'text',
        snapshotHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        planNodeId: srcNode,
        sourceRefs: { nodeIds: [srcNode], materialIds: ['mat_src_0'] },
      });
    }

    // Stale writeChecked is rejected with INVALID_STATE_TRANSITION
    const stalePut = store.writeChecked(
      planId,
      { schemaVersion: 1, materials: [], strokes: [], workOverrides: {} },
      0,
    );
    expect(stalePut.ok).toBe(false);
    if (!stalePut.ok) expect(stalePut.error.code).toBe('INVALID_STATE_TRANSITION');

    // Unversioned writeChecked when currentRevision > 0 is also rejected to prevent silent overwrite
    const unversionedPut = store.writeChecked(planId, {
      schemaVersion: 1,
      materials: [],
      strokes: [],
      workOverrides: {},
    });
    expect(unversionedPut.ok).toBe(false);
    if (!unversionedPut.ok) expect(unversionedPut.error.code).toBe('INVALID_STATE_TRANSITION');

    // User deletes one created material via fresh writeChecked(rev=1) -> receipt MUST still be preserved!
    const afterDelete = store.writeChecked(
      planId,
      {
        schemaVersion: 1,
        materials: pubRead.ok && pubRead.value ? [pubRead.value.materials[0]!] : [],
        strokes: [],
        workOverrides: {},
      },
      1,
    );
    expect(afterDelete.ok).toBe(true);
    if (afterDelete.ok) expect(afterDelete.value.revision).toBe(2);

    // Idempotent retry of same batchId + digest returns alreadyCommitted=true without recreating deleted material!
    const retrySame = store.commitMaterialBatch({
      planId,
      batchId,
      expectedRevision: 0,
      requestDigestInput: 'digest-v1',
      sourceRefs: { nodeIds: [srcNode], materialIds: ['mat_src_0'] },
      createdAtMs: 1000,
      items: [
        {
          draftId: draftId1,
          materialId: 'mat_mb_1_md_1',
          title: '拆分一',
          text: '# 拆分一\n内容',
          rect: { x: 400, y: 100, width: 280, height: 180 },
        },
        {
          draftId: draftId2,
          materialId: 'mat_mb_1_md_2',
          title: '拆分二',
          text: '# 拆分二\n内容',
          rect: { x: 400, y: 310, width: 280, height: 180 },
        },
      ],
    });
    expect(retrySame).toEqual({
      ok: true,
      value: {
        materialIds: ['mat_mb_1_md_1', 'mat_mb_1_md_2'],
        revision: 2,
        alreadyCommitted: true,
      },
    });
    expect(store.read(planId)).toEqual({
      ok: true,
      value: expect.objectContaining({
        materials: [expect.objectContaining({ id: 'mat_mb_1_md_1' })],
      }),
    });
    expect(store.isMatchingConfirmReceipt(planId, batchId, 'digest-v1')).toBe(true);
    expect(store.isMatchingConfirmReceipt(planId, batchId, 'digest-different')).toBe(false);

    // Different digest for same batchId fails
    const retryConflict = store.commitMaterialBatch({
      planId,
      batchId,
      expectedRevision: 2,
      requestDigestInput: 'digest-different',
      sourceRefs: { nodeIds: [srcNode], materialIds: ['mat_src_0'] },
      createdAtMs: 1000,
      items: [
        {
          draftId: draftId1,
          materialId: 'mat_mb_1_md_1',
          title: '篡改标题',
          text: '# 拆分一\n内容',
          rect: { x: 400, y: 100, width: 280, height: 180 },
        },
      ],
    });
    expect(retryConflict.ok).toBe(false);
    if (!retryConflict.ok) expect(retryConflict.error.code).toBe('INVALID_STATE_TRANSITION');
  });
});

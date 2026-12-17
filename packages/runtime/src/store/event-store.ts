import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventStore } from '@nan-studio/engine';
import type { AnyEnvelope, EventId, StreamId, Upcaster, WorkEvent } from '@nan-studio/protocol';
import { applyUpcasters, asEventId, asStreamId, parseStreamId } from '@nan-studio/protocol';
import type { SqliteDb } from '../sqlite/driver.js';

export interface InlineProjection {
  readonly name: string;
  readonly version: number;
  apply(db: SqliteDb, event: AnyEnvelope): void;
  reset(db: SqliteDb): void;
}

export const workIndexProjection: InlineProjection = {
  name: 'work_index',
  version: 1,
  reset(db) {
    db.exec('DELETE FROM work_index;');
  },
  apply(db, env) {
    const parsed = parseStreamId(env.streamId);
    if (parsed?.kind !== 'work') return;
    const workId = parsed.id;
    const ev = { type: env.type, payload: env.payload } as WorkEvent;

    if (ev.type === 'work.created') {
      db.prepare(
        'INSERT OR REPLACE INTO work_index (work_id, title, status, active_node_names, last_seq, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(workId, ev.payload.title, 'draft', '[]', env.seq, env.occurredAtMs, env.occurredAtMs);
      return;
    }

    let status: string | null = null;
    if (ev.type === 'work.started') status = 'running';
    else if (ev.type === 'node.awaiting') status = 'awaiting_approval';
    else if (ev.type === 'node.failed') status = 'failed';
    else if (ev.type === 'node.started' || ev.type === 'node.resumed' || ev.type === 'node.queued')
      status = 'running';
    else if (ev.type === 'work.completed') status = 'completed';
    else if (ev.type === 'work.cancelled') status = 'cancelled';

    if (status !== null) {
      db.prepare('UPDATE work_index SET status = ?, last_seq = ?, updated_at = ? WHERE work_id = ?').run(
        status,
        env.seq,
        env.occurredAtMs,
        workId,
      );
    } else {
      db.prepare('UPDATE work_index SET last_seq = ?, updated_at = ? WHERE work_id = ?').run(
        env.seq,
        env.occurredAtMs,
        workId,
      );
    }
  },
};

export interface MigrationScript {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const INITIAL_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  global_pos  INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_id   TEXT    NOT NULL,
  seq         INTEGER NOT NULL,
  event_id    TEXT    NOT NULL UNIQUE,
  type        TEXT    NOT NULL,
  schema_v    INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL,
  payload     TEXT    NOT NULL,
  UNIQUE (stream_id, seq)
);
CREATE TABLE IF NOT EXISTS streams (
  stream_id  TEXT PRIMARY KEY,
  kind       TEXT    NOT NULL,
  last_seq   INTEGER NOT NULL,
  terminal   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS streams_live ON streams (kind) WHERE terminal = 0;
CREATE TABLE IF NOT EXISTS snapshots (
  stream_id TEXT    NOT NULL,
  seq       INTEGER NOT NULL,
  state_v   INTEGER NOT NULL,
  state     TEXT    NOT NULL,
  PRIMARY KEY (stream_id, seq)
);
CREATE TABLE IF NOT EXISTS work_index (
  work_id           TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  status            TEXT NOT NULL,
  active_node_names TEXT,
  last_seq          INTEGER NOT NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS work_index_status ON work_index (status, updated_at DESC);
CREATE TABLE IF NOT EXISTS turn_logs (
  turn_id     TEXT PRIMARY KEY,
  run_id      TEXT,
  path        TEXT    NOT NULL,
  frame_count INTEGER NOT NULL,
  byte_size   INTEGER NOT NULL,
  closed_at   INTEGER
);
CREATE TABLE IF NOT EXISTS turn_log_index (
  turn_id  TEXT    NOT NULL,
  offset   INTEGER NOT NULL,
  byte_pos INTEGER NOT NULL,
  PRIMARY KEY (turn_id, offset)
);
CREATE TABLE IF NOT EXISTS processes (
  turn_id       TEXT PRIMARY KEY,
  run_id        TEXT,
  pid           INTEGER NOT NULL,
  proc_start_at INTEGER NOT NULL,
  command       TEXT    NOT NULL,
  registered_at INTEGER NOT NULL
);
`;

export const DEFAULT_MIGRATIONS: readonly MigrationScript[] = [
  { version: 1, name: '0001_initial', sql: INITIAL_SQL },
];

const TERMINAL_EVENT_TYPES = new Set([
  'work.completed',
  'work.cancelled',
  'run.closed',
  'lease.released',
  'lease.mount_failed',
  'case.closed',
]);

export class SqliteEventStore implements EventStore {
  constructor(
    private readonly db: SqliteDb,
    private readonly runtimeDir: string,
    private readonly projections: readonly InlineProjection[] = [workIndexProjection],
    private readonly upcasters: readonly Upcaster[] = [],
    private readonly currentEventSchemaV = 1,
  ) {}

  initAndMigrate(migrations: readonly MigrationScript[] = DEFAULT_MIGRATIONS): void {
    const hasMeta = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
      .get<{ readonly name: string }>();

    let dbVersion = 0;
    if (hasMeta) {
      const row = this.db
        .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
        .get<{ readonly value: string }>();
      dbVersion = row ? Number(row.value) : 0;
    }

    const latestVersion = migrations[migrations.length - 1]?.version ?? 1;
    if (dbVersion > latestVersion) {
      throw new Error(`Database schema_version (${dbVersion}) is newer than supported (${latestVersion})`);
    }

    const pending = migrations.filter((m) => m.version > dbVersion);
    if (pending.length > 0) {
      if (dbVersion > 0) {
        const backupPath = this.createBackup();
        try {
          this.runMigrationBatch(pending);
        } catch (cause) {
          throw new Error(
            `DB migration failed (backup at ${backupPath}): ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
      } else {
        this.runMigrationBatch(pending);
      }
    }

    this.ensureProjections();
  }

  private runMigrationBatch(scripts: readonly MigrationScript[]): void {
    this.db.transaction(() => {
      for (const s of scripts) {
        this.db.exec(s.sql);
        this.db
          .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)")
          .run(String(s.version));
      }
    });
  }

  createBackup(explicitPath?: string): string {
    const backupsDir = join(this.runtimeDir, 'backups');
    mkdirSync(backupsDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = explicitPath ?? join(backupsDir, `studio-${ts}.db`);
    mkdirSync(join(dest, '..'), { recursive: true });
    const escaped = dest.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}';`);
    return dest;
  }

  private ensureProjections(): void {
    for (const proj of this.projections) {
      const metaKey = `projection_v:${proj.name}`;
      const row = this.db
        .prepare('SELECT value FROM meta WHERE key = ?')
        .get<{ readonly value: string }>(metaKey);
      const curV = row ? Number(row.value) : 0;
      if (curV !== proj.version) {
        this.rebuildProjection(proj);
      }
    }
  }

  rebuildAllProjections(): void {
    for (const proj of this.projections) {
      this.rebuildProjection(proj);
    }
  }

  private rebuildProjection(proj: InlineProjection): void {
    this.db.transaction(() => {
      proj.reset(this.db);
      const rows = this.db
        .prepare(
          'SELECT stream_id, seq, event_id, type, schema_v, occurred_at, payload FROM events ORDER BY global_pos ASC',
        )
        .all<{
          readonly stream_id: string;
          readonly seq: number;
          readonly event_id: string;
          readonly type: string;
          readonly schema_v: number;
          readonly occurred_at: number;
          readonly payload: string;
        }>();
      for (const r of rows) {
        const env = this.rowToEnvelope(r);
        proj.apply(this.db, env);
      }
      this.db
        .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
        .run(`projection_v:${proj.name}`, String(proj.version));
    });
  }

  async append(streamId: StreamId, expectedSeq: number, events: readonly AnyEnvelope[]): Promise<void> {
    if (events.length === 0) return;
    const parsed = parseStreamId(streamId);
    const kind = parsed?.kind ?? 'work';

    this.db.transaction(() => {
      const streamRow = this.db
        .prepare('SELECT last_seq FROM streams WHERE stream_id = ?')
        .get<{ readonly last_seq: number }>(streamId);

      if (!streamRow) {
        if (expectedSeq !== 0) {
          throw new Error(`Conflict: stream ${streamId} missing, expectedSeq=${expectedSeq}`);
        }
        const first = events[0]!;
        this.db
          .prepare(
            'INSERT INTO streams (stream_id, kind, last_seq, terminal, created_at, updated_at) VALUES (?, ?, 0, 0, ?, ?)',
          )
          .run(streamId, kind, first.occurredAtMs, first.occurredAtMs);
      } else if (streamRow.last_seq !== expectedSeq) {
        throw new Error(
          `Conflict: stream ${streamId} expectedSeq=${expectedSeq}, actual=${streamRow.last_seq}`,
        );
      }

      const insertStmt = this.db.prepare(
        'INSERT INTO events (stream_id, seq, event_id, type, schema_v, occurred_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      let isTerminal = 0;
      let lastSeq = expectedSeq;
      let updatedAt = events[0]!.occurredAtMs;

      for (const env of events) {
        if (env.seq !== lastSeq + 1) {
          throw new Error(`Contiguous seq violation on ${streamId}: ${lastSeq} -> ${env.seq}`);
        }
        lastSeq = env.seq;
        updatedAt = env.occurredAtMs;
        if (TERMINAL_EVENT_TYPES.has(env.type)) isTerminal = 1;
        insertStmt.run(
          streamId,
          env.seq,
          env.eventId,
          env.type,
          env.schemaV ?? this.currentEventSchemaV,
          env.occurredAtMs,
          JSON.stringify(env.payload),
        );
        for (const proj of this.projections) {
          proj.apply(this.db, env);
        }
      }

      this.db
        .prepare(
          'UPDATE streams SET last_seq = ?, updated_at = ?, terminal = MAX(terminal, ?) WHERE stream_id = ?',
        )
        .run(lastSeq, updatedAt, isTerminal, streamId);
    });
  }

  async read(streamId: StreamId, afterSeq: number): Promise<readonly AnyEnvelope[]> {
    const rows = this.db
      .prepare(
        'SELECT stream_id, seq, event_id, type, schema_v, occurred_at, payload FROM events WHERE stream_id = ? AND seq > ? ORDER BY seq ASC',
      )
      .all<{
        readonly stream_id: string;
        readonly seq: number;
        readonly event_id: string;
        readonly type: string;
        readonly schema_v: number;
        readonly occurred_at: number;
        readonly payload: string;
      }>(streamId, afterSeq);
    return rows.map((r) => this.rowToEnvelope(r));
  }

  async readGlobal(afterGlobalPos: number, limit: number) {
    const rows = this.db
      .prepare(
        'SELECT global_pos, stream_id, seq, event_id, type, schema_v, occurred_at, payload FROM events WHERE global_pos > ? ORDER BY global_pos ASC LIMIT ?',
      )
      .all<{
        readonly global_pos: number;
        readonly stream_id: string;
        readonly seq: number;
        readonly event_id: string;
        readonly type: string;
        readonly schema_v: number;
        readonly occurred_at: number;
        readonly payload: string;
      }>(afterGlobalPos, limit);
    return rows.map((r) => ({
      globalPos: r.global_pos,
      envelope: this.rowToEnvelope(r),
    }));
  }

  getLatestGlobalPos(): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(global_pos), 0) AS pos FROM events')
      .get<{ readonly pos: number }>();
    return row?.pos ?? 0;
  }

  async listStreams(prefix: string): Promise<readonly StreamId[]> {
    const rows = this.db
      .prepare('SELECT stream_id FROM streams WHERE stream_id LIKE ? ORDER BY created_at ASC')
      .all<{ readonly stream_id: string }>(`${prefix}%`);
    return rows.map((r) => asStreamId(r.stream_id));
  }

  async deleteStream(streamId: StreamId): Promise<void> {
    const parsed = parseStreamId(streamId);
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM events WHERE stream_id = ?').run(streamId);
      this.db.prepare('DELETE FROM snapshots WHERE stream_id = ?').run(streamId);
      this.db.prepare('DELETE FROM streams WHERE stream_id = ?').run(streamId);
      if (parsed?.kind === 'work') {
        this.db.prepare('DELETE FROM work_index WHERE work_id = ?').run(parsed.id);
      } else if (parsed?.kind === 'run') {
        this.db
          .prepare(
            'DELETE FROM turn_log_index WHERE turn_id IN (SELECT turn_id FROM turn_logs WHERE run_id = ?)',
          )
          .run(parsed.id);
        this.db.prepare('DELETE FROM turn_logs WHERE run_id = ?').run(parsed.id);
        this.db.prepare('DELETE FROM processes WHERE run_id = ?').run(parsed.id);
      }
    });
  }

  saveSnapshot(streamId: StreamId, seq: number, stateV: number, state: unknown): void {
    try {
      this.db
        .prepare('INSERT OR REPLACE INTO snapshots (stream_id, seq, state_v, state) VALUES (?, ?, ?, ?)')
        .run(streamId, seq, stateV, JSON.stringify(state));
    } catch {
      // Async post-commit snapshots are best-effort
    }
  }

  loadSnapshot<T>(
    streamId: StreamId,
    expectedStateV: number,
  ): { readonly seq: number; readonly state: T } | null {
    const row = this.db
      .prepare('SELECT seq, state_v, state FROM snapshots WHERE stream_id = ? ORDER BY seq DESC LIMIT 1')
      .get<{ readonly seq: number; readonly state_v: number; readonly state: string }>(streamId);
    if (!row) return null;
    if (row.state_v !== expectedStateV) {
      this.db.prepare('DELETE FROM snapshots WHERE stream_id = ?').run(streamId);
      return null;
    }
    return { seq: row.seq, state: JSON.parse(row.state) as T };
  }

  exportWorkBundle(
    workId: string,
    outDir: string,
  ): { readonly eventCount: number; readonly outFile: string } {
    mkdirSync(outDir, { recursive: true });
    const streamId = `work:${workId}`;
    const events = this.db.prepare('SELECT * FROM events WHERE stream_id = ? ORDER BY seq ASC').all(streamId);
    const outFile = join(outDir, `${workId}-export.json`);
    writeFileSync(outFile, JSON.stringify({ workId, exportedAt: new Date().toISOString(), events }, null, 2));
    return { eventCount: events.length, outFile };
  }

  private rowToEnvelope(r: {
    readonly stream_id: string;
    readonly seq: number;
    readonly event_id: string;
    readonly type: string;
    readonly schema_v: number;
    readonly occurred_at: number;
    readonly payload: string;
  }): AnyEnvelope {
    const rawPayload = JSON.parse(r.payload) as unknown;
    const upcasted = applyUpcasters(r.type, r.schema_v, rawPayload, this.upcasters);
    return {
      streamId: asStreamId(r.stream_id),
      seq: r.seq,
      eventId: asEventId(r.event_id) as EventId,
      occurredAtMs: r.occurred_at,
      schemaV: upcasted.schemaV,
      type: r.type,
      payload: upcasted.payload,
    };
  }
}

export function restoreDatabaseBackup(backupPath: string, targetDbPath: string): void {
  if (!existsSync(backupPath)) {
    throw new Error(`Backup file not found: ${backupPath}`);
  }
  copyFileSync(backupPath, targetDbPath);
}

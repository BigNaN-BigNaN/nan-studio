import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CommandReceipt, EventStore } from '@nan-studio/engine';
import type { AnyEnvelope, DispatchAck, EventId, StreamId, Upcaster, WorkEvent } from '@nan-studio/protocol';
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
  {
    version: 2,
    name: '0002_command_receipts',
    sql: `CREATE TABLE command_receipts (
    receipt_key TEXT PRIMARY KEY, digest TEXT NOT NULL, stream_id TEXT NOT NULL,
    from_seq INTEGER NOT NULL, to_seq INTEGER NOT NULL, aliases TEXT, waiting INTEGER NOT NULL DEFAULT 0
  );`,
  },
];

const TERMINAL_EVENT_TYPES = new Set([
  'work.completed',
  'work.cancelled',
  'run.closed',
  'lease.released',
  'lease.mount_failed',
  'plan.closed',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function renameKeyIfMissing(obj: Record<string, unknown>, fromKey: string, toKey: string): boolean {
  if (!(fromKey in obj)) return false;
  if (!(toKey in obj)) {
    obj[toKey] = obj[fromKey];
  }
  delete obj[fromKey];
  return true;
}

function normalizeLegacyProposalStep(step: unknown): unknown {
  if (!isPlainRecord(step)) return step;
  const copy: Record<string, unknown> = { ...step };
  let changed = false;
  if (copy['kind'] === 'close_case') {
    copy['kind'] = 'close_plan';
    changed = true;
  }
  if (renameKeyIfMissing(copy, 'caseNodeId', 'planNodeId')) {
    changed = true;
  }
  return changed ? copy : step;
}

function normalizeLegacyCaseEvent(
  type: string,
  payload: unknown,
): { readonly type: string; readonly payload: unknown; readonly changed: boolean } {
  if (type.startsWith('case.')) {
    const nextType =
      type === 'case.plan_proposed' ? 'plan.proposal_proposed' : `plan.${type.slice('case.'.length)}`;
    if (!isPlainRecord(payload)) {
      return { type: nextType, payload, changed: true };
    }
    const copy: Record<string, unknown> = { ...payload };
    renameKeyIfMissing(copy, 'caseId', 'planId');
    renameKeyIfMissing(copy, 'caseNodeId', 'planNodeId');
    renameKeyIfMissing(copy, 'caseNodeIds', 'planNodeIds');
    if (type === 'case.plan_proposed' && 'plan' in copy) {
      const rawPlan = copy['plan'];
      if (isPlainRecord(rawPlan) && Array.isArray(rawPlan['steps'])) {
        copy['proposal'] = {
          ...rawPlan,
          steps: rawPlan['steps'].map(normalizeLegacyProposalStep),
        };
      } else if (!('proposal' in copy)) {
        copy['proposal'] = rawPlan;
      }
      delete copy['plan'];
    }
    return { type: nextType, payload: copy, changed: true };
  }

  if ((type === 'run.opened' || type === 'turn.started') && isPlainRecord(payload)) {
    const origin = payload['origin'];
    if (isPlainRecord(origin) && origin['kind'] === 'assistant' && 'caseId' in origin) {
      const nextOrigin: Record<string, unknown> = { ...origin };
      renameKeyIfMissing(nextOrigin, 'caseId', 'planId');
      return { type, payload: { ...payload, origin: nextOrigin }, changed: true };
    }
  }

  if (type === 'lease.requested' && isPlainRecord(payload)) {
    const owner = payload['owner'];
    if (isPlainRecord(owner) && owner['kind'] === 'case') {
      const nextOwner: Record<string, unknown> = { ...owner, kind: 'plan' };
      renameKeyIfMissing(nextOwner, 'caseId', 'planId');
      return { type, payload: { ...payload, owner: nextOwner }, changed: true };
    }
  }

  return { type, payload, changed: false };
}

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

    this.migrateLegacyCaseStreams();
    this.ensureProjections();
  }

  private migrateLegacyCaseStreams(): void {
    const hasStreams = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'streams'")
      .get<{ readonly name: string }>();
    if (!hasStreams) return;

    const legacyStreamRow = this.db
      .prepare("SELECT 1 AS found FROM streams WHERE stream_id LIKE 'case:%' OR kind = 'case' LIMIT 1")
      .get<{ readonly found: number }>();
    const legacyEventRow = this.db
      .prepare(
        `SELECT 1 AS found FROM events
         WHERE stream_id LIKE 'case:%'
            OR type LIKE 'case.%'
            OR ((type = 'run.opened' OR type = 'turn.started') AND payload LIKE '%"caseId"%')
            OR (type = 'lease.requested' AND (payload LIKE '%"kind":"case"%' OR payload LIKE '%"kind": "case"%'))
         LIMIT 1`,
      )
      .get<{ readonly found: number }>();

    if (!legacyStreamRow && !legacyEventRow) return;

    this.createBackup();

    this.db.transaction(() => {
      const streamRows = this.db
        .prepare("SELECT stream_id, kind FROM streams WHERE stream_id LIKE 'case:%' OR kind = 'case'")
        .all<{ readonly stream_id: string; readonly kind: string }>();

      const streamIdMap = new Map<string, string>();
      const touchedStreams = new Set<string>();

      const checkStreamExists = this.db.prepare('SELECT 1 AS found FROM streams WHERE stream_id = ?');
      const updateStreamStmt = this.db.prepare(
        "UPDATE streams SET stream_id = ?, kind = 'plan' WHERE stream_id = ?",
      );
      const updateStreamKindStmt = this.db.prepare("UPDATE streams SET kind = 'plan' WHERE stream_id = ?");

      for (const row of streamRows) {
        if (row.stream_id.startsWith('case:')) {
          const targetId = `plan:${row.stream_id.slice('case:'.length)}`;
          const exists = checkStreamExists.get<{ readonly found: number }>(targetId);
          if (!exists) {
            updateStreamStmt.run(targetId, row.stream_id);
            streamIdMap.set(row.stream_id, targetId);
            touchedStreams.add(row.stream_id);
            touchedStreams.add(targetId);
          } else if (row.kind === 'case') {
            updateStreamKindStmt.run(row.stream_id);
            touchedStreams.add(row.stream_id);
          }
        } else if (row.kind === 'case') {
          updateStreamKindStmt.run(row.stream_id);
          touchedStreams.add(row.stream_id);
        }
      }

      const eventRows = this.db
        .prepare(
          `SELECT global_pos, stream_id, type, payload FROM events
           WHERE stream_id LIKE 'case:%'
              OR type LIKE 'case.%'
              OR ((type = 'run.opened' OR type = 'turn.started') AND payload LIKE '%"caseId"%')
              OR (type = 'lease.requested' AND (payload LIKE '%"kind":"case"%' OR payload LIKE '%"kind": "case"%'))
           ORDER BY global_pos ASC`,
        )
        .all<{
          readonly global_pos: number;
          readonly stream_id: string;
          readonly type: string;
          readonly payload: string;
        }>();

      const updateEventStmt = this.db.prepare(
        'UPDATE events SET stream_id = ?, type = ?, payload = ? WHERE global_pos = ?',
      );

      for (const row of eventRows) {
        let nextStreamId = streamIdMap.get(row.stream_id) ?? row.stream_id;
        if (nextStreamId === row.stream_id && row.stream_id.startsWith('case:')) {
          const candidate = `plan:${row.stream_id.slice('case:'.length)}`;
          if (!checkStreamExists.get<{ readonly found: number }>(candidate)) {
            nextStreamId = candidate;
          }
        }

        let parsedPayload: unknown;
        try {
          parsedPayload = JSON.parse(row.payload);
        } catch {
          parsedPayload = row.payload;
        }
        const normalized = normalizeLegacyCaseEvent(row.type, parsedPayload);
        const nextPayload = normalized.changed ? JSON.stringify(normalized.payload) : row.payload;

        if (nextStreamId !== row.stream_id || normalized.type !== row.type || nextPayload !== row.payload) {
          updateEventStmt.run(nextStreamId, normalized.type, nextPayload, row.global_pos);
          touchedStreams.add(row.stream_id);
          touchedStreams.add(nextStreamId);
        }
      }

      this.db.prepare("DELETE FROM snapshots WHERE stream_id LIKE 'case:%'").run();
      const deleteSnapshotStmt = this.db.prepare('DELETE FROM snapshots WHERE stream_id = ?');
      for (const sid of touchedStreams) {
        deleteSnapshotStmt.run(sid);
      }
    });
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

  getReceipt(key: string) {
    const row = this.db
      .prepare(
        'SELECT digest, stream_id AS streamId, from_seq AS fromSeq, to_seq AS toSeq, aliases, waiting FROM command_receipts WHERE receipt_key = ?',
      )
      .get<DispatchAck & { digest: string; aliases: string | null; waiting: number }>(key);
    if (!row) return undefined;
    return { ...row, aliases: row.aliases ? (JSON.parse(row.aliases) as (string | null)[]) : [] };
  }

  landingSettled(key: string) {
    this.db.prepare('UPDATE command_receipts SET waiting = 0 WHERE receipt_key = ?').run(key);
  }

  async append(
    streamId: StreamId,
    expectedSeq: number,
    events: readonly AnyEnvelope[],
    receipt?: CommandReceipt,
  ): Promise<void> {
    if (!events.length && !receipt) return;
    const parsed = parseStreamId(streamId);
    const kind = parsed?.kind ?? 'work';

    this.db.transaction(() => {
      if (receipt)
        this.db
          .prepare(
            'INSERT INTO command_receipts (receipt_key, digest, stream_id, from_seq, to_seq, aliases, waiting) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            receipt.key,
            receipt.digest,
            streamId,
            expectedSeq + 1,
            expectedSeq + events.length,
            receipt.aliases ? JSON.stringify(receipt.aliases) : null,
            receipt.waitsForLanding ? 1 : 0,
          );
      if (!events.length) return;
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

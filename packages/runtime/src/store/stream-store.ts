import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { StreamStore } from '@nan-studio/engine';
import type { LogRef, RunId, StreamFrame, TurnId } from '@nan-studio/protocol';
import type { SqliteDb } from '../sqlite/driver.js';

interface StreamLine {
  readonly o: number;
  readonly t: number;
  readonly k: StreamFrame['kind'];
  readonly d: string;
}

export class JsonlStreamStore implements StreamStore {
  private readonly activeRunByTurn = new Map<TurnId, RunId | null>();

  constructor(
    private readonly runtimeDir: string,
    private readonly db: SqliteDb,
  ) {}

  registerTurnRun(turnId: TurnId, runId: RunId | null): void {
    this.activeRunByTurn.set(turnId, runId);
  }

  private resolveTurnRelPath(turnId: TurnId, runId: RunId | null): string {
    const existing = this.db
      .prepare('SELECT path FROM turn_logs WHERE turn_id = ?')
      .get<{ readonly path: string }>(turnId);
    if (existing) return existing.path;

    const now = new Date();
    const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const rFolder = runId ?? '_direct';
    const rel = `logs/${ym}/${rFolder}/${turnId}.jsonl`;
    this.db
      .prepare(
        'INSERT OR IGNORE INTO turn_logs (turn_id, run_id, path, frame_count, byte_size, closed_at) VALUES (?, ?, ?, 0, 0, NULL)',
      )
      .run(turnId, runId, rel);
    return rel;
  }

  async append(turnId: TurnId, frames: readonly StreamFrame[]): Promise<void> {
    if (frames.length === 0) return;
    const runId = this.activeRunByTurn.get(turnId) ?? null;
    const rel = this.resolveTurnRelPath(turnId, runId);
    const abs = join(this.runtimeDir, rel);
    mkdirSync(dirname(abs), { recursive: true });

    const fd = openSync(abs, 'a');
    let bytePos = fstatSync(fd).size;
    const indexEntries: { offset: number; bytePos: number }[] = [];
    let chunk = '';

    for (const f of frames) {
      if (f.offset % 256 === 0) {
        indexEntries.push({ offset: f.offset, bytePos });
      }
      const line = `${JSON.stringify({ o: f.offset, t: f.atMs, k: f.kind, d: f.data } satisfies StreamLine)}\n`;
      const bytes = Buffer.byteLength(line, 'utf8');
      chunk += line;
      bytePos += bytes;
    }

    try {
      writeSync(fd, chunk, null, 'utf8');
    } finally {
      closeSync(fd);
    }

    this.db.transaction(() => {
      this.db
        .prepare('UPDATE turn_logs SET frame_count = frame_count + ?, byte_size = ? WHERE turn_id = ?')
        .run(frames.length, bytePos, turnId);
      const idxStmt = this.db.prepare(
        'INSERT OR REPLACE INTO turn_log_index (turn_id, offset, byte_pos) VALUES (?, ?, ?)',
      );
      for (const idx of indexEntries) {
        idxStmt.run(turnId, idx.offset, idx.bytePos);
      }
    });
  }

  async read(turnId: TurnId, fromOffset: number): Promise<readonly StreamFrame[]> {
    const row = this.db
      .prepare('SELECT path FROM turn_logs WHERE turn_id = ?')
      .get<{ readonly path: string }>(turnId);
    if (!row) return [];
    const abs = join(this.runtimeDir, row.path);
    if (!existsSync(abs)) return [];

    const nearest = this.db
      .prepare(
        'SELECT offset, byte_pos FROM turn_log_index WHERE turn_id = ? AND offset <= ? ORDER BY offset DESC LIMIT 1',
      )
      .get<{ readonly offset: number; readonly byte_pos: number }>(turnId, Math.max(0, fromOffset));

    const buf = readFileSync(abs);
    const slice = nearest && nearest.byte_pos > 0 ? buf.subarray(nearest.byte_pos) : buf;
    const text = slice.toString('utf8');
    const frames: StreamFrame[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as StreamLine;
        if (parsed.o > fromOffset) {
          frames.push({
            turnId,
            offset: parsed.o,
            atMs: parsed.t,
            kind: parsed.k,
            data: parsed.d,
          });
        }
      } catch {
        // Ignore truncated trailing line on crash
      }
    }
    return frames;
  }

  async close(turnId: TurnId): Promise<LogRef> {
    const row = this.db
      .prepare('SELECT run_id, path, frame_count, byte_size FROM turn_logs WHERE turn_id = ?')
      .get<{
        readonly run_id: string | null;
        readonly path: string;
        readonly frame_count: number;
        readonly byte_size: number;
      }>(turnId);
    if (!row) {
      return {
        turnId,
        runId: this.activeRunByTurn.get(turnId) ?? null,
        frameCount: 0,
        byteSize: 0,
      };
    }
    const abs = join(this.runtimeDir, row.path);
    if (existsSync(abs)) {
      const fd = openSync(abs, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    this.db.prepare('UPDATE turn_logs SET closed_at = ? WHERE turn_id = ?').run(Date.now(), turnId);

    this.activeRunByTurn.delete(turnId);
    return {
      turnId,
      runId: (row.run_id as RunId | null) ?? null,
      frameCount: row.frame_count,
      byteSize: row.byte_size,
    };
  }

  repairUnclosedLogs(): number {
    const unclosed = this.db
      .prepare('SELECT turn_id, path FROM turn_logs WHERE closed_at IS NULL')
      .all<{ readonly turn_id: string; readonly path: string }>();
    let repaired = 0;
    for (const row of unclosed) {
      const abs = join(this.runtimeDir, row.path);
      if (!existsSync(abs)) continue;
      const buf = readFileSync(abs);
      const lines = buf
        .toString('utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0);
      this.db
        .prepare('UPDATE turn_logs SET frame_count = ?, byte_size = ?, closed_at = ? WHERE turn_id = ?')
        .run(lines.length, buf.byteLength, Date.now(), row.turn_id);
      repaired++;
    }
    return repaired;
  }
}

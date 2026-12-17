import { existsSync } from 'node:fs';
import type { Result, StudioError } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';
import { NodeSqliteDriver, type SqliteDb } from '../sqlite/driver.js';

export class ExclusiveFileLock {
  private db: SqliteDb | null = null;

  private constructor(
    readonly path: string,
    db: SqliteDb,
  ) {
    this.db = db;
  }

  static acquire(lockPath: string): Result<ExclusiveFileLock, StudioError> {
    const driver = new NodeSqliteDriver();
    let db: SqliteDb | null = null;
    try {
      db = driver.open(lockPath, { busyTimeoutMs: 0, exclusive: true });
      db.exec('BEGIN EXCLUSIVE;');
      return ok(new ExclusiveFileLock(lockPath, db));
    } catch (cause) {
      if (db) {
        try {
          db.close();
        } catch {
          // ignore
        }
      }
      const msg = cause instanceof Error ? cause.message : 'Lock already held';
      return err(makeError('LOCKED', `Lock "${lockPath}" is held: ${msg}`));
    }
  }

  static isHeld(lockPath: string): boolean {
    if (!existsSync(lockPath)) return false;
    const res = ExclusiveFileLock.acquire(lockPath);
    if (!res.ok) return true;
    res.value.release();
    return false;
  }

  release(): void {
    if (!this.db) return;
    const db = this.db;
    this.db = null;
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore if not in tx
    }
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SqlParam = string | number | bigint | Uint8Array | null;

export interface SqliteStatement {
  run(...params: SqlParam[]): { readonly changes: number; readonly lastInsertRowid: number | bigint };
  get<T = Record<string, unknown>>(...params: SqlParam[]): T | undefined;
  all<T = Record<string, unknown>>(...params: SqlParam[]): T[];
}

export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface SqliteDriver {
  open(path: string, opts?: { readonly busyTimeoutMs?: number; readonly exclusive?: boolean }): SqliteDb;
}

export class NodeSqliteDriver implements SqliteDriver {
  open(path: string, opts?: { readonly busyTimeoutMs?: number; readonly exclusive?: boolean }): SqliteDb {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    const timeout = opts?.busyTimeoutMs ?? 5000;
    db.exec(`PRAGMA busy_timeout = ${timeout};`);
    if (opts?.exclusive) {
      db.exec('PRAGMA locking_mode = EXCLUSIVE;');
    } else {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
      db.exec('PRAGMA foreign_keys = ON;');
    }

    const wrapper: SqliteDb = {
      exec(sql: string) {
        db.exec(sql);
      },
      prepare(sql: string): SqliteStatement {
        const stmt = db.prepare(sql);
        return {
          run(...params: SqlParam[]) {
            const res = stmt.run(...params);
            return { changes: Number(res.changes), lastInsertRowid: res.lastInsertRowid };
          },
          get<T>(...params: SqlParam[]): T | undefined {
            return stmt.get(...params) as T | undefined;
          },
          all<T>(...params: SqlParam[]): T[] {
            return stmt.all(...params) as T[];
          },
        };
      },
      transaction<T>(fn: () => T): T {
        db.exec('BEGIN IMMEDIATE;');
        try {
          const result = fn();
          db.exec('COMMIT;');
          return result;
        } catch (cause) {
          try {
            db.exec('ROLLBACK;');
          } catch {
            // Ignore rollback errors after failed BEGIN/tx
          }
          throw cause;
        }
      },
      close() {
        db.close();
      },
    };

    return wrapper;
  }
}

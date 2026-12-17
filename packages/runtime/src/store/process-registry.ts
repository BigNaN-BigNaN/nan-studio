import { proc } from '@nan-studio/sys-ops';
import type { SqliteDb } from '../sqlite/driver.js';

export interface RegisteredProcess {
  readonly turnId: string;
  readonly runId: string | null;
  readonly pid: number;
  readonly procStartAt: number;
  readonly command: string;
  readonly registeredAt: number;
}

export class ProcessRegistry {
  constructor(private readonly db: SqliteDb) {}

  register(entry: Omit<RegisteredProcess, 'registeredAt'>): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO processes (turn_id, run_id, pid, proc_start_at, command, registered_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(entry.turnId, entry.runId, entry.pid, entry.procStartAt, entry.command, Date.now());
  }

  unregister(turnId: string): void {
    this.db.prepare('DELETE FROM processes WHERE turn_id = ?').run(turnId);
  }

  listAll(): readonly RegisteredProcess[] {
    return this.db
      .prepare(
        'SELECT turn_id AS turnId, run_id AS runId, pid, proc_start_at AS procStartAt, command, registered_at AS registeredAt FROM processes',
      )
      .all<RegisteredProcess>();
  }

  async cleanupOrphans(): Promise<{ readonly killed: number; readonly pruned: number }> {
    const rows = this.listAll();
    let killed = 0;
    let pruned = 0;

    for (const row of rows) {
      const aliveRes = await proc.isAlive({ pid: row.pid, startedAt: row.procStartAt });
      if (aliveRes.ok && aliveRes.data?.alive) {
        await proc.killTree({ pid: row.pid });
        killed++;
      }
      this.unregister(row.turnId);
      pruned++;
    }

    return { killed, pruned };
  }
}

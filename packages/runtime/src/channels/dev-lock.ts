import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export interface DevChannelFileLockRecord {
  readonly lockId: 'dev-47220';
  readonly token: string;
  readonly pid: number;
  readonly label?: string;
  readonly acquiredAtMs: number;
  readonly expiresAtMs: number;
}

export interface AcquireDevLockOptions {
  readonly homeDir: string;
  readonly label?: string;
  readonly pid?: number;
  readonly ttlMs?: number;
  readonly wait?: boolean;
  readonly waitTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly nowMs?: () => number;
}

export type AcquireDevLockResult =
  | { readonly ok: true; readonly record: DevChannelFileLockRecord; readonly lockPath: string }
  | {
      readonly ok: false;
      readonly reason: 'busy' | 'timeout';
      readonly holder?: DevChannelFileLockRecord;
      readonly lockPath: string;
    };

export const DEV_47220_LOCK_FILENAME = 'dev-47220.lock.json';
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_WAIT_TIMEOUT_MS = 30 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 250;

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === 'EPERM';
  }
}

export function getDevChannelLockPath(homeDir: string): string {
  return join(homeDir, DEV_47220_LOCK_FILENAME);
}

export function readDevChannelLock(homeDir: string): DevChannelFileLockRecord | null {
  const lockPath = getDevChannelLockPath(homeDir);
  if (!existsSync(lockPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as Partial<DevChannelFileLockRecord>;
    if (
      parsed.lockId !== 'dev-47220' ||
      typeof parsed.token !== 'string' ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.expiresAtMs !== 'number'
    ) {
      return null;
    }
    return {
      lockId: 'dev-47220',
      token: parsed.token,
      pid: parsed.pid,
      ...(typeof parsed.label === 'string' ? { label: parsed.label } : {}),
      acquiredAtMs: typeof parsed.acquiredAtMs === 'number' ? parsed.acquiredAtMs : 0,
      expiresAtMs: parsed.expiresAtMs,
    };
  } catch {
    return null;
  }
}

function isLockStale(
  record: DevChannelFileLockRecord,
  nowMs: number,
  isPidAlive: (pid: number) => boolean,
): boolean {
  if (record.expiresAtMs <= nowMs) return true;
  if (!isPidAlive(record.pid)) return true;
  return false;
}

function tryCreateExclusive(lockPath: string, record: DevChannelFileLockRecord): boolean {
  mkdirSync(dirname(lockPath), { recursive: true });
  let fd: number | null = null;
  try {
    fd = openSync(lockPath, 'wx');
    writeSync(fd, `${JSON.stringify(record, null, 2)}\n`, 0, 'utf8');
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EEXIST') return false;
    throw err;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

function removeFileIfExists(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') {
      // leave as-is if concurrent unlink failed
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeLockToken(): string {
  return `devlock_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Acquire the cross-process exclusive file lock guarding the `dev` channel (port 47220).
 * Automatically reclaims stale locks whose holding PID has exited or whose TTL has elapsed.
 */
export async function acquireDevChannelFileLock(opts: AcquireDevLockOptions): Promise<AcquireDevLockResult> {
  const lockPath = getDevChannelLockPath(opts.homeDir);
  const pid = opts.pid ?? process.pid;
  const ttlMs = Math.max(1000, opts.ttlMs ?? DEFAULT_TTL_MS);
  const wait = opts.wait ?? false;
  const waitTimeoutMs = Math.max(0, opts.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS);
  const pollIntervalMs = Math.max(25, opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const isPidAlive = opts.isPidAlive ?? defaultIsPidAlive;
  const nowFn = opts.nowMs ?? (() => Date.now());
  const deadline = nowFn() + waitTimeoutMs;

  for (;;) {
    const now = nowFn();
    const record: DevChannelFileLockRecord = {
      lockId: 'dev-47220',
      token: makeLockToken(),
      pid,
      ...(opts.label ? { label: opts.label } : {}),
      acquiredAtMs: now,
      expiresAtMs: now + ttlMs,
    };

    if (tryCreateExclusive(lockPath, record)) {
      return { ok: true, record, lockPath };
    }

    const existing = readDevChannelLock(opts.homeDir);
    if (!existing) {
      // Corrupt or concurrently deleted lock file — reclaim and retry immediately
      removeFileIfExists(lockPath);
      continue;
    }

    if (isLockStale(existing, now, isPidAlive)) {
      removeFileIfExists(lockPath);
      continue;
    }

    if (!wait) {
      return { ok: false, reason: 'busy', holder: existing, lockPath };
    }

    if (nowFn() >= deadline) {
      return { ok: false, reason: 'timeout', holder: existing, lockPath };
    }

    await sleep(pollIntervalMs);
  }
}

export function releaseDevChannelFileLock(homeDir: string, token?: string): boolean {
  const lockPath = getDevChannelLockPath(homeDir);
  if (!existsSync(lockPath)) return false;
  if (token) {
    const existing = readDevChannelLock(homeDir);
    if (existing && existing.token !== token) {
      return false;
    }
  }
  removeFileIfExists(lockPath);
  return true;
}

export function heartbeatDevChannelFileLock(
  homeDir: string,
  token: string,
  ttlMs = DEFAULT_TTL_MS,
  nowMs = Date.now(),
): boolean {
  const lockPath = getDevChannelLockPath(homeDir);
  const existing = readDevChannelLock(homeDir);
  if (!existing || existing.token !== token) return false;
  const updated: DevChannelFileLockRecord = {
    ...existing,
    expiresAtMs: nowMs + Math.max(1000, ttlMs),
  };
  try {
    const tmp = `${lockPath}.tmp.${process.pid}`;
    const fd = openSync(tmp, 'w');
    try {
      writeSync(fd, `${JSON.stringify(updated, null, 2)}\n`, 0, 'utf8');
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, lockPath);
    return true;
  } catch {
    return false;
  }
}

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acquireDevChannelFileLock,
  heartbeatDevChannelFileLock,
  readDevChannelLock,
  releaseDevChannelFileLock,
} from './dev-lock.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('dev-47220 cross-process file lock', () => {
  it('[REL-D01] enforces global mutual exclusion, rejects second live holder, and reclaims dead PID', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'nan-devlock-'));
    tempDirs.push(homeDir);
    const alive = new Set<number>([4242]);

    const first = await acquireDevChannelFileLock({
      homeDir,
      label: 'session-a',
      pid: 4242,
      isPidAlive: (pid) => alive.has(pid),
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const busy = await acquireDevChannelFileLock({
      homeDir,
      label: 'session-b',
      pid: 5353,
      wait: false,
      isPidAlive: (pid) => alive.has(pid),
    });
    expect(busy.ok).toBe(false);
    if (!busy.ok) {
      expect(busy.reason).toBe('busy');
      expect(busy.holder?.label).toBe('session-a');
    }

    expect(heartbeatDevChannelFileLock(homeDir, first.record.token, 60_000)).toBe(true);
    expect(readDevChannelLock(homeDir)?.token).toBe(first.record.token);

    // Wrong token cannot release
    expect(releaseDevChannelFileLock(homeDir, 'wrong-token')).toBe(false);

    // Dead PID is automatically reclaimed
    alive.delete(4242);
    const reclaimed = await acquireDevChannelFileLock({
      homeDir,
      label: 'session-c',
      pid: 5353,
      isPidAlive: (pid) => alive.has(pid),
    });
    expect(reclaimed.ok).toBe(true);
    if (reclaimed.ok) {
      expect(releaseDevChannelFileLock(homeDir, reclaimed.record.token)).toBe(true);
    }
    expect(readDevChannelLock(homeDir)).toBeNull();
  });
});

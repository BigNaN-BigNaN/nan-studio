import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asLeaseId, asWorkId, asWorkspaceId } from '@nan-studio/protocol';
import { git } from '@nan-studio/sys-ops';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigSnapshot } from '../config/loader.js';
import { ReviewService } from '../review/service.js';
import { DefaultWorkspaceOps } from '../workspace/ops.js';

const tempDirs: string[] = [];
function makeHome(): string {
  const dir = join(tmpdir(), `nan-rt-ws-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(dir, 'config'), { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  }
});

describe('workspace ops & two-stage review (T2)', () => {
  it('mounts worktree with dirty-carry, produces two-stage diff, and lands cleanly (AC-W4, W6, V1, V2)', async () => {
    const home = makeHome();
    const repo = join(home, 'repo');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'a.txt'), 'hello\n');

    // Init git repo via sys-ops? Use proc.shellExec
    const { proc } = await import('@nan-studio/sys-ops');
    await proc.shellExec({
      command:
        'git init -b main && git config user.name Test && git config user.email test@example.com && git add -A && git commit -m init',
      cwd: repo,
    });

    // Dirty change in main repo to carry
    writeFileSync(join(repo, 'a.txt'), 'hello dirty\n');
    writeFileSync(join(repo, 'new.txt'), 'untracked\n');

    const wtBase = join(home, 'worktrees');
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [
          {
            id: 'ws1',
            title: 'Repo',
            rootPath: repo,
            isolation: 'worktree',
            worktree: { baseDir: wtBase, carry: 'move' },
            landing: { mode: 'merge_local', style: 'squash' },
          },
        ],
      }),
    );

    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const ops = new DefaultWorkspaceOps(() => snap);
    const review = new ReviewService(ops);

    const leaseId = asLeaseId('lease_1');
    const mountRes = await ops.mount({
      leaseId,
      owner: { kind: 'work', workId: asWorkId('w1') },
      workspaceId: asWorkspaceId('ws1'),
      strategy: 'worktree',
    });
    expect(mountRes.ok).toBe(true);
    if (!mountRes.ok) return;

    // Main repo should be clean after 'move' carry
    const mainSt = await git.status({ repo });
    expect(mainSt.data?.dirty).toBe(false);

    // Two-stage diff from lease baseCommit
    const leaseState = {
      id: leaseId,
      owner: { kind: 'work' as const, workId: asWorkId('w1') },
      workspaceId: asWorkspaceId('ws1'),
      strategy: 'worktree' as const,
      status: 'mounted' as const,
      mount: mountRes.value,
      lastSeq: 1,
      createdAtMs: 1000,
      updatedAtMs: 1000,
    };
    const sumRes = await review.getLeaseDiffSummary(leaseState);
    expect(sumRes.ok).toBe(true);
    if (sumRes.ok) {
      expect(sumRes.value.files.some((f) => f.path === 'a.txt')).toBe(true);
    }
    const fileRes = await review.getLeaseDiffFile(leaseState, 'a.txt');
    expect(fileRes.ok).toBe(true);
    if (fileRes.ok) {
      expect(fileRes.value.patch).toContain('hello dirty');
    }

    // Land into clean main
    const landRes = await ops.land({
      leaseId,
      workspaceId: asWorkspaceId('ws1'),
      style: 'squash',
    });
    expect(landRes.ok).toBe(true);

    // Release
    await ops.release({ leaseId, workspaceId: asWorkspaceId('ws1'), dirty: 'discard' });
  });
});

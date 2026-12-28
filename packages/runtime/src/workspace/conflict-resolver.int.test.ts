import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asLeaseId, asWorkspaceId } from '@nan-studio/protocol';
import { git, proc } from '@nan-studio/sys-ops';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfigSnapshot } from '../config/loader.js';

import { DefaultWorkspaceOps } from './ops.js';

const tempDirs: string[] = [];
function makeHome(): string {
  const dir = join(tmpdir(), `nan-rt-conf-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(dir, 'config'), { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  }
});

describe('DefaultWorkspaceOps landing (integration)', () => {
  async function syncFixture() {
    const home = makeHome();
    const repo = join(home, 'repo');
    mkdirSync(repo);
    const workspaceId = asWorkspaceId('ws_sync');
    const leaseId = asLeaseId('lease_sync');
    const run = async (cwd: string, command: string) => {
      const result = await proc.shellExec({ cwd, command });
      expect(result.data?.exitCode, result.data?.stderr).toBe(0);
    };
    writeFileSync(join(repo, 'data.bin'), '\0base');
    await run(
      repo,
      'git init -b main && git config user.name Test && git config user.email test@example.com && git add -A && git commit -m init',
    );
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [
          {
            id: workspaceId,
            title: 'Sync',
            rootPath: repo,
            isolation: 'worktree',
            worktree: { baseDir: join(home, 'worktrees'), carry: 'none' },
          },
        ],
      }),
    );
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const ops = new DefaultWorkspaceOps(() => snap);
    const mounted = await ops.mount({
      leaseId,
      workspaceId,
      strategy: 'worktree',
      branchName: 'feat/sync',
      targetBranch: 'main',
      owner: { kind: 'run', runId: 'r1' as never },
    });
    if (!mounted.ok) throw Error(mounted.error.message);
    const cwd = mounted.value.effectiveCwd;
    return { ops, repo, cwd, run, workspaceId, leaseId };
  }

  it('[GIT-S05] [GIT-S07] preserves edits on refused sync and keeps the source commit on binary conflict', async () => {
    const { ops, repo, cwd, run, workspaceId, leaseId } = await syncFixture();
    writeFileSync(join(cwd, 'data.bin'), '\0local');
    writeFileSync(join(repo, 'data.bin'), '\0target');
    await run(repo, 'git add -A && git commit -m target');
    const blocked = await ops.sync({ workspaceId, leaseId });
    expect(blocked).toMatchObject({ ok: false, error: { code: 'GIT_FAILED', details: { dirty: true } } });
    expect(blocked).not.toHaveProperty('conflictFiles');
    expect(readFileSync(join(cwd, 'data.bin'), 'utf8')).toBe('\0local');
    const conflict = await ops.sync({ workspaceId, leaseId, commit: { pull: true, commitMessage: 'local' } });
    expect(conflict).toMatchObject({
      ok: false,
      error: { code: 'LANDING_CONFLICT' },
      conflictFiles: ['data.bin'],
    });
    expect(conflict).toMatchObject({ error: { message: expect.stringContaining('已保留本地提交') } });
    expect((await proc.shellExec({ cwd, command: 'git log -1 --format=%s' })).data?.stdout.trim()).toBe(
      'local',
    );
    const retry = await ops.sync({ workspaceId, leaseId, commit: { pull: false } });
    expect(retry.ok).toBe(false);
    expect((await git.status({ repo: cwd })).data?.unmerged).toHaveLength(1);
    expect(readFileSync(join(repo, 'data.bin'), 'utf8')).toBe('\0target');
  }, 30000);

  it('[GIT-S06] [GIT-S07] commits only in the verified worktree, skips empty commits and pulls on request', async () => {
    const { ops, repo, cwd, run, workspaceId, leaseId } = await syncFixture();
    const save = (pull: boolean) => ops.sync({ workspaceId, leaseId, commit: { pull } });
    writeFileSync(join(repo, 'upstream.txt'), 'main');
    await run(repo, 'git add -A && git commit -m upstream');
    writeFileSync(join(cwd, 'local.txt'), 'new');
    writeFileSync(join(cwd, 'data.bin'), '\0modified');
    await run(cwd, 'git switch -c unrelated');
    expect(await save(true)).toMatchObject({ ok: false, error: { code: 'GIT_FAILED' } });
    expect(() => readFileSync(join(cwd, 'upstream.txt'))).toThrow();
    await run(cwd, 'git switch feat/sync');
    expect(await save(false)).toMatchObject({
      ok: true,
      commit: { pulled: false, commits: [expect.any(String)] },
      mount: { repos: [{ ahead: 1, behind: 1, dirty: false }] },
    });
    expect(await save(false)).toMatchObject({ ok: true, commit: { pulled: false, commits: [] } });
    expect(() => readFileSync(join(cwd, 'upstream.txt'))).toThrow();
    writeFileSync(join(cwd, 'local.txt'), 'updated');
    expect(await save(true)).toMatchObject({
      ok: true,
      commit: { pulled: true, commits: [expect.any(String)] },
      mount: { repos: [{ behind: 0, dirty: false }] },
    });
    expect(readFileSync(join(cwd, 'upstream.txt'), 'utf8')).toBe('main');
    expect(readFileSync(join(cwd, 'local.txt'), 'utf8')).toBe('updated');
    expect(readFileSync(join(repo, 'data.bin'), 'utf8')).toBe('\0base');
    expect(() => readFileSync(join(repo, 'local.txt'))).toThrow();
  }, 30000);

  it.each([false, true])(
    '[GIT-L04] [GIT-Q01] [GIT-L05] protects checkout and source when target advances (%s) or changes conflict',
    async (moveTarget) => {
      const home = makeHome();
      const repo = join(home, 'repo');
      mkdirSync(repo, { recursive: true });
      writeFileSync(join(repo, 'shared.txt'), 'line 1\nbase\n');

      await proc.shellExec({
        command:
          'git init -b main && git config user.name Test && git config user.email test@example.com && git add -A && git commit -m init',
        cwd: repo,
      });

      const wtBase = join(home, 'worktrees');
      writeFileSync(
        join(home, 'config', 'workspaces.json'),
        JSON.stringify({
          schemaVersion: 1,
          workspaces: [
            {
              id: 'ws_conf',
              title: 'ConflictRepo',
              rootPath: repo,
              isolation: 'worktree',
              worktree: { baseDir: wtBase, carry: 'none' },
              landing: {
                mode: 'merge_local',
                style: 'merge',
                verifyCommand: moveTarget ? `git -C "${repo}" commit --allow-empty -m advance` : 'pnpm check',
              },
            },
          ],
        }),
      );

      const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
      const ops = new DefaultWorkspaceOps(() => snap);

      const leaseId = asLeaseId('lease_conf_int');
      const mountRes = await ops.mount({
        leaseId,
        owner: { kind: 'run', runId: 'run_1' as never },
        workspaceId: asWorkspaceId('ws_conf'),
        strategy: 'worktree',
        branchName: 'feat/conflict-branch',
        targetBranch: 'main',
      });
      expect(mountRes.ok).toBe(true);
      if (!mountRes.ok) return;
      if (moveTarget) {
        writeFileSync(join(mountRes.value.effectiveCwd, 'source.txt'), 'from-source');
        const result = await ops.land({
          leaseId,
          workspaceId: asWorkspaceId('ws_conf'),
          style: 'merge',
          targetBranch: 'main',
          mount: mountRes.value,
        });
        expect(result).toMatchObject({ ok: false, kind: 'blocked', error: { code: 'LANDING_TARGET_MOVED' } });
        expect(readFileSync(join(mountRes.value.effectiveCwd, 'source.txt'), 'utf8')).toBe('from-source');
        const log = await proc.shellExec({ command: 'git log -1 --format=%s', cwd: repo });
        expect(log.data?.stdout.trim()).toBe('advance');
        return;
      }

      const secondId = asLeaseId('lease_second');
      const second = await ops.mount({
        leaseId: secondId,
        owner: { kind: 'run', runId: 'run_2' as never },
        workspaceId: asWorkspaceId('ws_conf'),
        strategy: 'worktree',
        branchName: 'feat/other',
        targetBranch: 'main',
      });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      // Modify same line in worktree and main to produce real merge conflict
      writeFileSync(join(mountRes.value.effectiveCwd, 'shared.txt'), 'line 1\nfeature change\n');
      await proc.shellExec({
        command: 'git add shared.txt && git commit -m "feat change"',
        cwd: mountRes.value.effectiveCwd,
      });

      writeFileSync(join(repo, 'shared.txt'), 'line 1\nmain change\n');
      await proc.shellExec({
        command: 'git add shared.txt && git commit -m "main change"',
        cwd: repo,
      });

      await proc.shellExec({ command: 'git branch parent', cwd: repo });
      writeFileSync(join(second.value.effectiveCwd, 'shared.txt'), 'different change\n');
      // Both operations must reach the source snapshot while holding their target locks.
      let arrivals = 0;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const snapshot = git.snapshotCommit;
      const spy = vi.spyOn(git, 'snapshotCommit').mockImplementation(async (opts) => {
        arrivals++;
        if (arrivals === 2) release();
        await barrier;
        return snapshot(opts);
      });
      try {
        const [landRes, other] = await Promise.all([
          ops.land({
            leaseId,
            workspaceId: asWorkspaceId('ws_conf'),
            style: 'merge',
            targetBranch: 'main',
            mount: mountRes.value,
          }),
          ops.land({
            leaseId: secondId,
            workspaceId: asWorkspaceId('ws_conf'),
            style: 'merge',
            targetBranch: 'parent',
            mount: second.value,
          }),
        ]);
        expect(arrivals).toBe(2);
        expect(other).toMatchObject({ ok: false, kind: 'conflict' });
        expect(landRes.ok).toBe(false);
        if (!landRes.ok) {
          expect(landRes.kind).toBe('conflict');
        }

        expect(readFileSync(join(mountRes.value.effectiveCwd, 'shared.txt'), 'utf8')).toContain('<<<<<<<');
        expect(readFileSync(join(repo, 'shared.txt'), 'utf8')).not.toContain('<<<<<<<');
      } finally {
        spy.mockRestore();
      }
    },
    30000,
  );
});

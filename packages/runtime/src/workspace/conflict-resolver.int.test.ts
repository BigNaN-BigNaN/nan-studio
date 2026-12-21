import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asAgentId, asLeaseId, asWorkspaceId } from '@nan-studio/protocol';
import { proc } from '@nan-studio/sys-ops';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigSnapshot } from '../config/loader.js';
import { DefaultLeaseConflictResolver } from './conflict-resolver.js';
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

describe('DefaultLeaseConflictResolver (integration)', () => {
  it('inspects live git conflicts in worktree and injects branch, target, conflict files, verifyCommand, and safety rules', async () => {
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
            landing: { mode: 'merge_local', style: 'merge', verifyCommand: 'pnpm check' },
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

    const landRes = await ops.land({
      leaseId,
      workspaceId: asWorkspaceId('ws_conf'),
      style: 'merge',
      targetBranch: 'main',
      mount: mountRes.value,
    });
    expect(landRes.ok).toBe(false);
    if (!landRes.ok) {
      expect(landRes.kind).toBe('conflict');
    }

    const resolver = new DefaultLeaseConflictResolver(() => snap);
    const detectedFiles = await resolver.inspectConflicts({
      effectiveCwd: mountRes.value.effectiveCwd,
    });
    expect(detectedFiles).toContain('shared.txt');

    const promptRes = resolver.buildConflictPrompt({
      leaseId,
      workspaceId: asWorkspaceId('ws_conf'),
      effectiveCwd: mountRes.value.effectiveCwd,
      branchName: 'feat/conflict-branch',
      targetBranch: 'main',
      conflictFiles: detectedFiles,
      verifyCommand: 'pnpm check',
      agent: {
        schemaVersion: 1,
        id: asAgentId('dev'),
        name: 'Dev',
        engine: 'codex',
        permission: { mode: 'auto' },
        timeouts: { idleSec: 600, hardSec: null },
        studioAccess: [],
        requiredLocks: [],
        persona: '工作目录: {{workspace.path}}',
        personaRef: { sha256: 'p1', size: 10, mime: 'text/markdown' },
        layer: 'workspace',
      },
    });
    expect(promptRes.ok).toBe(true);
    if (promptRes.ok) {
      expect(promptRes.value.systemPrompt).toContain(mountRes.value.effectiveCwd);
      expect(promptRes.value.prompt).toContain('feat/conflict-branch');
      expect(promptRes.value.prompt).toContain('main');
      expect(promptRes.value.prompt).toContain('shared.txt');
      expect(promptRes.value.prompt).toContain('pnpm check');
      expect(promptRes.value.prompt).toContain('git add');
      expect(promptRes.value.prompt).toContain('git commit');
      expect(promptRes.value.prompt).toContain('lease.land');
    }

    // verifyConflictResolved fails while markers remain
    const stillConflicted = await resolver.verifyConflictResolved({
      effectiveCwd: mountRes.value.effectiveCwd,
    });
    expect(stillConflicted.ok).toBe(false);
    if (!stillConflicted.ok) {
      expect(stillConflicted.conflictFiles).toContain('shared.txt');
    }

    // Once conflict markers are cleanly removed (even before manual git commit), verifyConflictResolved auto-commits and passes
    writeFileSync(join(mountRes.value.effectiveCwd, 'shared.txt'), 'line 1\nmerged both changes\n');
    const resolvedCheck = await resolver.verifyConflictResolved({
      effectiveCwd: mountRes.value.effectiveCwd,
    });
    expect(resolvedCheck.ok).toBe(true);

    await ops.release({ leaseId, workspaceId: asWorkspaceId('ws_conf'), dirty: 'discard' });
  });
});

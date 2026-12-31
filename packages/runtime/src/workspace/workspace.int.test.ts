import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  it.each(['unstaged', 'staged', 'untracked'])(
    '[GIT-M02] blocks %s changes before creating a branch',
    async (kind) => {
      const home = makeHome();
      const repo = join(home, 'repo');
      mkdirSync(repo);
      writeFileSync(join(repo, 'a.txt'), 'base');
      const { proc } = await import('@nan-studio/sys-ops');
      await proc.shellExec({
        command:
          'git init -b main && git add a.txt && git -c user.name=Test -c user.email=test@example.com commit -m base',
        cwd: repo,
      });
      const file = kind === 'untracked' ? 'new.txt' : 'a.txt';
      writeFileSync(join(repo, file), 'local');
      if (kind === 'staged') await proc.shellExec({ command: 'git add a.txt', cwd: repo });
      if (kind === 'untracked')
        await proc.shellExec({ command: 'git config status.showUntrackedFiles no', cwd: repo });
      const before = await git.status({ repo, includeUntracked: true });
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
              worktree: { baseDir: join(home, 'worktrees') },
            },
          ],
        }),
      );
      const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
      const result = await new DefaultWorkspaceOps(() => snap).mount({
        leaseId: asLeaseId('lease_isolated'),
        owner: { kind: 'work', workId: asWorkId('w1') },
        workspaceId: asWorkspaceId('ws1'),
        strategy: 'worktree',
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'WORKTREE_BASE_DIRTY', message: expect.stringContaining(file) },
      });
      expect(existsSync(join(home, 'worktrees', 'lease_isolated'))).toBe(false);
      expect(readFileSync(join(repo, file), 'utf8')).toBe('local');
      expect((await git.status({ repo, includeUntracked: true })).data).toEqual(before.data);
    },
  );
  it.each(['move', 'copy'])('[GIT-M02] ignores legacy %s and retries after local commit', async (carry) => {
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

    // Legacy settings must never move these files.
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
            worktree: { baseDir: wtBase, carry },
            landing: { mode: 'merge_local', style: 'squash' },
          },
        ],
      }),
    );

    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const ops = new DefaultWorkspaceOps(() => snap);
    const review = new ReviewService(ops);

    const leaseId = asLeaseId('lease_1');
    const mount = () =>
      ops.mount({
        leaseId,
        owner: { kind: 'work', workId: asWorkId('w1') },
        workspaceId: asWorkspaceId('ws1'),
        strategy: 'worktree',
      });
    expect(await mount()).toMatchObject({ ok: false, error: { code: 'WORKTREE_BASE_DIRTY' } });
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('untracked\n');
    await git.snapshotCommit({ repo, message: 'local only' });
    const mountRes = await mount();
    expect(mountRes.ok).toBe(true);
    if (!mountRes.ok) return;

    expect(existsSync(join(mountRes.value.effectiveCwd, 'new.txt'))).toBe(true);
    writeFileSync(join(mountRes.value.effectiveCwd, 'a.txt'), 'hello dirty again\n');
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

  it('uses ordinary git merge preserving commit history, auto-cleans worktree & temp branch, supports ahead/behind + sync + target switch + parent worktree merge + clean discard', async () => {
    const home = makeHome();
    const repo = join(home, 'repo');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'base.txt'), 'v1\n');

    const { proc } = await import('@nan-studio/sys-ops');
    await proc.shellExec({
      command:
        'git init -b main && git config user.name Test && git config user.email test@example.com && git add -A && git commit -m init && git branch develop',
      cwd: repo,
    });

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
            worktree: { baseDir: wtBase, carry: 'none' },
            landing: { mode: 'merge_local', style: 'merge' },
          },
        ],
      }),
    );

    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const ops = new DefaultWorkspaceOps(() => snap);

    // 1. Mount Plan branch plan/root from main
    const planLeaseId = asLeaseId('lease_plan');
    const planMount = await ops.mount({
      leaseId: planLeaseId,
      owner: { kind: 'plan', planId: 'plan_root' as never },
      workspaceId: asWorkspaceId('ws1'),
      strategy: 'worktree',
      branchName: 'plan/root',
      targetBranch: 'main',
    });
    expect(planMount.ok).toBe(true);
    if (!planMount.ok) return;

    // Advance main by 1 commit -> plan/root has behind === 1
    writeFileSync(join(repo, 'main-only.txt'), 'upstream\n');
    await git.snapshotCommit({ repo, message: 'main ahead commit' });

    const planMetricsBefore = await ops.getBranchMetrics({
      leaseId: planLeaseId,
      workspaceId: asWorkspaceId('ws1'),
    });
    expect(planMetricsBefore?.behind).toBe(1);
    expect(planMetricsBefore?.ahead).toBe(0);

    // Sync main into plan/root -> behind returns to 0
    const syncRes = await ops.sync({
      leaseId: planLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      targetBranch: 'main',
    });
    expect(syncRes.ok).toBe(true);
    const planMetricsAfterSync = await ops.getBranchMetrics({
      leaseId: planLeaseId,
      workspaceId: asWorkspaceId('ws1'),
    });
    expect(planMetricsAfterSync?.behind).toBe(0);

    // 2. Mount child Work branch from plan/root
    const childLeaseId = asLeaseId('lease_child');
    const createChild = () =>
      ops.mount({
        leaseId: childLeaseId,
        owner: { kind: 'work', workId: asWorkId('work_child_1') },
        workspaceId: asWorkspaceId('ws1'),
        strategy: 'worktree',
        branchName: 'work/child-1',
        targetBranch: 'plan/root',
        parentBranch: 'plan/root',
      });
    const pending = join(planMount.value.effectiveCwd, 'pending.txt');
    writeFileSync(pending, 'pending');
    expect(await createChild()).toMatchObject({
      ok: false,
      error: { code: 'WORKTREE_BASE_DIRTY', message: expect.stringContaining('plan/root') },
    });
    rmSync(pending);
    const childMount = await createChild();
    expect(childMount.ok).toBe(true);
    if (!childMount.ok) return;

    // Make a commit on work/child-1
    writeFileSync(join(childMount.value.effectiveCwd, 'child.txt'), 'child feature\n');
    await git.snapshotCommit({ repo: childMount.value.effectiveCwd, message: 'feat: child commit' });

    const childMetrics = await ops.getBranchMetrics({
      leaseId: childLeaseId,
      workspaceId: asWorkspaceId('ws1'),
    });
    expect(childMetrics?.ahead).toBe(1);

    // Merge work/child-1 into checked-out parent worktree plan/root with ordinary merge, then cleanup
    const childLand = await ops.land({
      leaseId: childLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      style: 'merge',
      targetBranch: 'plan/root',
    });
    expect(childLand.ok).toBe(true);
    await ops.release({
      leaseId: childLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      dirty: 'discard',
      deleteBranch: true,
    });

    // Verify child worktree & branch are cleaned up, and plan/root worktree has child.txt + preserved commit history
    expect(existsSync(childMount.value.effectiveCwd)).toBe(false);
    const branchesAfterChild = await git.branches({ repo });
    expect(branchesAfterChild.data?.branches.some((b) => b.name === 'work/child-1')).toBe(false);
    expect(readFileSync(join(planMount.value.effectiveCwd, 'child.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe(
      'child feature\n',
    );

    // 3. Switch plan/root target branch to unchecked-out 'develop' and merge with ordinary merge + cleanup
    await ops.updateTargetBranch({
      leaseId: planLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      targetBranch: 'develop',
    });
    const planLand = await ops.land({
      leaseId: planLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      style: 'merge',
      targetBranch: 'develop',
    });
    expect(planLand.ok).toBe(true);
    await ops.release({
      leaseId: planLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      dirty: 'discard',
      deleteBranch: true,
    });

    expect(existsSync(planMount.value.effectiveCwd)).toBe(false);
    const branchesAfterPlan = await git.branches({ repo });
    expect(branchesAfterPlan.data?.branches.some((b) => b.name === 'plan/root')).toBe(false);

    // Confirm 'develop' received the merge commit preserving 'feat: child commit' in log, while 'main' was untouched
    const devLog = await proc.shellExec({ command: 'git log develop -n 6 --oneline', cwd: repo });
    expect(devLog.data?.stdout).toContain('feat: child commit');
    expect(existsSync(join(repo, 'child.txt'))).toBe(false);

    // 4. Discard branch removes worktree and temp branch without touching target branch
    const discardLeaseId = asLeaseId('lease_discard');
    const discardMount = await ops.mount({
      leaseId: discardLeaseId,
      owner: { kind: 'work', workId: asWorkId('work_discard') },
      workspaceId: asWorkspaceId('ws1'),
      strategy: 'worktree',
      branchName: 'work/discard-me',
      targetBranch: 'main',
    });
    expect(discardMount.ok).toBe(true);
    if (!discardMount.ok) return;
    writeFileSync(join(discardMount.value.effectiveCwd, 'unwanted.txt'), 'nope\n');
    await git.snapshotCommit({ repo: discardMount.value.effectiveCwd, message: 'discardable' });
    const mainHeadBefore = (await git.headCommit({ repo })).data?.commit;

    await ops.release({
      leaseId: discardLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      dirty: 'discard',
      deleteBranch: true,
    });
    expect(existsSync(discardMount.value.effectiveCwd)).toBe(false);
    expect((await git.branches({ repo })).data?.branches.some((b) => b.name === 'work/discard-me')).toBe(
      false,
    );
    expect((await git.headCommit({ repo })).data?.commit).toBe(mainHeadBefore);
    expect(existsSync(join(repo, 'unwanted.txt'))).toBe(false);

    // 5. preflightLand detects dirty target repo and clean target repo accurately
    const pfLeaseId = asLeaseId('lease_pf');
    const pfMount = await ops.mount({
      leaseId: pfLeaseId,
      owner: { kind: 'plan', planId: 'plan_pf' as never },
      workspaceId: asWorkspaceId('ws1'),
      strategy: 'worktree',
      branchName: 'plan/pf-check',
      targetBranch: 'main',
    });
    expect(pfMount.ok).toBe(true);
    if (!pfMount.ok) return;
    writeFileSync(join(pfMount.value.effectiveCwd, 'feature.txt'), 'ok\n');
    await git.snapshotCommit({ repo: pfMount.value.effectiveCwd, message: 'feat: ready' });

    writeFileSync(join(repo, 'uncommitted.txt'), 'dirty\n');
    const pfDirty = await ops.preflightLand({
      workspaceId: asWorkspaceId('ws1'),
      leaseId: pfLeaseId,
      branchName: 'plan/pf-check',
      targetBranch: 'main',
      worktreePath: pfMount.value.effectiveCwd,
    });
    expect(pfDirty.ready).toBe(false);
    expect(pfDirty.targetDirty).toBe(true);
    expect(pfDirty.targetDirtyFiles).toContain('uncommitted.txt');

    rmSync(join(repo, 'uncommitted.txt'), { force: true });
    const pfClean = await ops.preflightLand({
      workspaceId: asWorkspaceId('ws1'),
      leaseId: pfLeaseId,
      branchName: 'plan/pf-check',
      targetBranch: 'main',
      worktreePath: pfMount.value.effectiveCwd,
    });
    expect(pfClean.ready).toBe(true);
    expect(pfClean.alreadyLanded).toBe(false);
    expect(pfClean.ahead).toBe(1);

    await ops.release({
      leaseId: pfLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      dirty: 'discard',
      deleteBranch: true,
    });
  });

  it('builds structured commit messages without Merge branch noise across squash, merge, CAS update-ref, snapshotCommit, and explicit commitMessage', async () => {
    const home = makeHome();
    const repo = join(home, 'repo');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'base.txt'), 'v1\n');

    const { proc } = await import('@nan-studio/sys-ops');
    await proc.shellExec({
      command:
        'git init -b main && git config user.name Test && git config user.email test@example.com && git add -A && git commit -m init && git branch develop',
      cwd: repo,
    });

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
            worktree: { baseDir: wtBase, carry: 'none' },
            landing: { mode: 'merge_local', style: 'squash' },
          },
        ],
      }),
    );

    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const ops = new DefaultWorkspaceOps(() => snap);

    // 1. Squash into checked-out main with commitContext, filtering nan(...)/Merge branch noise and truncating >20 files
    const sqLeaseId = asLeaseId('lease_sq_msg');
    const sqMount = await ops.mount({
      leaseId: sqLeaseId,
      owner: { kind: 'plan', planId: 'plan_sq_msg' as never },
      workspaceId: asWorkspaceId('ws1'),
      strategy: 'worktree',
      branchName: 'plan/sq-msg',
      targetBranch: 'main',
    });
    expect(sqMount.ok).toBe(true);
    if (!sqMount.ok) return;

    writeFileSync(join(sqMount.value.effectiveCwd, 'alpha.txt'), 'a1\n');
    await git.snapshotCommit({ repo: sqMount.value.effectiveCwd, message: 'feat: add alpha feature' });
    writeFileSync(join(sqMount.value.effectiveCwd, 'noise.txt'), 'n1\n');
    await git.snapshotCommit({ repo: sqMount.value.effectiveCwd, message: 'nan(plan/sq-msg): noise' });
    for (let i = 1; i <= 22; i++) {
      writeFileSync(join(sqMount.value.effectiveCwd, `batch-${i}.txt`), `line-${i}\n`);
    }
    // Leave batch files dirty so snapshotCommit creates wip(<branch>): <title>
    const sqLand = await ops.land({
      leaseId: sqLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      style: 'squash',
      targetBranch: 'main',
      commitContext: {
        title: '完成登录态改造',
        items: ['子任务一：令牌校验', '子任务二：刷新逻辑'],
      },
    });
    expect(sqLand.ok).toBe(true);

    const sqMsgRes = await proc.shellExec({ command: 'git log -1 --format=%B main', cwd: repo });
    const sqMsg = sqMsgRes.data?.stdout ?? '';
    expect(sqMsg).toContain('完成登录态改造');
    expect(sqMsg).toContain('子任务一：令牌校验');
    expect(sqMsg).toContain('feat: add alpha feature');
    expect(sqMsg).not.toContain('nan(plan/sq-msg)');
    expect(sqMsg).not.toContain('wip(plan/sq-msg)');
    expect(sqMsg).not.toContain("Merge branch 'plan/sq-msg'");
    expect(sqMsg).toContain('Files (24):');
    expect(sqMsg).toContain('... and 4 more files');

    // Also verify snapshotCommit inside worktree used wip(<branch>): <title>
    const wtLogRes = await proc.shellExec({
      command: 'git log -1 --format=%s',
      cwd: sqMount.value.effectiveCwd,
    });
    expect(wtLogRes.data?.stdout.trim()).toBe('wip(plan/sq-msg): 完成登录态改造');
    await ops.release({
      leaseId: sqLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      dirty: 'discard',
      deleteBranch: true,
    });

    // 2. Ordinary merge (noFfInto on checked-out main) reuses single commit title + diffSummary without Merge branch noise
    const mgLeaseId = asLeaseId('lease_mg_msg');
    const mgMount = await ops.mount({
      leaseId: mgLeaseId,
      owner: { kind: 'work', workId: asWorkId('work_mg_msg') },
      workspaceId: asWorkspaceId('ws1'),
      strategy: 'worktree',
      branchName: 'work/mg-msg',
      targetBranch: 'main',
    });
    expect(mgMount.ok).toBe(true);
    if (!mgMount.ok) return;

    writeFileSync(join(mgMount.value.effectiveCwd, 'merge-feature.txt'), 'mf\n');
    await git.snapshotCommit({ repo: mgMount.value.effectiveCwd, message: 'fix: resolve merge noise' });
    const mgLand = await ops.land({
      leaseId: mgLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      style: 'merge',
      targetBranch: 'main',
    });
    expect(mgLand.ok).toBe(true);

    const mgMsgRes = await proc.shellExec({ command: 'git log -1 --format=%B main', cwd: repo });
    const mgMsg = mgMsgRes.data?.stdout ?? '';
    expect(mgMsg).toContain('fix: resolve merge noise');
    expect(mgMsg).toContain('merge-feature.txt (+1/-0)');
    expect(mgMsg).not.toContain("Merge branch 'work/mg-msg'");
    await ops.release({
      leaseId: mgLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      dirty: 'discard',
      deleteBranch: true,
    });

    // 3. Explicit commitMessage overrides auto-generation on unchecked-out develop (commitTreeUpdateRef)
    const casLeaseId = asLeaseId('lease_cas_msg');
    const casMount = await ops.mount({
      leaseId: casLeaseId,
      owner: { kind: 'work', workId: asWorkId('work_cas_msg') },
      workspaceId: asWorkspaceId('ws1'),
      strategy: 'worktree',
      branchName: 'work/cas-msg',
      targetBranch: 'develop',
    });
    expect(casMount.ok).toBe(true);
    if (!casMount.ok) return;

    writeFileSync(join(casMount.value.effectiveCwd, 'cas.txt'), 'cas\n');
    await git.snapshotCommit({ repo: casMount.value.effectiveCwd, message: 'chore: internal wip' });
    const casLand = await ops.land({
      leaseId: casLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      style: 'squash',
      targetBranch: 'develop',
      commitMessage: 'feat(custom): explicit landing message\n\nCustom body',
    });
    expect(casLand.ok).toBe(true);

    const casMsgRes = await proc.shellExec({ command: 'git log -1 --format=%B develop', cwd: repo });
    expect(casMsgRes.data?.stdout.trim()).toBe('feat(custom): explicit landing message\n\nCustom body');
    await ops.release({
      leaseId: casLeaseId,
      workspaceId: asWorkspaceId('ws1'),
      dirty: 'discard',
      deleteBranch: true,
    });
  });

  describe('never loses user work', () => {
    const wsId = asWorkspaceId('ws1');

    async function setup(mode: 'merge_local' | 'keep_branch' = 'merge_local') {
      const home = makeHome();
      const repo = join(home, 'repo');
      mkdirSync(repo, { recursive: true });
      writeFileSync(join(repo, 'a.txt'), 'base\n');
      const { proc } = await import('@nan-studio/sys-ops');
      const sh = async (command: string, cwd = repo) => {
        const res = await proc.shellExec({ command, cwd });
        return (res.data?.stdout ?? '').trim();
      };
      await sh(
        'git init -b main && git config user.name Test && git config user.email test@example.com && git config core.autocrlf false && git add -A && git commit -m init',
      );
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
              worktree: { baseDir: join(home, 'worktrees'), carry: 'none' },
              landing: { mode, style: 'squash' },
            },
          ],
        }),
      );
      const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
      const newOps = () => new DefaultWorkspaceOps(() => snap);
      const ops = newOps();
      const mount = async (id: string, branchName: string) => {
        const res = await ops.mount({
          leaseId: asLeaseId(id),
          owner: { kind: 'work', workId: asWorkId(id) },
          workspaceId: wsId,
          strategy: 'worktree',
          branchName,
          targetBranch: 'main',
        });
        if (!res.ok) throw new Error(res.error.message);
        return res.value;
      };
      const hasBranch = async (name: string) =>
        Boolean((await git.branches({ repo })).data?.branches.some((b) => b.name === name));
      return { home, repo, ops, newOps, mount, sh, hasBranch };
    }

    it('keeps the worktree when the snapshot before release fails', async () => {
      const { repo, ops, mount } = await setup();
      const m = await mount('l_hook', 'work/hook');
      writeFileSync(join(m.effectiveCwd, 'precious.txt'), 'uncommitted\n');
      writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      await expect(
        ops.release({
          leaseId: asLeaseId('l_hook'),
          workspaceId: wsId,
          dirty: 'snapshot',
          deleteBranch: false,
        }),
      ).rejects.toThrow('已保留工作目录');
      expect(existsSync(join(m.effectiveCwd, 'precious.txt'))).toBe(true);
    });

    it('never lands unresolved conflict markers, even when landing is retried', async () => {
      const { repo, ops, mount, sh } = await setup();
      const m = await mount('l_conflict', 'work/conflict');
      writeFileSync(join(m.effectiveCwd, 'a.txt'), 'from-worktree\n');
      writeFileSync(join(repo, 'a.txt'), 'from-main\n');
      await sh('git commit -am "main change"');
      const land = () =>
        ops.land({
          leaseId: asLeaseId('l_conflict'),
          workspaceId: wsId,
          style: 'squash',
          targetBranch: 'main',
          mount: m,
        });
      for (const res of [await land(), await land()])
        expect(res).toMatchObject({ ok: false, kind: 'conflict' });
      expect(await sh('git show main:a.txt')).toBe('from-main');

      writeFileSync(join(m.effectiveCwd, 'a.txt'), 'resolved\n');
      await sh('git add a.txt', m.effectiveCwd);
      expect(await land()).toMatchObject({ ok: true });
      expect(await sh('git show main:a.txt')).toBe('resolved');
    });

    it('does not delete a branch that existed before the mount', async () => {
      const { ops, mount, sh, hasBranch } = await setup();
      await sh('git branch feature/mine');
      const m = await mount('l_reuse', 'feature/mine');
      expect(m.repos[0]?.branchReused).toBe(true);
      await ops.release({
        leaseId: asLeaseId('l_reuse'),
        workspaceId: wsId,
        dirty: 'discard',
        deleteBranch: true,
      });
      expect(existsSync(m.effectiveCwd)).toBe(false);
      expect(await hasBranch('feature/mine')).toBe(true);
    });

    it('reports keepBranch when the landing mode leaves the result on the branch', async () => {
      const { ops, mount } = await setup('keep_branch');
      const m = await mount('l_keep', 'work/keep');
      writeFileSync(join(m.effectiveCwd, 'result.txt'), 'result\n');
      expect(
        await ops.land({
          leaseId: asLeaseId('l_keep'),
          workspaceId: wsId,
          style: 'squash',
          targetBranch: 'main',
          mount: m,
        }),
      ).toEqual({ ok: true, keepBranch: true });
    });

    it('only cleans real orphan worktrees and saves their changes first', async () => {
      const { home, newOps, mount, sh } = await setup();
      const victim = join(home, 'not-a-worktree');
      mkdirSync(victim);
      writeFileSync(join(victim, 'doc.txt'), 'important\n');
      const restarted = newOps();
      expect((await restarted.gcOrphan(victim, 'snapshot')).ok).toBe(false);
      expect(existsSync(join(victim, 'doc.txt'))).toBe(true);

      const m = await mount('l_orphan', 'work/orphan');
      writeFileSync(join(m.effectiveCwd, 'left.txt'), 'left behind\n');
      expect(await restarted.gcOrphan(m.effectiveCwd, 'snapshot')).toMatchObject({ ok: true });
      expect(existsSync(m.effectiveCwd)).toBe(false);
      expect(await sh('git show work/orphan:left.txt')).toBe('left behind');
    });
  });
});

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { ServerInfo } from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  asLeaseId,
  asPlanId,
  asRunId,
  asWorkId,
  asWorkspaceId,
  type PlanNodeId,
} from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox } from '@nan-studio/test-sandbox';
import { afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];

async function waitForServer(home: string, timeoutMs = 10_000): Promise<ServerInfo> {
  const p = join(home, 'server.json');
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(p)) {
      const info = JSON.parse(readFileSync(p, 'utf8')) as ServerInfo;
      const c = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
      const h = await c.hello();
      c.dispose();
      if (h.ok) return info;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server did not start at ${home}`);
}

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

describe('T3 E2E: gateway Run + fake engine, two-stage Lease diff, explicit Land', () => {
  it('mounts worktree lease, runs fake engine turn, inspects two-stage diff, and explicitly lands', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('app-repo', {
      initialFiles: { 'src/hello.txt': 'hello v1\n' },
    });

    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;

    const wsId = asWorkspaceId('ws-app');
    const wsJson = JSON.stringify({
      schemaVersion: 1,
      workspaces: [
        {
          id: wsId,
          title: 'App Repo',
          rootPath: repoDir,
          isolation: 'worktree',
          worktree: { baseDir: sb.worktreesDir, landingStyle: 'squash' },
        },
      ],
    });
    const putWs = await client.putConfig('workspaces', 'workspaces', wsJson, snap.value.workspacesEtag);
    expect(putWs.ok).toBe(true);

    const topo = await client.getWorkspaceTopology(wsId);
    expect(topo.ok).toBe(true);

    const runId = asRunId('run-e2e-1');
    const createRun = await client.dispatch({
      type: 'run.create',
      runId,
      agentId: ASSISTANT_AGENT_ID,
      workspaceId: wsId,
      title: 'Fake Engine Run',
    });
    expect(createRun.ok).toBe(true);

    const sendRun = await client.dispatch({
      type: 'run.send',
      runId,
      text: 'Summarize repository',
    });
    expect(sendRun.ok).toBe(true);

    for (let i = 0; i < 40; i++) {
      const r = await client.getRun(runId);
      if (r.ok && r.value.turns.length > 0 && r.value.status === 'idle') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const doneRun = await client.getRun(runId);
    expect(doneRun.ok).toBe(true);
    if (doneRun.ok) {
      expect(doneRun.value.turns[0]?.status).toBe('completed');
      const turnId = doneRun.value.turns[0]!.turnId;
      const tr = await client.getTranscript(turnId);
      expect(tr.ok).toBe(true);
    }

    const leaseId = asLeaseId('lease-e2e-1');
    const mountAck = await client.dispatch({
      type: 'lease.mount',
      leaseId,
      owner: { kind: 'run', runId },
      workspaceId: wsId,
      strategy: 'worktree',
    });
    expect(mountAck.ok).toBe(true);

    const waitForLease = async (status: 'mounted' | 'released') => {
      await expect
        .poll(() => client.getLease(leaseId), { timeout: 15_000, interval: 100 })
        .toMatchObject({ ok: true, value: { status } });
    };
    await waitForLease('mounted');
    const mounted = await client.getLease(leaseId);
    if (!mounted.ok || !mounted.value.mount) throw new Error('Missing mounted worktree');

    const wtFile = join(mounted.value.mount.effectiveCwd, 'src', 'hello.txt');
    writeFileSync(wtFile, 'hello v2 from lease\n', 'utf8');
    expect(readFileSync(join(repoDir, 'src', 'hello.txt'), 'utf8')).toBe('hello v1\n');

    const diffSummary = await client.getLeaseDiffSummary(leaseId);
    expect(diffSummary.ok).toBe(true);
    if (diffSummary.ok) {
      expect(diffSummary.value.files.some((f) => f.path.includes('hello.txt'))).toBe(true);
    }
    const diffFile = await client.getLeaseDiffFile(leaseId, 'src/hello.txt');
    expect(diffFile.ok).toBe(true);
    if (diffFile.ok) {
      expect(diffFile.value.patch).toContain('hello v2 from lease');
    }

    const landRes = await sb.spawnCli(['workspace', 'lease', 'land', leaseId, '--release', '--json']).wait();
    expect(landRes.code).toBe(0);

    await waitForLease('released');
    expect(readFileSync(join(repoDir, 'src', 'hello.txt'), 'utf8')).toBe('hello v2 from lease\n');

    client.dispose();
    await srv.kill();
  });

  it('[PLAN-P10] [PLAN-C05] forks from an empty plan and uses the selected worktree commit and landing target', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);
    const repo = await sb.createGitRepo('canvas-fork', { initialFiles: { 'baseline.txt': 'main' } });
    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({
      baseUrl: `http://${info.host}:${info.port}`,
      token: info.token,
    });
    try {
      const snap = await client.getConfigSnapshot();
      if (!snap.ok) throw new Error(snap.error.message);
      const workspaceId = asWorkspaceId('canvas_repo');
      const planId = asPlanId('canvas_fork');
      const config = await client.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          workspaces: [
            {
              id: workspaceId,
              title: 'Canvas',
              rootPath: repo,
              isolation: 'worktree',
              worktree: { baseDir: sb.worktreesDir, carry: 'none', defaultBaseBranch: 'main' },
            },
          ],
        }),
        snap.value.workspacesEtag,
      );
      expect(config.ok).toBe(true);
      expect(
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'workspace', workspaceId },
          defaultWorkspaceId: workspaceId,
          title: 'Fork test',
          goal: 'Verify branch origin',
        }),
      ).toMatchObject({ ok: true });
      const readPlan = async () => {
        const result = await client.getPlan(planId);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      };
      expect(await readPlan()).toMatchObject({ nodes: [], edges: [] });
      async function fork(branchName: string, baseBranch: string, parentNodeId?: PlanNodeId) {
        const result = await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'branch_fork',
          title: branchName,
          branchName,
          baseBranch,
          ...(parentNodeId ? { parentNodeId } : {}),
          draft: false,
        });
        if (!result.ok) throw new Error(result.error.message);
        const readFork = async () => (await readPlan()).nodes.find((n) => n.title === branchName);
        await expect
          .poll(readFork, { timeout: 15000 })
          .toMatchObject({ status: 'completed', baseBranch, targetBranch: baseBranch });
        const node = await readFork();
        if (node?.kind !== 'branch_fork' || !node.leaseId) throw new Error('Missing fork lease');
        const lease = await client.getLease(node.leaseId);
        if (!lease.ok || !lease.value.mount) throw new Error('Missing worktree');
        expect(lease.value.targetBranch).toBe(baseBranch);
        return { id: node.id, cwd: lease.value.mount.effectiveCwd };
      }
      const a = await fork('feature/a', 'main');
      expect((await readPlan()).edges).toEqual([]);
      writeFileSync(join(a.cwd, 'only-a.txt'), 'A');
      expect((await sb.runGit(a.cwd, ['add', 'only-a.txt'])).code).toBe(0);
      expect((await sb.runGit(a.cwd, ['commit', '-m', 'advance A'])).code).toBe(0);
      const b = await fork('feature/b', 'feature/a', a.id);
      expect((await readPlan()).edges).toMatchObject([{ from: a.id, to: b.id }]);
      expect(readFileSync(join(b.cwd, 'only-a.txt'), 'utf8')).toBe('A');
      expect(existsSync(join(repo, 'only-a.txt'))).toBe(false);
    } finally {
      client.dispose();
      await srv.kill();
    }
  }, 45000);

  it('enforces tree branch inheritance, locks child Work targetBranch to Plan branch, allows unlocked target change, and performs ordinary merge + auto-cleanup', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('tree-repo', {
      initialFiles: { 'app.txt': 'v1\n' },
    });
    expect((await sb.runGit(repoDir, ['branch', 'develop'])).code).toBe(0);

    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;

    const wsId = asWorkspaceId('ws_tree');
    await client.putConfig(
      'workspaces',
      'workspaces',
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [
          {
            id: wsId,
            title: 'Tree Repo',
            rootPath: repoDir,
            isolation: 'worktree',
            worktree: { baseDir: sb.worktreesDir, carry: 'none' },
          },
        ],
      }),
      snap.value.workspacesEtag,
    );

    const branchesRes = await client.getWorkspaceBranches(wsId);
    expect(branchesRes.ok).toBe(true);
    if (branchesRes.ok) {
      expect(branchesRes.value.branches.some((b) => b.name === 'main')).toBe(true);
      expect(branchesRes.value.branches.some((b) => b.name === 'develop')).toBe(true);
    }

    // 1. Create Plan and mount Plan branch plan/tree-1
    const planId = asPlanId('plan-tree-1');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'workspace', workspaceId: wsId },
          defaultWorkspaceId: wsId,
          title: 'Tree Plan',
          goal: 'Verify tree branch inheritance',
          canvasIsolation: 'parallel',
        })
      ).ok,
    ).toBe(true);

    const planLeaseId = asLeaseId('lease-plan-tree');
    expect(
      (
        await client.dispatch({
          type: 'lease.mount',
          leaseId: planLeaseId,
          owner: { kind: 'plan', planId },
          workspaceId: wsId,
          strategy: 'worktree',
          branchName: 'plan/tree-1',
          targetBranch: 'main',
        })
      ).ok,
    ).toBe(true);

    for (let i = 0; i < 40; i++) {
      const l = await client.getLease(planLeaseId);
      if (l.ok && l.value.status === 'mounted') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const planLeaseMounted = await client.getLease(planLeaseId);
    expect(planLeaseMounted.ok).toBe(true);
    if (!planLeaseMounted.ok || !planLeaseMounted.value.mount) return;
    expect(planLeaseMounted.value.branchName).toBe('plan/tree-1');
    expect(planLeaseMounted.value.targetBranch).toBe('main');
    expect(planLeaseMounted.value.targetBranchLocked).toBe(false);

    // Plan branch is unlocked -> can change targetBranch to develop and back to main
    expect(
      (
        await client.dispatch({
          type: 'lease.set_target_branch',
          leaseId: planLeaseId,
          seenSeq: planLeaseMounted.value.lastSeq,
          targetBranch: 'develop',
        })
      ).ok,
    ).toBe(true);
    const planLeaseAfterTarget = await client.getLease(planLeaseId);
    expect(planLeaseAfterTarget.ok && planLeaseAfterTarget.value.targetBranch).toBe('develop');
    expect(
      (
        await client.dispatch({
          type: 'lease.set_target_branch',
          leaseId: planLeaseId,
          seenSeq: planLeaseAfterTarget.ok ? planLeaseAfterTarget.value.lastSeq : 1,
          targetBranch: 'main',
        })
      ).ok,
    ).toBe(true);

    // 2. Add child Work under this branched Plan (GIT-M07: child work shares parent branch by default),
    // then explicitly mount a child Work branch from plan/tree-1 and verify targetBranch locks to parent.
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: 'Child Feature',
          goal: 'Implement feature',
          workspaceId: wsId,
          draft: false,
        })
      ).ok,
    ).toBe(true);

    let childWorkId: string | undefined;
    for (let i = 0; i < 60; i++) {
      const pRes = await client.getPlan(planId);
      if (pRes.ok) {
        const wNode = pRes.value.nodes.find((n) => n.kind === 'work' && n.workId);
        if (wNode && wNode.kind === 'work' && wNode.workId) {
          childWorkId = wNode.workId;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(childWorkId).toBeDefined();
    if (!childWorkId) return;

    expect(
      (
        await client.dispatch({
          type: 'lease.mount',
          owner: { kind: 'work', workId: childWorkId as never },
          workspaceId: wsId,
          strategy: 'worktree',
          parent: {
            leaseId: planLeaseId,
            forkId: 'fork' as never,
            branch: 'plan/tree-1',
          },
          branchName: 'work/child-tree-1',
          targetBranch: 'plan/tree-1',
          parentBranch: 'plan/tree-1',
          targetBranchLocked: true,
        })
      ).ok,
    ).toBe(true);

    let childLeaseId: ReturnType<typeof asLeaseId> | undefined;
    for (let i = 0; i < 60; i++) {
      const leasesRes = await client.listLeases();
      if (leasesRes.ok) {
        const found = leasesRes.value.find(
          (l) => l.owner.kind === 'work' && l.status === 'mounted' && l.workspaceId === wsId,
        );
        if (found) {
          childLeaseId = found.id;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(childLeaseId).toBeDefined();
    if (!childLeaseId) return;

    const childLease = await client.getLease(childLeaseId);
    expect(childLease.ok).toBe(true);
    if (!childLease.ok || !childLease.value.mount) return;
    expect(childLease.value.branchName?.startsWith('work/')).toBe(true);
    expect(childLease.value.parentBranch).toBe('plan/tree-1');
    expect(childLease.value.targetBranch).toBe('plan/tree-1');
    expect(childLease.value.targetBranchLocked).toBe(true);

    // 3. Reject changing child Work targetBranch to main or bypassing via lease.land(targetBranch: 'main')
    const lockedSet = await client.dispatch({
      type: 'lease.set_target_branch',
      leaseId: childLeaseId,
      seenSeq: childLease.value.lastSeq,
      targetBranch: 'main',
    });
    expect(lockedSet.ok).toBe(false);
    if (!lockedSet.ok) expect(lockedSet.error.code).toBe('TARGET_BRANCH_LOCKED');

    const lockedBypassLand = await client.dispatch({
      type: 'lease.land',
      leaseId: childLeaseId,
      seenSeq: childLease.value.lastSeq,
      targetBranch: 'main',
    });
    expect(lockedBypassLand.ok).toBe(false);
    if (!lockedBypassLand.ok) expect(lockedBypassLand.error.code).toBe('TARGET_BRANCH_LOCKED');

    // Commit in child worktree -> check live ahead/behind via GET /api/leases
    writeFileSync(join(childLease.value.mount.effectiveCwd, 'child.txt'), 'from child\n', 'utf8');
    expect((await sb.runGit(childLease.value.mount.effectiveCwd, ['add', '-A'])).code).toBe(0);
    expect(
      (await sb.runGit(childLease.value.mount.effectiveCwd, ['commit', '-m', 'child feat commit'])).code,
    ).toBe(0);

    const leasesWithMetrics = await client.listLeases();
    expect(leasesWithMetrics.ok).toBe(true);
    if (leasesWithMetrics.ok) {
      const item = leasesWithMetrics.value.find((l) => l.id === childLeaseId);
      expect(item?.ahead).toBe(1);
      expect(item?.behind).toBe(0);
    }

    // Cannot merge Plan branch while child Work branch is still active
    const planLeaseCur = await client.getLease(planLeaseId);
    const blockedPlanLand = await client.dispatch({
      type: 'lease.land',
      leaseId: planLeaseId,
      seenSeq: planLeaseCur.ok ? planLeaseCur.value.lastSeq : 1,
    });
    expect(blockedPlanLand.ok).toBe(false);
    if (!blockedPlanLand.ok) expect(blockedPlanLand.error.code).toBe('ISOLATION_SWITCH_BLOCKED');

    // 4. Merge child Work into plan/tree-1 (default ordinary merge + auto-cleanup)
    const childSeq = (await client.getLease(childLeaseId)).ok
      ? ((await client.getLease(childLeaseId)) as { ok: true; value: { lastSeq: number } }).value.lastSeq
      : 1;
    expect(
      (
        await client.dispatch({
          type: 'lease.land',
          leaseId: childLeaseId,
          seenSeq: childSeq,
        })
      ).ok,
    ).toBe(true);

    for (let i = 0; i < 40; i++) {
      const l = await client.getLease(childLeaseId);
      if (l.ok && l.value.status === 'released') break;
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(existsSync(childLease.value.mount.effectiveCwd)).toBe(false);
    expect(
      readFileSync(join(planLeaseMounted.value.mount.effectiveCwd, 'child.txt'), 'utf8').replace(
        /\r\n/g,
        '\n',
      ),
    ).toBe('from child\n');

    // 5. Merge plan/tree-1 into main (default squash + auto-cleanup, clean commit message without Merge branch noise)
    const planSeq2 = (await client.getLease(planLeaseId)).ok
      ? ((await client.getLease(planLeaseId)) as { ok: true; value: { lastSeq: number } }).value.lastSeq
      : 1;
    expect(
      (
        await client.dispatch({
          type: 'lease.land',
          leaseId: planLeaseId,
          seenSeq: planSeq2,
        })
      ).ok,
    ).toBe(true);

    for (let i = 0; i < 40; i++) {
      const l = await client.getLease(planLeaseId);
      if (l.ok && l.value.status === 'released') break;
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(existsSync(planLeaseMounted.value.mount.effectiveCwd)).toBe(false);
    expect(readFileSync(join(repoDir, 'child.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('from child\n');
    const mainLogRes = await sb.runGit(repoDir, ['log', '-n', '1', '--format=%B']);
    expect(mainLogRes.code).toBe(0);
    expect(mainLogRes.stdout).toContain('Tree Plan');
    expect(mainLogRes.stdout).toContain('Child Feature');
    expect(mainLogRes.stdout).toContain('child.txt (+1/-0)');
    expect(mainLogRes.stdout).not.toContain("Merge branch 'plan/tree-1'");

    // 6. Standalone Work (not under a Plan) -> unlocked and can switch targetBranch to develop
    const standaloneWorkId = asWorkId('work-no-plan-branch');
    const freeChildLeaseId = asLeaseId('lease-work-free');
    expect(
      (
        await client.dispatch({
          type: 'lease.mount',
          leaseId: freeChildLeaseId,
          owner: { kind: 'work', workId: standaloneWorkId },
          workspaceId: wsId,
          strategy: 'worktree',
          branchName: 'work/direct-to-develop',
          targetBranch: 'main',
        })
      ).ok,
    ).toBe(true);

    for (let i = 0; i < 60; i++) {
      const l = await client.getLease(freeChildLeaseId);
      if (l.ok && l.value.status === 'mounted') break;
      await new Promise((r) => setTimeout(r, 80));
    }

    const freeChild = await client.getLease(freeChildLeaseId);
    expect(freeChild.ok).toBe(true);
    if (!freeChild.ok || !freeChild.value.mount) return;
    expect(freeChild.value.targetBranchLocked).toBe(false);

    expect(
      (
        await client.dispatch({
          type: 'lease.set_target_branch',
          leaseId: freeChildLeaseId,
          seenSeq: freeChild.value.lastSeq,
          targetBranch: 'develop',
        })
      ).ok,
    ).toBe(true);
    await new Promise((r) => setTimeout(r, 150));
    writeFileSync(join(freeChild.value.mount.effectiveCwd, 'dev-only.txt'), 'for develop\n', 'utf8');
    let addRes = await sb.runGit(freeChild.value.mount.effectiveCwd, ['add', '-A']);
    for (let i = 0; i < 5 && addRes.code === 128; i++) {
      await new Promise((r) => setTimeout(r, 120));
      addRes = await sb.runGit(freeChild.value.mount.effectiveCwd, ['add', '-A']);
    }
    expect(addRes.code, addRes.stderr).toBe(0);
    let commitRes = await sb.runGit(freeChild.value.mount.effectiveCwd, ['commit', '-m', 'develop feat']);
    for (let i = 0; i < 5 && commitRes.code === 128; i++) {
      await new Promise((r) => setTimeout(r, 120));
      commitRes = await sb.runGit(freeChild.value.mount.effectiveCwd, ['commit', '-m', 'develop feat']);
    }
    expect(commitRes.code, commitRes.stderr).toBe(0);

    const freeChildSeq = (await client.getLease(freeChildLeaseId)).ok
      ? ((await client.getLease(freeChildLeaseId)) as { ok: true; value: { lastSeq: number } }).value.lastSeq
      : 1;
    expect(
      (
        await client.dispatch({
          type: 'lease.land',
          leaseId: freeChildLeaseId,
          seenSeq: freeChildSeq,
        })
      ).ok,
    ).toBe(true);
    for (let i = 0; i < 40; i++) {
      const l = await client.getLease(freeChildLeaseId);
      if (l.ok && l.value.status === 'released') break;
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(existsSync(freeChild.value.mount.effectiveCwd)).toBe(false);
    const devFileRes = await sb.runGit(repoDir, ['show', 'develop:dev-only.txt']);
    expect(devFileRes.code).toBe(0);
    expect(devFileRes.stdout).toBe('for develop\n');
    expect(existsSync(join(repoDir, 'dev-only.txt'))).toBe(false);

    client.dispose();
    await srv.kill();
  });
});

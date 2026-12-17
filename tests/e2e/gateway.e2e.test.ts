import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { ServerInfo } from '@nan-studio/protocol';
import { ASSISTANT_AGENT_ID, asLeaseId, asRunId, asWorkspaceId } from '@nan-studio/protocol';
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

    for (let i = 0; i < 40; i++) {
      const l = await client.getLease(leaseId);
      if (l.ok && l.value.status === 'mounted') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const mounted = await client.getLease(leaseId);
    expect(mounted.ok).toBe(true);
    if (!mounted.ok || !mounted.value.mount) return;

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

    for (let i = 0; i < 40; i++) {
      const l = await client.getLease(leaseId);
      if (l.ok && l.value.status === 'released') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(readFileSync(join(repoDir, 'src', 'hello.txt'), 'utf8')).toBe('hello v2 from lease\n');

    client.dispose();
    await srv.kill();
  });
});

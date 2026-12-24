import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { PlanState, ServerInfo } from '@nan-studio/protocol';
import { asPlanId, asWorkId } from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox } from '@nan-studio/test-sandbox';
import { afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];

async function waitForServer(home: string, timeoutMs = 12_000): Promise<ServerInfo> {
  const p = join(home, 'server.json');
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(p)) {
      try {
        const info = JSON.parse(readFileSync(p, 'utf8')) as ServerInfo;
        const c = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });
        const h = await c.hello();
        c.dispose();
        if (h.ok) return info;
      } catch {
        // retry
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server failed at ${home}`);
}

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

describe('T3 E2E: dogfood workspace register, idempotent rich seed, templates, web deep-link', () => {
  it('registers self-host workspace, seeds idempotently, creates template Plan, and mints deep-link web URL', async () => {
    const sb = createTestSandbox({ channel: 'test', fakeEngines: true });
    sandboxes.push(sb);

    const repoDir = await sb.createGitRepo('nan-self-repo', {
      initialFiles: { 'README.md': '# NaN-Studio\n' },
    });

    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    // 1. workspace register
    const regRes = await sb
      .spawnCli(['workspace', 'register', 'nan-studio-self', '--path', repoDir, '--json'])
      .wait();
    expect(regRes.code).toBe(0);
    const regData = JSON.parse(regRes.stdout) as {
      ok: boolean;
      data: { workspace: { id: string; isolation: string }; topology: { kind: string }; created: boolean };
    };
    expect(regData.ok).toBe(true);
    expect(regData.data.workspace.id).toBe('nan-studio-self');
    expect(regData.data.workspace.isolation).toBe('worktree');
    expect(regData.data.topology.kind).toBe('single_git');
    expect(regData.data.created).toBe(true);

    // 2. dogfood seed (first run)
    const seed1 = await sb.spawnCli(['dogfood', 'seed', '--repo', repoDir, '--json']).wait();
    expect(seed1.code).toBe(0);
    const seed1Data = JSON.parse(seed1.stdout) as {
      ok: boolean;
      data: { planId: string; workId: string; skipped: boolean; gitReady: boolean };
    };
    expect(seed1Data.ok).toBe(true);
    expect(seed1Data.data.planId).toBe('self-host-boot');
    expect(seed1Data.data.workId).toBe('work-self-host-gate');
    expect(seed1Data.data.skipped).toBe(false);
    expect(seed1Data.data.gitReady).toBe(true);

    // Verify seeded Plan structure (2 draft works + 1 wait + 1 draft join = 4 nodes)
    const cRes = await client.getPlan(asPlanId('self-host-boot'));
    expect(cRes.ok).toBe(true);
    const seededPlan: PlanState | undefined = cRes.ok ? cRes.value : undefined;
    expect(seededPlan?.nodes.map((n) => n.kind).sort()).toEqual(['join', 'wait', 'work', 'work']);
    expect(seededPlan?.nodes.some((n) => n.kind === 'wait')).toBe(true);
    expect(seededPlan?.nodes.some((n) => n.kind === 'join' && n.draft)).toBe(true);

    const wRes = await client.getWork(asWorkId('work-self-host-gate'));
    expect(wRes.ok).toBe(true);

    // 3. dogfood seed (second run must be idempotent)
    const seed2 = await sb.spawnCli(['dogfood', 'seed', '--repo', repoDir, '--json']).wait();
    expect(seed2.code).toBe(0);
    const seed2Data = JSON.parse(seed2.stdout) as { ok: boolean; data: { skipped: boolean } };
    expect(seed2Data.data.skipped).toBe(true);

    const plansAfterReseed = await client.listPlans();
    expect(plansAfterReseed.ok).toBe(true);
    if (plansAfterReseed.ok) {
      expect(plansAfterReseed.value.length).toBe(1);
    }

    // 4. dogfood templates & new
    const tplRes = await sb.spawnCli(['dogfood', 'templates', '--json']).wait();
    expect(tplRes.code).toBe(0);
    const tplList = JSON.parse(tplRes.stdout) as { ok: boolean; data: readonly { id: string }[] };
    expect(tplList.data.map((t) => t.id)).toEqual(['self/fix-bug', 'self/feat-slice', 'self/review-batch']);

    const newRes = await sb
      .spawnCli(['dogfood', 'new', '--template', 'self/fix-bug', '--title', 'Fix latch test', '--json'])
      .wait();
    expect(newRes.code).toBe(0);
    const newData = JSON.parse(newRes.stdout) as {
      ok: boolean;
      data: { planId: string; templateId: string };
    };
    expect(newData.ok).toBe(true);
    expect(newData.data.templateId).toBe('self/fix-bug');

    const plansAfterNew = await client.listPlans();
    expect(plansAfterNew.ok && plansAfterNew.value.length).toBe(2);

    // 5. web --next deep-link
    const webRes = await sb.spawnCli(['web', '--next', '/?view=canvas&plan=self-host-boot', '--json']).wait();
    expect(webRes.code).toBe(0);
    const webData = JSON.parse(webRes.stdout) as { ok: boolean; data: { url: string; next: string } };
    expect(webData.data.next).toBe('/?view=canvas&plan=self-host-boot');
    expect(webData.data.url).toContain('next=%2F%3Fview%3Dcanvas%26plan%3Dself-host-boot');

    client.dispose();
    await srv.kill();
  });
});

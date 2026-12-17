import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { ServerInfo } from '@nan-studio/protocol';
import { asFederatedNodeId, asNodeId, asWorkId, asWorkspaceId } from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox } from '@nan-studio/test-sandbox';
import { type Browser, chromium } from 'playwright';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];
let browser: Browser | null = null;

async function getBrowser(): Promise<Browser> {
  if (browser) return browser;
  for (const ch of ['chrome', 'msedge'] as const) {
    try {
      browser = await chromium.launch({ channel: ch, headless: true });
      return browser;
    } catch {
      // try next channel
    }
  }
  browser = await chromium.launch({ headless: true });
  return browser;
}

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
  throw new Error(`Server not ready at ${home}`);
}

async function mintRedeemUrl(info: ServerInfo): Promise<string> {
  const baseUrl = `http://${info.host}:${info.port}`;
  const res = await fetch(`${baseUrl}/api/auth/ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${info.token}` },
  });
  const { ticket } = (await res.json()) as { ticket: string };
  return `${baseUrl}/auth/redeem?ticket=${encodeURIComponent(ticket)}`;
}

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

afterAll(async () => {
  if (browser) {
    await browser.close();
    browser = null;
  }
});

describe('T4 Web Playwright: 1-Hub + 2-Node Federation UI, Proxied Remote Diff, Offline Transition', () => {
  it('shows Federation control plane on Hub, opens remote two-stage Diff via proxy, and reflects Node offline status', async () => {
    const sbHub = createTestSandbox({ channel: 'test' });
    const sbNodeA = createTestSandbox({ channel: 'test' });
    const sbNodeB = createTestSandbox({ channel: 'test' });
    sandboxes.push(sbHub, sbNodeA, sbNodeB);

    const repoA = await sbNodeA.createGitRepo('web-node-a', {
      initialFiles: { 'service.ts': 'export const rate = 1;\n' },
    });
    const repoB = await sbNodeB.createGitRepo('web-node-b', {
      initialFiles: { 'worker.ts': 'export const ok = true;\n' },
    });

    const hubSrv = sbHub.spawnServer({
      args: ['--federated-bind', '--roles', 'hub', '--node-id', 'hub-web', '--join-token', 'web-tok-1'],
    });
    const hubInfo = await waitForServer(sbHub.home);
    const hubBase = `http://${hubInfo.host}:${hubInfo.port}`;
    const hubClient = new RemoteStudioClient({ baseUrl: hubBase, token: hubInfo.token });

    const nodeASrv = sbNodeA.spawnServer({
      args: [
        '--federated-bind',
        '--roles',
        'node',
        '--node-id',
        'node-a',
        '--hub-url',
        hubBase,
        '--join-token',
        'web-tok-1',
      ],
    });
    const nodeAInfo = await waitForServer(sbNodeA.home);
    const nodeAClient = new RemoteStudioClient({
      baseUrl: `http://${nodeAInfo.host}:${nodeAInfo.port}`,
      token: nodeAInfo.token,
    });

    const nodeBSrv = sbNodeB.spawnServer({
      args: [
        '--federated-bind',
        '--roles',
        'node',
        '--node-id',
        'node-b',
        '--hub-url',
        hubBase,
        '--join-token',
        'web-tok-1',
      ],
    });
    const nodeBInfo = await waitForServer(sbNodeB.home);
    const nodeBClient = new RemoteStudioClient({
      baseUrl: `http://${nodeBInfo.host}:${nodeBInfo.port}`,
      token: nodeBInfo.token,
    });

    const snapA = await nodeAClient.getConfigSnapshot();
    if (snapA.ok) {
      await nodeAClient.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          workspaces: [
            { id: asWorkspaceId('ws-a'), title: 'Node A Service', rootPath: repoA, isolation: 'direct' },
          ],
        }),
        snapA.value.workspacesEtag,
      );
    }
    const snapB = await nodeBClient.getConfigSnapshot();
    if (snapB.ok) {
      await nodeBClient.putConfig(
        'workspaces',
        'workspaces',
        JSON.stringify({
          schemaVersion: 1,
          workspaces: [
            { id: asWorkspaceId('ws-b'), title: 'Node B Worker', rootPath: repoB, isolation: 'direct' },
          ],
        }),
        snapB.value.workspacesEtag,
      );
    }

    const workA = asWorkId('fed-web-a');
    await hubClient.dispatchFederated({
      targetNodeId: asFederatedNodeId('node-a'),
      idempotencyKey: 'fed-web-1',
      command: {
        type: 'work.create',
        workId: workA,
        title: 'Remote Service Change',
        goal: 'Bump rate constant',
        source: {
          kind: 'linear',
          steps: [
            {
              kind: 'task',
              id: asNodeId('s1'),
              name: 'Step',
              executor: { kind: 'simulated' },
              workspace: 'ws-a',
            },
          ],
        },
      },
    });
    writeFileSync(join(repoA, 'service.ts'), 'export const rate = 99;\n', 'utf8');
    await fetch(`${hubBase}/api/federation/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${hubInfo.token}` },
    });

    const b = await getBrowser();
    const ctx = await b.newContext();
    const page = await ctx.newPage();

    await page.goto(await mintRedeemUrl(hubInfo), { waitUntil: 'networkidle' });
    await page.getByTestId('nav-federation').waitFor({ state: 'visible' });
    await page.getByTestId('nav-federation').click();

    await page.getByTestId('fed-member-node-a').waitFor({ state: 'visible' });
    await page.getByTestId('fed-member-node-b').waitFor({ state: 'visible' });
    expect(await page.getByTestId('fed-member-status-node-a').textContent()).toBe('online');
    expect(await page.getByTestId('fed-member-status-node-b').textContent()).toBe('online');

    // Open remote Work & two-stage Diff via Hub proxy
    await page.getByTestId(`fed-work-btn-${workA}`).click();
    await page.getByTestId('fed-diff-file-row').first().waitFor({ state: 'visible' });
    await page.getByTestId('fed-diff-file-row').first().click();
    await page.getByTestId('fed-diff-patch').waitFor({ state: 'visible' });
    expect(await page.getByTestId('fed-diff-patch').textContent()).toContain('export const rate = 99');

    // Kill node-b and sync twice -> UI reflects offline status
    nodeBClient.dispose();
    await nodeBSrv.kill();
    await page.getByTestId('fed-sync-btn').click();
    await page.waitForTimeout(200);
    await page.getByTestId('fed-sync-btn').click();
    await page.waitForTimeout(200);
    expect(await page.getByTestId('fed-member-status-node-b').textContent()).toBe('offline');

    await ctx.close();
    nodeAClient.dispose();
    hubClient.dispose();
    await nodeASrv.kill();
    await hubSrv.kill();
  });
});

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { ServerInfo } from '@nan-studio/protocol';
import { createTestSandbox, type TestSandbox } from '@nan-studio/test-sandbox';
import { afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];

async function waitForServer(home: string, timeoutMs = 10_000): Promise<ServerInfo> {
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
  throw new Error(`Server failed to become ready at ${home}`);
}

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

describe('T3 E2E: server lifecycle, studio.lock, idle restart, successor handoff', () => {
  it('enforces studio.lock uniqueness, clean shutdown, idle restart/cancel, and successor startup', async () => {
    const sb = createTestSandbox({ channel: 'test' });
    sandboxes.push(sb);

    const srv1 = sb.spawnServer();
    const info1 = await waitForServer(sb.home);
    expect(info1.federatedBind).toBe(false);

    const srvDup = sb.spawnServer();
    const dupRes = await srvDup.wait();
    expect(dupRes.code).not.toBe(0);

    const baseUrl = `http://${info1.host}:${info1.port}`;
    const cancelRes = await fetch(`${baseUrl}/api/admin/restart/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info1.token}` },
    });
    expect(cancelRes.status).toBe(200);

    const restartRes = await fetch(`${baseUrl}/api/admin/restart`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${info1.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ when: 'idle' }),
    });
    expect(restartRes.status).toBe(200);

    const exit1 = await srv1.wait();
    expect(exit1.code).toBe(75);
    expect(existsSync(join(sb.home, 'server.json'))).toBe(false);

    const srv2 = sb.spawnServer({ args: ['--successor-of', String(info1.pid)] });
    const info2 = await waitForServer(sb.home);
    expect(info2.pid).not.toBe(info1.pid);

    await srv2.kill();
  });
});

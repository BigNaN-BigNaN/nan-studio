import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createTestSandbox, type TestSandbox, waitForServer } from '@nan-studio/test-sandbox';
import { afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];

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
    const info1 = await waitForServer(sb.home, { pid: srv1.pid });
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

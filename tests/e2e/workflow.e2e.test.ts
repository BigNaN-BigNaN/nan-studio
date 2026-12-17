import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { ServerInfo } from '@nan-studio/protocol';
import { asNodeId, asWorkId } from '@nan-studio/protocol';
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
  throw new Error(`Server did not become ready at ${home}`);
}

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

describe('T3 E2E: workflow execution, gate approve/reject, decision-chain, export', () => {
  it('runs a gated linear workflow end-to-end with reject feedback then approval and export', async () => {
    const sb = createTestSandbox({ channel: 'test' });
    sandboxes.push(sb);

    const srv = sb.spawnServer();
    const info = await waitForServer(sb.home);
    const client = new RemoteStudioClient({ baseUrl: `http://${info.host}:${info.port}`, token: info.token });

    const flowFile = join(sb.root, 'flow.json');
    writeFileSync(
      flowFile,
      JSON.stringify({
        kind: 'linear',
        steps: [
          { kind: 'task', id: 'build', name: 'Build Step', executor: { kind: 'simulated' } },
          { kind: 'gate', id: 'review_gate', name: 'Human Review Gate', gate: { form: 'report' } },
        ],
      }),
      'utf8',
    );

    const workId = asWorkId('e2e-wf-1');
    const createCli = await sb
      .spawnCli([
        'work',
        'create',
        '--id',
        workId,
        '--title',
        'E2E Gated Flow',
        '--flow-file',
        flowFile,
        '--json',
      ])
      .wait();
    expect(createCli.code).toBe(0);
    expect(JSON.parse(createCli.stdout).ok).toBe(true);

    const startCli = await sb.spawnCli(['work', 'start', workId, '--json']).wait();
    expect(startCli.code).toBe(0);

    for (let i = 0; i < 40; i++) {
      const w = await client.getWork(workId);
      if (w.ok && w.value.status === 'awaiting_approval') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const atGate = await client.getWork(workId);
    expect(atGate.ok).toBe(true);
    if (atGate.ok) {
      expect(atGate.value.status).toBe('awaiting_approval');
    }

    const rej = await sb
      .spawnCli([
        'work',
        'reject',
        workId,
        'review_gate',
        '--target',
        'build',
        '--reason',
        'Need cleaner build',
        '--json',
      ])
      .wait();
    expect(rej.code).toBe(0);

    for (let i = 0; i < 40; i++) {
      const w = await client.getWork(workId);
      if (w.ok && w.value.status === 'awaiting_approval' && w.value.nodes[asNodeId('build')]?.attempt === 2) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    const app = await sb
      .spawnCli(['work', 'approve', workId, 'review_gate', '--comment', 'Ship it', '--json'])
      .wait();
    expect(app.code).toBe(0);

    for (let i = 0; i < 40; i++) {
      const w = await client.getWork(workId);
      if (w.ok && w.value.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const done = await client.getWork(workId);
    expect(done.ok).toBe(true);
    if (done.ok) {
      expect(done.value.status).toBe('completed');
    }

    const dc = await client.getDecisionChain(workId);
    expect(dc.ok).toBe(true);
    if (dc.ok) {
      expect(dc.value.some((item) => item.kind === 'approved')).toBe(true);
    }

    const exp = await sb.spawnCli(['work', 'export', workId, '--json']).wait();
    expect(exp.code).toBe(0);
    const expJson = JSON.parse(exp.stdout) as { ok: boolean; data: { outFile: string; eventCount: number } };
    expect(expJson.ok).toBe(true);
    expect(expJson.data.eventCount).toBeGreaterThanOrEqual(4);
    expect(existsSync(expJson.data.outFile)).toBe(true);

    client.dispose();
    await srv.kill();
  });
});

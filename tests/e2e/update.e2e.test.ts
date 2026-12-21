import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestSandbox, type TestSandbox } from '@nan-studio/test-sandbox';
import { afterEach, describe, expect, it } from 'vitest';

const sandboxes: TestSandbox[] = [];

afterEach(async () => {
  while (sandboxes.length > 0) {
    await sandboxes.pop()!.dispose();
  }
});

describe('T3 E2E: nan update prod-only guard, 24h version check cache, and detached swap', () => {
  it('blocks update in dev channel, caches version check in prod, and swaps bundle + writes update-result.json', async () => {
    const devSb = createTestSandbox({ channel: 'dev' });
    sandboxes.push(devSb);

    const devBlocked = await devSb.spawnCli(['update', 'apply', '--json']).wait();
    expect(devBlocked.code).toBe(3);
    expect(JSON.parse(devBlocked.stdout).error.code).toBe('FORBIDDEN');

    const prodSb = createTestSandbox({ channel: 'prod' });
    sandboxes.push(prodSb);

    const check1 = await prodSb.spawnCli(['update', 'check', '--latest-version', '99.0.0', '--json']).wait();
    expect(check1.code).toBe(0);
    const j1 = JSON.parse(check1.stdout) as { ok: boolean; data: { available: boolean; fromCache: boolean } };
    expect(j1.data.available).toBe(true);
    expect(j1.data.fromCache).toBe(false);

    const check2 = await prodSb.spawnCli(['update', 'check', '--json']).wait();
    expect(check2.code).toBe(0);
    expect(JSON.parse(check2.stdout).data.fromCache).toBe(true);

    // Prepare fake bundle swap directories
    const fromBundle = join(prodSb.root, 'new-bundle');
    const targetDir = join(prodSb.npmGlobalDir, 'nan-pkg');
    mkdirSync(fromBundle, { recursive: true });
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(join(fromBundle, 'marker.txt'), 'v99.0.0-updated', 'utf8');

    const upd = await prodSb
      .spawnCli([
        'update',
        'apply',
        '--from-bundle',
        fromBundle,
        '--target-dir',
        targetDir,
        '--to-version',
        '99.0.0',
        '--json',
      ])
      .wait();
    expect(upd.code).toBe(0);
    expect(JSON.parse(upd.stdout).data.status).toBe('scheduled');

    // Wait for detached updater script to swap bundle and write update-result.json
    const resultPath = join(prodSb.home, 'update-result.json');
    for (let i = 0; i < 40; i++) {
      if (existsSync(resultPath) && existsSync(join(targetDir, 'marker.txt'))) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(existsSync(join(targetDir, 'marker.txt'))).toBe(true);
    expect(readFileSync(join(targetDir, 'marker.txt'), 'utf8')).toBe('v99.0.0-updated');
    const resJson = JSON.parse(readFileSync(resultPath, 'utf8')) as { ok: boolean; toVersion: string };
    expect(resJson.ok).toBe(true);
    expect(resJson.toVersion).toBe('99.0.0');
  });
});

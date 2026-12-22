import { resolve } from 'node:path';
import { createTestSandbox } from '@nan-studio/test-sandbox';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT = resolve(ROOT, 'scripts/ux-browser.ts');

describe('ux:browser CLI safety guards', () => {
  it('[REL-D02] prints sandbox usage and hard-blocks prod port 47120 and ~/.ns home', async () => {
    const sb = await createTestSandbox({ channel: 'test' });
    try {
      const help = await sb.spawnNode(SCRIPT, ['--help'], { cwd: ROOT }).wait();
      expect(help.code).toBe(0);
      expect(help.stdout).toContain('--sandbox');
      expect(help.stdout).toContain('dev-47220');

      const blockPort = await sb
        .spawnNode(SCRIPT, ['start', '--url', 'http://127.0.0.1:47120'], { cwd: ROOT })
        .wait();
      expect(blockPort.code).not.toBe(0);
      expect(blockPort.stderr).toContain('47120');

      const prodHome = resolve(sb.home, '.ns');
      const blockHome = await sb
        .spawnNode(SCRIPT, ['start', '--dev', '--home', prodHome], { cwd: ROOT })
        .wait();
      expect(blockHome.code).not.toBe(0);
      expect(blockHome.stderr).toContain('.ns');
    } finally {
      await sb.dispose();
    }
  });
});

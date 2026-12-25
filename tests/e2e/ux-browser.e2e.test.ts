import { once } from 'node:events';
import { resolve } from 'node:path';
import { createTestSandbox } from '@nan-studio/test-sandbox';
import { describe, expect, it, vi } from 'vitest';
import { startSandboxServer } from '../../scripts/ux-browser.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT = resolve(ROOT, 'scripts/ux-browser.ts');

describe('ux:browser CLI safety guards', () => {
  it('[REL-D02] starts an isolated sandbox from an agent with another channel credential', async () => {
    const sb = createTestSandbox();
    vi.stubEnv('NAN_STUDIO_CRED_CHANNEL', 'prod');
    vi.stubEnv('NAN_STUDIO_TOKEN', 'fixture-token');
    try {
      const { child, info } = await startSandboxServer(sb.home);
      try {
        expect(info.build.channel).toBe('test');
        expect(info.port).toBeGreaterThan(0);
        expect(info.token).not.toBe('fixture-token');
      } finally {
        const closed = once(child, 'close');
        child.kill();
        await closed;
      }
    } finally {
      vi.unstubAllEnvs();
      await sb.dispose();
    }
  });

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

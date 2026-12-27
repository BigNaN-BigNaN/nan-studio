import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveStudioHome } from './home.js';

describe('resolveStudioHome', () => {
  beforeEach(({ onTestFinished }) => {
    const userHome = mkdtempSync(join(tmpdir(), 'nan-home-'));
    vi.stubEnv('HOME', userHome);
    vi.stubEnv('USERPROFILE', userHome);
    onTestFinished(() => {
      vi.unstubAllEnvs();
      rmSync(userHome, { recursive: true, force: true });
    });
    expect(homedir()).toBe(userHome);
  });

  it.each(['test', 'prod'] as const)('[REL-C04] rejects the dev home and descendants for %s', (channel) => {
    const devHome = join(homedir(), '.ns-dev');
    for (const candidate of [devHome, join(devHome, 'nested')]) {
      expect(resolveStudioHome({}, channel, candidate)).toMatchObject({
        ok: false,
        error: {
          code: 'HOME_FORBIDDEN',
          message: expect.stringContaining(`Channel "${channel}" is forbidden from using dev home`),
        },
      });
    }
  });

  it('[REL-C04] rejects a missing child through an alias to the dev home', () => {
    const devHome = join(homedir(), '.ns-dev');
    const alias = join(homedir(), 'alias');
    mkdirSync(devHome);
    symlinkSync(devHome, alias, process.platform === 'win32' ? 'junction' : 'dir');
    expect(resolveStudioHome({ NAN_STUDIO_HOME: join(alias, 'nested') }, 'test')).toMatchObject({
      ok: false,
      error: { code: 'HOME_FORBIDDEN' },
    });
  });

  it('[REL-C04] allows dev to use its home and test to use a similarly named sibling', () => {
    const devHome = join(homedir(), '.ns-dev');
    const sibling = join(homedir(), '.ns-dev-copy');
    expect(resolveStudioHome({}, 'dev')).toEqual({ ok: true, value: devHome });
    expect(resolveStudioHome({}, 'dev', devHome)).toEqual({ ok: true, value: devHome });
    expect(resolveStudioHome({}, 'test', sibling)).toEqual({ ok: true, value: sibling });
  });

  it('[REL-C03] keeps the prod home exclusive to prod', () => {
    const prodHome = join(homedir(), '.ns');
    expect(resolveStudioHome({}, 'prod')).toEqual({ ok: true, value: prodHome });
    expect(resolveStudioHome({}, 'test', prodHome)).toMatchObject({
      ok: false,
      error: { code: 'HOME_FORBIDDEN' },
    });
  });
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { BuildInfo } from '@nan-studio/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkSelfUpdate,
  compareSemverVersions,
  detectSelfPackageManagerInstallSpec,
  extractRegistryVersions,
  isStableVersion,
  isValidSemverVersion,
  parseNpmVersionsOutput,
  selectAvailableUpdateVersions,
  triggerSelfUpdate,
} from './self-update.js';

function makeBuild(version: string, channel: BuildInfo['channel'] = 'prod'): BuildInfo {
  return {
    version,
    channel,
    buildId: `test-${version}`,
    protocol: { major: 1, minor: 0 },
  };
}

describe('detectSelfPackageManagerInstallSpec', () => {
  const originalArgv1 = process.argv[1];
  const originalUa = process.env['npm_config_user_agent'];

  beforeEach(() => {
    process.argv[1] = resolve('/tmp/neutral-bin/nan');
    delete process.env['npm_config_user_agent'];
  });

  afterEach(() => {
    if (originalArgv1 === undefined) {
      delete process.argv[1];
    } else {
      process.argv[1] = originalArgv1;
    }
    if (originalUa === undefined) {
      delete process.env['npm_config_user_agent'];
    } else {
      process.env['npm_config_user_agent'] = originalUa;
    }
  });

  it('adds --prefer-online to npm branch args and displayCommand', () => {
    const spec = detectSelfPackageManagerInstallSpec('0.1.7');
    expect(spec.manager).toBe('npm');
    expect(spec.command).toBe('npm');
    expect(spec.args).toEqual(['install', '-g', 'nan-studio@0.1.7', '--prefer-online']);
    expect(spec.displayCommand).toBe('npm install -g nan-studio@0.1.7 --prefer-online');
  });

  it('places --prefer-online before --prefix and --registry on npm branch', () => {
    const prefixRoot = resolve('/tmp/custom-npm-prefix');
    const prefixArg = process.platform === 'win32' ? prefixRoot : resolve('/tmp/custom-npm-prefix');
    const scriptInPrefix =
      process.platform === 'win32'
        ? join(prefixRoot, 'node_modules', 'nan-studio', 'dist', 'cli.js')
        : join(prefixRoot, 'lib', 'node_modules', 'nan-studio', 'dist', 'cli.js');
    process.argv[1] = scriptInPrefix;

    const spec = detectSelfPackageManagerInstallSpec('0.1.7', 'https://registry.npmmirror.com');
    expect(spec.manager).toBe('npm');
    expect(spec.args).toEqual([
      'install',
      '-g',
      'nan-studio@0.1.7',
      '--prefer-online',
      '--prefix',
      prefixArg,
      '--registry',
      'https://registry.npmmirror.com',
    ]);
    expect(spec.displayCommand).toBe(
      `npm install -g nan-studio@0.1.7 --prefer-online --prefix ${prefixArg} --registry https://registry.npmmirror.com`,
    );
  });

  it.each([
    {
      manager: 'pnpm' as const,
      ua: 'pnpm/10.0.0 npm/? node/v24.0.0',
      expectedArgs: ['add', '-g', 'nan-studio@0.1.7', '--registry', 'https://registry.npmmirror.com'],
    },
    {
      manager: 'bun' as const,
      ua: 'bun/1.2.0 npm/? node/v24.0.0',
      expectedArgs: ['add', '-g', 'nan-studio@0.1.7', '--registry', 'https://registry.npmmirror.com'],
    },
    {
      manager: 'yarn' as const,
      ua: 'yarn/1.22.22 npm/? node/v24.0.0',
      expectedArgs: ['global', 'add', 'nan-studio@0.1.7', '--registry', 'https://registry.npmmirror.com'],
    },
  ])('does not add --prefer-online for $manager branch', ({ manager, ua, expectedArgs }) => {
    process.env['npm_config_user_agent'] = ua;
    const spec = detectSelfPackageManagerInstallSpec('0.1.7', 'https://registry.npmmirror.com');
    expect(spec.manager).toBe(manager);
    expect(spec.command).toBe(manager);
    expect(spec.args).toEqual(expectedArgs);
    expect(spec.args).not.toContain('--prefer-online');
    expect(spec.displayCommand).toBe(`${manager} ${expectedArgs.join(' ')}`);
  });
});

describe('version classification and selection', () => {
  it('[REL-U01] classifies patch 9999 without prerelease as stable and all others as unstable', () => {
    expect(isStableVersion('1.3.9999')).toBe(true);
    expect(isStableVersion('v1.4.9999')).toBe(true);
    expect(isStableVersion('1.3.9999+build.2')).toBe(true);

    expect(isStableVersion('1.3.8')).toBe(false);
    expect(isStableVersion('1.4.7')).toBe(false);
    expect(isStableVersion('1.4.8')).toBe(false);
    expect(isStableVersion('1.3.9999-beta.1')).toBe(false);
    expect(isStableVersion('1.3.99999')).toBe(false);
    expect(isStableVersion('invalid')).toBe(false);

    expect(isValidSemverVersion('1.3.9999')).toBe(true);
    expect(isValidSemverVersion('1.4.8-rc.1')).toBe(true);
    expect(isValidSemverVersion('1.2')).toBe(false);
    expect(isValidSemverVersion('1.2.3 && echo bad')).toBe(false);
  });

  it('[REL-U01] scenario 1: current 1.3.8 with stable 1.3.9999 and unstable 1.4.8 recommends 1.3.9999 and exposes 1.4.8', () => {
    const sel = selectAvailableUpdateVersions('1.3.8', ['1.3.7', '1.3.8', '1.3.9999', '1.4.7', '1.4.8']);
    expect(sel).toEqual({
      currentIsStable: false,
      latestStableVersion: '1.3.9999',
      latestUnstableVersion: '1.4.8',
      recommendedVersion: '1.3.9999',
      recommendedStability: 'stable',
      autoAvailable: true,
      manualAvailable: true,
    });
  });

  it('[REL-U04] scenario 2: current 1.3.9999 with stable 1.3.9999 and unstable 1.4.8 suppresses auto check and discovers 1.4.8 manually', () => {
    const sel = selectAvailableUpdateVersions('1.3.9999', ['1.3.8', '1.3.9999', '1.4.8']);
    expect(sel).toEqual({
      currentIsStable: true,
      latestStableVersion: null,
      latestUnstableVersion: '1.4.8',
      recommendedVersion: '1.4.8',
      recommendedStability: 'unstable',
      autoAvailable: false,
      manualAvailable: true,
    });
  });

  it('[REL-U04] scenario 3: current 1.4.7 with stable 1.3.9999 and unstable 1.4.8 excludes downgrade and offers 1.4.8', () => {
    const sel = selectAvailableUpdateVersions('1.4.7', ['1.3.8', '1.3.9999', '1.4.7', '1.4.8']);
    expect(sel).toEqual({
      currentIsStable: false,
      latestStableVersion: null,
      latestUnstableVersion: '1.4.8',
      recommendedVersion: '1.4.8',
      recommendedStability: 'unstable',
      autoAvailable: true,
      manualAvailable: true,
    });
  });

  it('[REL-U01] scenario 4: current 1.4.8 with stable 1.4.9999 and no newer unstable recommends 1.4.9999', () => {
    const sel = selectAvailableUpdateVersions('1.4.8', ['1.3.9999', '1.4.7', '1.4.8', '1.4.9999']);
    expect(sel).toEqual({
      currentIsStable: false,
      latestStableVersion: '1.4.9999',
      latestUnstableVersion: null,
      recommendedVersion: '1.4.9999',
      recommendedStability: 'stable',
      autoAvailable: true,
      manualAvailable: true,
    });
  });

  it('[REL-U01] extracts versions strictly from registry versions map and parses npm view versions --json output', () => {
    expect(
      extractRegistryVersions({
        versions: { '1.3.8': {}, '1.3.9999': {}, 'bad-ver': {} },
        'dist-tags': { latest: '9.9.9', next: 'v2.0.0' },
      }),
    ).toEqual(['1.3.8', '1.3.9999']);

    expect(extractRegistryVersions({ 'dist-tags': { latest: '9.9.9' } })).toEqual([]);
    expect(extractRegistryVersions({ versions: [] })).toEqual([]);
    expect(extractRegistryVersions(null)).toEqual([]);

    expect(parseNpmVersionsOutput('["1.3.8", "1.3.9999", "v1.4.8", "invalid"]')).toEqual([
      '1.3.8',
      '1.3.9999',
      '1.4.8',
    ]);
    expect(parseNpmVersionsOutput('"1.4.8"')).toEqual(['1.4.8']);
    expect(parseNpmVersionsOutput('not json')).toBeNull();
    expect(parseNpmVersionsOutput('[]')).toBeNull();
  });

  it('[REL-U03] compares SemVer prerelease identifiers numerically and by prefix length', () => {
    expect(compareSemverVersions('1.4.8-rc.10', '1.4.8-rc.2')).toBeGreaterThan(0);
    expect(compareSemverVersions('1.4.8-rc.2', '1.4.8-rc.10')).toBeLessThan(0);
    expect(compareSemverVersions('1.4.8-1', '1.4.8-alpha')).toBeLessThan(0);
    expect(compareSemverVersions('1.4.8-alpha', '1.4.8-alpha.1')).toBeLessThan(0);
    expect(compareSemverVersions('1.4.8-alpha.1', '1.4.8-alpha.beta')).toBeLessThan(0);
    expect(compareSemverVersions('1.4.8-alpha.beta', '1.4.8-beta')).toBeLessThan(0);
    expect(compareSemverVersions('1.4.8-beta.2', '1.4.8-beta.11')).toBeLessThan(0);
    expect(compareSemverVersions('1.4.8-beta.11', '1.4.8-rc.1')).toBeLessThan(0);
    expect(compareSemverVersions('1.4.8-rc.1', '1.4.8')).toBeLessThan(0);
    expect(compareSemverVersions('1.4.8-alpha-2', '1.4.8-alpha-1')).toBeGreaterThan(0);
    expect(compareSemverVersions('1.4.8+build.1', '1.4.8+build.2')).toBe(0);

    const sel = selectAvailableUpdateVersions('1.4.8-rc.10', ['1.4.8-rc.2', '1.4.8-rc.10', '1.4.8-rc.11']);
    expect(sel.latestUnstableVersion).toBe('1.4.8-rc.11');
  });
});

describe('checkSelfUpdate and triggerSelfUpdate rules', () => {
  const tempDirs: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};

  function makeHome(): string {
    const dir = mkdtempSync(join(tmpdir(), 'nan-self-upd-'));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    for (const key of ['NPM_CONFIG_REGISTRY', 'CI', 'NAN_STUDIO_NO_UPDATE_CHECK', 'NAN_ALLOW_TEST_UPDATE']) {
      savedEnv[key] = process.env[key];
    }
    delete process.env['CI'];
    delete process.env['NAN_STUDIO_NO_UPDATE_CHECK'];
    delete process.env['NAN_ALLOW_TEST_UPDATE'];
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('[REL-U04] caches stable/unstable breakdown across 24h TTL: auto suppresses unstable-only for stable current while manual surfaces it', async () => {
    const home = makeHome();
    const stub = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          'dist-tags': { latest: '1.3.9999' },
          versions: { '1.3.8': {}, '1.3.9999': {}, '1.4.8': {} },
        }),
      );
    });
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', () => r()));
    const addr = stub.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    process.env['NPM_CONFIG_REGISTRY'] = `http://127.0.0.1:${port}`;

    try {
      const manual = await checkSelfUpdate({
        homeDir: home,
        build: makeBuild('1.3.9999', 'prod'),
        force: true,
        runningTaskCount: 0,
      });
      expect(manual.fromCache).toBe(false);
      expect(manual.available).toBe(true);
      expect(manual.autoAvailable).toBe(false);
      expect(manual.manualAvailable).toBe(true);
      expect(manual.latestVersion).toBe('1.4.8');
      expect(manual.latestStableVersion).toBeNull();
      expect(manual.latestUnstableVersion).toBe('1.4.8');
      expect(manual.availableVersions.map((v) => ({ version: v.version, stability: v.stability }))).toEqual([
        { version: '1.4.8', stability: 'unstable' },
      ]);

      const autoFromCache = await checkSelfUpdate({
        homeDir: home,
        build: makeBuild('1.3.9999', 'prod'),
        force: false,
        runningTaskCount: 0,
      });
      expect(autoFromCache.fromCache).toBe(true);
      expect(autoFromCache.available).toBe(false);
      expect(autoFromCache.autoAvailable).toBe(false);
      expect(autoFromCache.manualAvailable).toBe(true);
      expect(autoFromCache.latestVersion).toBe('1.3.9999');
      expect(autoFromCache.latestUnstableVersion).toBe('1.4.8');
    } finally {
      await new Promise<void>((r) => stub.close(() => r()));
    }
  });

  it('[REL-U04] treats legacy CLI cache containing only unstable latestVersion as non-notifying for stable auto check', async () => {
    const home = makeHome();
    writeFileSync(
      join(home, 'version-check.json'),
      JSON.stringify({
        checkedAtMs: Date.now(),
        currentVersion: '1.3.9999',
        latestVersion: '1.4.8',
        available: true,
      }),
      'utf8',
    );
    const auto = await checkSelfUpdate({
      homeDir: home,
      build: makeBuild('1.3.9999', 'prod'),
      force: false,
      runningTaskCount: 0,
    });
    expect(auto.fromCache).toBe(true);
    expect(auto.available).toBe(false);
    expect(auto.latestStableVersion).toBeNull();
    expect(auto.latestUnstableVersion).toBe('1.4.8');
    expect(auto.manualAvailable).toBe(true);
  });

  it('[REL-U01] uses npmViewFallback only on manual check when direct registry fetch fails', async () => {
    const home = makeHome();
    const failing = createHttpServer((_req, res) => {
      res.writeHead(502);
      res.end('bad gateway');
    });
    await new Promise<void>((r) => failing.listen(0, '127.0.0.1', () => r()));
    const addr = failing.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    process.env['NPM_CONFIG_REGISTRY'] = `http://127.0.0.1:${port}`;
    const fallback = vi.fn(() => ['1.3.8', '1.3.9999', '1.4.8']);

    try {
      const autoFail = await checkSelfUpdate({
        homeDir: home,
        build: makeBuild('1.3.8', 'prod'),
        force: false,
        runningTaskCount: 0,
        npmViewFallback: fallback,
      });
      expect(autoFail.checkFailed).toBe(true);
      expect(fallback).not.toHaveBeenCalled();

      const manualRecovered = await checkSelfUpdate({
        homeDir: home,
        build: makeBuild('1.3.8', 'prod'),
        force: true,
        runningTaskCount: 0,
        npmViewFallback: fallback,
      });
      expect(fallback).toHaveBeenCalledTimes(1);
      expect(manualRecovered.checkFailed).toBeUndefined();
      expect(manualRecovered.available).toBe(true);
      expect(manualRecovered.recommendedVersion).toBe('1.3.9999');
      expect(manualRecovered.latestStableVersion).toBe('1.3.9999');
      expect(manualRecovered.latestUnstableVersion).toBe('1.4.8');
    } finally {
      await new Promise<void>((r) => failing.close(() => r()));
    }
  });

  it('[REL-U01] triggers npmViewFallback on manual check when registry payload lacks versions map', async () => {
    const home = makeHome();
    const tagOnly = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ 'dist-tags': { latest: '9.9.9' } }));
    });
    await new Promise<void>((r) => tagOnly.listen(0, '127.0.0.1', () => r()));
    const addr = tagOnly.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    process.env['NPM_CONFIG_REGISTRY'] = `http://127.0.0.1:${port}`;
    const fallback = vi.fn(() => ['1.3.8', '1.3.9999']);

    try {
      const recovered = await checkSelfUpdate({
        homeDir: home,
        build: makeBuild('1.3.8', 'prod'),
        force: true,
        runningTaskCount: 0,
        npmViewFallback: fallback,
      });
      expect(fallback).toHaveBeenCalledTimes(1);
      expect(recovered.checkFailed).toBeUndefined();
      expect(recovered.recommendedVersion).toBe('1.3.9999');
      expect(recovered.latestStableVersion).toBe('1.3.9999');
      expect(recovered.latestUnstableVersion).toBeNull();
    } finally {
      await new Promise<void>((r) => tagOnly.close(() => r()));
    }
  });

  it('[REL-U02] rejects triggerSelfUpdate on non-prod channel', async () => {
    const home = makeHome();
    const res = await triggerSelfUpdate({
      homeDir: home,
      build: makeBuild('1.3.8', 'dev'),
      runningTaskCount: 0,
      serverUrl: 'http://127.0.0.1:47220',
      token: 'tok',
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('FORBIDDEN');
    }
  });

  it('[REL-U03] rejects downgrade and invalid version strings even when force is true', async () => {
    const home = makeHome();
    process.env['NAN_ALLOW_TEST_UPDATE'] = '1';

    const downgradeStable = await triggerSelfUpdate({
      homeDir: home,
      build: makeBuild('1.4.7', 'test'),
      runningTaskCount: 0,
      serverUrl: 'http://127.0.0.1:0',
      token: 'tok',
      requestedVersion: '1.3.9999',
    });
    expect(downgradeStable.ok).toBe(false);
    if (!downgradeStable.ok) {
      expect(downgradeStable.error.code).toBe('INVALID_COMMAND_PAYLOAD');
      expect(downgradeStable.error.message).toContain('禁止降级更新');
    }

    const forcedDowngrade = await triggerSelfUpdate({
      homeDir: home,
      build: makeBuild('1.4.7', 'test'),
      runningTaskCount: 0,
      serverUrl: 'http://127.0.0.1:0',
      token: 'tok',
      requestedVersion: '1.3.8',
      force: true,
    });
    expect(forcedDowngrade.ok).toBe(false);
    if (!forcedDowngrade.ok) {
      expect(forcedDowngrade.error.code).toBe('INVALID_COMMAND_PAYLOAD');
      expect(forcedDowngrade.error.message).toContain('禁止降级更新');
    }

    const invalid = await triggerSelfUpdate({
      homeDir: home,
      build: makeBuild('1.4.7', 'test'),
      runningTaskCount: 0,
      serverUrl: 'http://127.0.0.1:0',
      token: 'tok',
      requestedVersion: '../invalid',
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.code).toBe('INVALID_COMMAND_PAYLOAD');
    }

    const prereleaseDowngrade = await triggerSelfUpdate({
      homeDir: home,
      build: makeBuild('1.4.8-rc.10', 'test'),
      runningTaskCount: 0,
      serverUrl: 'http://127.0.0.1:0',
      token: 'tok',
      requestedVersion: '1.4.8-rc.2',
      force: true,
    });
    expect(prereleaseDowngrade.ok).toBe(false);
    if (!prereleaseDowngrade.ok) {
      expect(prereleaseDowngrade.error.code).toBe('INVALID_COMMAND_PAYLOAD');
      expect(prereleaseDowngrade.error.message).toContain('禁止降级更新');
    }

    const empty = await triggerSelfUpdate({
      homeDir: home,
      build: makeBuild('1.4.7', 'test'),
      runningTaskCount: 0,
      serverUrl: 'http://127.0.0.1:0',
      token: 'tok',
      requestedVersion: '   ',
    });
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error.code).toBe('INVALID_COMMAND_PAYLOAD');
    }
  });
});

import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectSelfPackageManagerInstallSpec } from './self-update.js';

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

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';

export const NPM_PACKAGE_NAME = 'nan-studio';
export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org';

export interface RegistryVersionMeta {
  readonly dbSchema?: number;
  readonly configSchema?: Readonly<Record<string, number>>;
}

export interface RegistryLookupResult {
  readonly registry: string;
  readonly tag: string;
  readonly latestVersion: string;
  readonly targetVersion: string;
  readonly targetMeta?: RegistryVersionMeta;
}

export interface PackageManagerInstallSpec {
  readonly manager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  readonly command: string;
  readonly args: readonly string[];
  readonly displayCommand: string;
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const clean = v.replace(/^v/i, '');
    const [core = '0.0.0', pre = ''] = clean.split('-', 2);
    const nums = core.split('.').map((n) => Number.parseInt(n, 10) || 0);
    return {
      major: nums[0] ?? 0,
      minor: nums[1] ?? 0,
      patch: nums[2] ?? 0,
      pre,
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

export function resolveNpmRegistry(explicit?: string): string {
  const fromArg = explicit?.trim();
  if (fromArg) return fromArg.replace(/\/+$/, '');

  const fromEnv = process.env['NPM_CONFIG_REGISTRY']?.trim() || process.env['npm_config_registry']?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');

  try {
    const isWin = process.platform === 'win32';
    const cmd = isWin ? (process.env['ComSpec'] ?? 'cmd.exe') : 'npm';
    const args = isWin
      ? ['/d', '/s', '/c', 'npm', 'config', 'get', 'registry']
      : ['config', 'get', 'registry'];
    const res = spawnSync(cmd, args, {
      encoding: 'utf8',
      timeout: 3000,
      stdio: 'pipe',
      shell: false,
    });
    const out = (res.stdout ?? '').trim();
    if (res.status === 0 && /^https?:\/\//i.test(out)) {
      return out.replace(/\/+$/, '');
    }
  } catch {
    // fallback to default registry
  }
  return DEFAULT_NPM_REGISTRY;
}

export async function fetchRegistryVersion(opts: {
  readonly registry?: string;
  readonly tag?: string;
  readonly requestedVersion?: string;
  readonly timeoutMs?: number;
}): Promise<RegistryLookupResult> {
  const registry = resolveNpmRegistry(opts.registry);
  const tag = opts.tag ?? 'latest';
  const url = `${registry}/${encodeURIComponent(NPM_PACKAGE_NAME)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 5000);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.npm.install-v1+json, application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Registry HTTP ${res.status} (${url})`);
    }
    const raw = (await res.json()) as {
      'dist-tags'?: Record<string, string>;
      versions?: Record<string, { nanStudio?: RegistryVersionMeta }>;
    };
    const distTags = raw['dist-tags'] ?? {};
    const latestVersion = distTags[tag] ?? distTags['latest'];
    if (!latestVersion) {
      throw new Error(`Registry 未返回 dist-tags.${tag}`);
    }
    const targetVersion = opts.requestedVersion ?? latestVersion;
    const versionEntry = raw.versions?.[targetVersion];
    if (opts.requestedVersion && !versionEntry) {
      throw new Error(`Registry 中未找到版本 ${NPM_PACKAGE_NAME}@${targetVersion}`);
    }
    return {
      registry,
      tag,
      latestVersion,
      targetVersion,
      ...(versionEntry?.nanStudio ? { targetMeta: versionEntry.nanStudio } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function detectNpmInstallPrefix(scriptPath: string): string | undefined {
  if (!scriptPath) return undefined;
  const normalized = resolve(scriptPath);
  const marker = `${sep}node_modules${sep}${NPM_PACKAGE_NAME}${sep}`;
  const idx = normalized.toLowerCase().lastIndexOf(marker.toLowerCase());
  if (idx <= 0) return undefined;
  const beforeNodeModules = normalized.slice(0, idx);
  if (process.platform !== 'win32' && beforeNodeModules.endsWith(`${sep}lib`)) {
    return dirname(beforeNodeModules);
  }
  return beforeNodeModules;
}

export function detectPackageManagerInstallSpec(
  targetVersion: string,
  registry?: string,
): PackageManagerInstallSpec {
  const pkgSpec = `${NPM_PACKAGE_NAME}@${targetVersion}`;
  let realPath = '';
  try {
    realPath = process.argv[1] ? realpathSync(process.argv[1]) : '';
  } catch {
    realPath = process.argv[1] ?? '';
  }
  const scriptPath = realPath.toLowerCase();
  const ua = (process.env['npm_config_user_agent'] ?? '').toLowerCase();

  let manager: PackageManagerInstallSpec['manager'] = 'npm';
  if (scriptPath.includes('pnpm') || ua.startsWith('pnpm/')) {
    manager = 'pnpm';
  } else if (scriptPath.includes('bun') || ua.startsWith('bun/')) {
    manager = 'bun';
  } else if (scriptPath.includes('yarn') || ua.startsWith('yarn/')) {
    manager = 'yarn';
  }

  const registryArgs = registry ? ['--registry', registry] : [];
  let args: string[];
  switch (manager) {
    case 'pnpm':
      args = ['add', '-g', pkgSpec, ...registryArgs];
      break;
    case 'bun':
      args = ['add', '-g', pkgSpec, ...registryArgs];
      break;
    case 'yarn':
      args = ['global', 'add', pkgSpec, ...registryArgs];
      break;
    default: {
      const detectedPrefix = detectNpmInstallPrefix(realPath);
      const prefixArgs = detectedPrefix ? ['--prefix', detectedPrefix] : [];
      args = ['install', '-g', pkgSpec, '--prefer-online', ...prefixArgs, ...registryArgs];
      break;
    }
  }

  return {
    manager,
    command: manager,
    args,
    displayCommand: `${manager} ${args.join(' ')}`,
  };
}

import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { BuildInfo, Result, StudioError } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';
import { ExclusiveFileLock } from '@nan-studio/runtime';

const NPM_PACKAGE_NAME = 'nan-studio';
const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org';
const VERSION_CHECK_TTL_MS = 24 * 60 * 60 * 1000;
const REGISTRY_CACHE_TTL_MS = 5 * 60 * 1000;
const STABLE_PATCH_NUMBER = 9999;
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

let cachedRegistry: { readonly atMs: number; readonly url: string } | null = null;

export interface UpdateResultRecord {
  readonly ok: boolean;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly channel: string;
  readonly finishedAtMs: number;
  readonly message?: string;
}

export interface UpdateVersionOption {
  readonly version: string;
  readonly stability: 'stable' | 'unstable';
  readonly isRecommended: boolean;
  readonly updateCommand: string;
}

export interface AvailableUpdateVersions {
  readonly currentIsStable: boolean;
  readonly latestStableVersion: string | null;
  readonly latestUnstableVersion: string | null;
  readonly recommendedVersion: string | null;
  readonly recommendedStability: 'stable' | 'unstable' | null;
  readonly autoAvailable: boolean;
  readonly manualAvailable: boolean;
}

export interface SelfUpdateCheckResult {
  readonly checkedAtMs: number;
  readonly currentVersion: string;
  readonly currentIsStable: boolean;
  readonly latestVersion: string;
  readonly latestStableVersion: string | null;
  readonly latestUnstableVersion: string | null;
  readonly recommendedVersion: string | null;
  readonly availableVersions: readonly UpdateVersionOption[];
  readonly autoAvailable: boolean;
  readonly manualAvailable: boolean;
  readonly available: boolean;
  readonly canUpdate: boolean;
  readonly cannotUpdateReason?: string;
  readonly updateCommand?: string;
  readonly runningTaskCount: number;
  readonly updating: boolean;
  readonly channel: BuildInfo['channel'];
  readonly registry?: string;
  readonly fromCache: boolean;
  readonly checkFailed?: boolean;
  readonly error?: string;
  readonly lastUpdateResult?: UpdateResultRecord | null;
}

export interface PackageManagerInstallSpec {
  readonly manager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  readonly command: string;
  readonly args: readonly string[];
  readonly displayCommand: string;
}

export interface SelfUpdateTriggerResult {
  readonly status: 'scheduled' | 'up_to_date';
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly command?: string;
  readonly registry?: string;
  readonly startedAtMs: number;
}

export function isValidSemverVersion(version: string): boolean {
  return SEMVER_RE.test(version.trim());
}

function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/i, '');
}

/**
 * 稳定版定义：无预发布标识且末位版本号（patch）为 9999（如 1.3.9999）；其余均视为非稳定版。
 */
export function isStableVersion(version: string): boolean {
  const match = SEMVER_RE.exec(version.trim());
  if (!match) return false;
  if (match[4]) return false;
  return Number.parseInt(match[3] ?? '', 10) === STABLE_PATCH_NUMBER;
}

export function selectAvailableUpdateVersions(
  currentVersion: string,
  versions: readonly string[],
): AvailableUpdateVersions {
  const current = normalizeVersion(currentVersion);
  const currentIsStable = isStableVersion(current);
  let latestStableVersion: string | null = null;
  let latestUnstableVersion: string | null = null;

  for (const raw of versions) {
    if (!isValidSemverVersion(raw)) continue;
    const candidate = normalizeVersion(raw);
    if (compareSemverVersions(candidate, current) <= 0) continue;

    if (isStableVersion(candidate)) {
      if (!latestStableVersion || compareSemverVersions(candidate, latestStableVersion) > 0) {
        latestStableVersion = candidate;
      }
    } else if (!latestUnstableVersion || compareSemverVersions(candidate, latestUnstableVersion) > 0) {
      latestUnstableVersion = candidate;
    }
  }

  const recommendedVersion = latestStableVersion ?? latestUnstableVersion;
  const recommendedStability = latestStableVersion ? 'stable' : latestUnstableVersion ? 'unstable' : null;
  // 稳定版用户自动检测仅提醒更高稳定版；非稳定版用户允许在自动检测中提醒更高非稳定版以覆盖风险升级场景。
  const autoAvailable = latestStableVersion !== null || (!currentIsStable && latestUnstableVersion !== null);
  const manualAvailable = recommendedVersion !== null;

  return {
    currentIsStable,
    latestStableVersion,
    latestUnstableVersion,
    recommendedVersion,
    recommendedStability,
    autoAvailable,
    manualAvailable,
  };
}

export function extractRegistryVersions(payload: unknown): readonly string[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as {
    versions?: unknown;
  };
  if (!obj.versions || typeof obj.versions !== 'object' || Array.isArray(obj.versions)) {
    return [];
  }
  const collected = new Set<string>();
  for (const version of Object.keys(obj.versions as Record<string, unknown>)) {
    if (isValidSemverVersion(version)) {
      collected.add(normalizeVersion(version));
    }
  }
  return [...collected];
}

export function parseNpmVersionsOutput(stdout: string): readonly string[] | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const rawList = typeof parsed === 'string' ? [parsed] : Array.isArray(parsed) ? parsed : [];
    const versions = new Set<string>();
    for (const item of rawList) {
      if (typeof item === 'string' && isValidSemverVersion(item)) {
        versions.add(normalizeVersion(item));
      }
    }
    return versions.size > 0 ? [...versions] : null;
  } catch {
    return null;
  }
}

function comparePrereleaseIdentifiers(a: string, b: string): number {
  const aParts = a.split('.');
  const bParts = b.split('.');
  const len = Math.min(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    const ia = aParts[i]!;
    const ib = bParts[i]!;
    if (ia === ib) continue;
    const aNum = /^\d+$/.test(ia);
    const bNum = /^\d+$/.test(ib);
    if (aNum && bNum) {
      const na = BigInt(ia);
      const nb = BigInt(ib);
      return na > nb ? 1 : -1;
    }
    if (aNum !== bNum) {
      // SemVer 2.0.0: numeric identifiers always have lower precedence than non-numeric identifiers.
      return aNum ? -1 : 1;
    }
    return ia > ib ? 1 : -1;
  }
  if (aParts.length === bParts.length) return 0;
  return aParts.length > bParts.length ? 1 : -1;
}

export function compareSemverVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const withoutBuild = v.trim().replace(/^v/i, '').split('+', 1)[0] ?? '';
    const dashIdx = withoutBuild.indexOf('-');
    const core = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild;
    const pre = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : '';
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
  return comparePrereleaseIdentifiers(pa.pre, pb.pre);
}

export function resolveNpmRegistry(explicit?: string): string {
  const fromArg = explicit?.trim();
  if (fromArg) return fromArg.replace(/\/+$/, '');

  const fromEnv = process.env['NPM_CONFIG_REGISTRY']?.trim() || process.env['npm_config_registry']?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');

  if (cachedRegistry && Date.now() - cachedRegistry.atMs <= REGISTRY_CACHE_TTL_MS) {
    return cachedRegistry.url;
  }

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
      windowsHide: true,
    });
    const out = (res.stdout ?? '').trim();
    if (res.status === 0 && /^https?:\/\//i.test(out)) {
      const url = out.replace(/\/+$/, '');
      cachedRegistry = { atMs: Date.now(), url };
      return url;
    }
  } catch {
    // fallback to default registry
  }
  return DEFAULT_NPM_REGISTRY;
}

function queryNpmViewVersions(registry?: string): readonly string[] | null {
  try {
    const isWin = process.platform === 'win32';
    const npmArgs = [
      'view',
      NPM_PACKAGE_NAME,
      'versions',
      '--json',
      ...(registry ? ['--registry', registry] : []),
    ];
    const cmd = isWin ? (process.env['ComSpec'] ?? 'cmd.exe') : 'npm';
    const args = isWin ? ['/d', '/s', '/c', 'npm', ...npmArgs] : npmArgs;
    const res = spawnSync(cmd, args, {
      encoding: 'utf8',
      timeout: 12_000,
      stdio: 'pipe',
      shell: false,
      windowsHide: true,
    });
    if (res.status !== 0) return null;
    return parseNpmVersionsOutput(String(res.stdout ?? ''));
  } catch {
    return null;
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

export function detectSelfPackageManagerInstallSpec(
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

const UPDATE_IN_PROGRESS_STALE_MS = 15 * 60 * 1000;

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function isSelfUpdateInProgress(homeDir: string): boolean {
  const markerPath = join(homeDir, 'runtime', 'update-in-progress.json');
  if (!existsSync(markerPath)) return false;
  try {
    const raw = JSON.parse(readFileSync(markerPath, 'utf8')) as {
      pid?: number;
      startedAtMs?: number;
    };
    if (
      typeof raw.pid === 'number' &&
      typeof raw.startedAtMs === 'number' &&
      Date.now() - raw.startedAtMs < UPDATE_IN_PROGRESS_STALE_MS &&
      isPidAlive(raw.pid)
    ) {
      return true;
    }
    try {
      unlinkSync(markerPath);
    } catch {
      // ignore stale cleanup failure
    }
    return false;
  } catch {
    return false;
  }
}

export function readLastUpdateResult(homeDir: string): UpdateResultRecord | null {
  const resultPath = join(homeDir, 'update-result.json');
  if (!existsSync(resultPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(resultPath, 'utf8')) as Partial<UpdateResultRecord>;
    if (
      typeof raw.ok === 'boolean' &&
      typeof raw.fromVersion === 'string' &&
      typeof raw.toVersion === 'string' &&
      typeof raw.finishedAtMs === 'number'
    ) {
      return {
        ok: raw.ok,
        fromVersion: raw.fromVersion,
        toVersion: raw.toVersion,
        channel: typeof raw.channel === 'string' ? raw.channel : 'prod',
        finishedAtMs: raw.finishedAtMs,
        ...(typeof raw.message === 'string' ? { message: raw.message } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function buildUpdateCapability(opts: {
  readonly channel: BuildInfo['channel'];
  readonly available: boolean;
  readonly latestVersion: string;
  readonly registry?: string;
}): {
  readonly canUpdate: boolean;
  readonly cannotUpdateReason?: string;
  readonly updateCommand?: string;
} {
  const allowOverride = process.env['NAN_ALLOW_TEST_UPDATE'] === '1';
  const spec = detectSelfPackageManagerInstallSpec(
    opts.latestVersion,
    opts.registry && opts.registry !== DEFAULT_NPM_REGISTRY ? opts.registry : undefined,
  );
  if (!opts.available) {
    return {
      canUpdate: false,
      cannotUpdateReason: '当前已是最新版本',
      updateCommand: spec.displayCommand,
    };
  }
  if (opts.channel !== 'prod' && !allowOverride) {
    return {
      canUpdate: false,
      cannotUpdateReason: `当前为 ${opts.channel} 通道，Web 一键更新仅支持正式版 (prod)；源码开发环境请使用 git pull && pnpm build:release`,
      updateCommand: spec.displayCommand,
    };
  }
  return {
    canUpdate: true,
    updateCommand: spec.displayCommand,
  };
}

function buildAvailableVersionOptions(
  selection: AvailableUpdateVersions,
  registry?: string,
): readonly UpdateVersionOption[] {
  const customRegistry = registry && registry !== DEFAULT_NPM_REGISTRY ? registry : undefined;
  const options: UpdateVersionOption[] = [];
  if (selection.latestStableVersion) {
    const spec = detectSelfPackageManagerInstallSpec(selection.latestStableVersion, customRegistry);
    options.push({
      version: selection.latestStableVersion,
      stability: 'stable',
      isRecommended: selection.recommendedVersion === selection.latestStableVersion,
      updateCommand: spec.displayCommand,
    });
  }
  if (selection.latestUnstableVersion) {
    const spec = detectSelfPackageManagerInstallSpec(selection.latestUnstableVersion, customRegistry);
    options.push({
      version: selection.latestUnstableVersion,
      stability: 'unstable',
      isRecommended: selection.recommendedVersion === selection.latestUnstableVersion,
      updateCommand: spec.displayCommand,
    });
  }
  return options;
}

function buildUpdateCheckResult(opts: {
  readonly checkedAtMs: number;
  readonly currentVersion: string;
  readonly selection: AvailableUpdateVersions;
  readonly force: boolean;
  readonly runningTaskCount: number;
  readonly updating: boolean;
  readonly channel: BuildInfo['channel'];
  readonly registry?: string;
  readonly fromCache: boolean;
  readonly checkFailed?: boolean;
  readonly error?: string;
  readonly lastUpdateResult: UpdateResultRecord | null;
}): SelfUpdateCheckResult {
  const { selection, force, currentVersion, registry } = opts;
  const available = force ? selection.manualAvailable : selection.autoAvailable;
  const latestVersion = available ? (selection.recommendedVersion ?? currentVersion) : currentVersion;
  const availableVersions = buildAvailableVersionOptions(selection, registry);
  const cap = buildUpdateCapability({
    channel: opts.channel,
    available,
    latestVersion,
    ...(registry ? { registry } : {}),
  });

  return {
    checkedAtMs: opts.checkedAtMs,
    currentVersion,
    currentIsStable: selection.currentIsStable,
    latestVersion,
    latestStableVersion: selection.latestStableVersion,
    latestUnstableVersion: selection.latestUnstableVersion,
    recommendedVersion: selection.recommendedVersion,
    availableVersions,
    autoAvailable: selection.autoAvailable,
    manualAvailable: selection.manualAvailable,
    available,
    ...cap,
    runningTaskCount: opts.runningTaskCount,
    updating: opts.updating,
    channel: opts.channel,
    ...(registry ? { registry } : {}),
    fromCache: opts.fromCache,
    ...(opts.checkFailed ? { checkFailed: true } : {}),
    ...(opts.error ? { error: opts.error } : {}),
    lastUpdateResult: opts.lastUpdateResult,
  };
}

export async function checkSelfUpdate(opts: {
  readonly homeDir: string;
  readonly build: BuildInfo;
  readonly force: boolean;
  readonly runningTaskCount: number;
  readonly npmViewFallback?: (registry?: string) => readonly string[] | null;
}): Promise<SelfUpdateCheckResult> {
  const { homeDir, build, force, runningTaskCount, npmViewFallback } = opts;
  const cachePath = join(homeDir, 'version-check.json');
  const currentVersion = build.version;
  const nowMs = Date.now();
  const updating = isSelfUpdateInProgress(homeDir);
  const lastUpdateResult = readLastUpdateResult(homeDir);
  const emptySelection = selectAvailableUpdateVersions(currentVersion, []);

  if (!force && existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as {
        checkedAtMs?: number;
        currentVersion?: string;
        latestVersion?: string;
        latestStableVersion?: string | null;
        latestUnstableVersion?: string | null;
        registry?: string;
      };
      const hasChannelVersions = 'latestStableVersion' in parsed || 'latestUnstableVersion' in parsed;
      if (
        typeof parsed.checkedAtMs === 'number' &&
        nowMs - parsed.checkedAtMs <= VERSION_CHECK_TTL_MS &&
        parsed.currentVersion === currentVersion &&
        (hasChannelVersions || typeof parsed.latestVersion === 'string')
      ) {
        const cachedVersions: string[] = [];
        if (hasChannelVersions) {
          if (typeof parsed.latestStableVersion === 'string') {
            cachedVersions.push(parsed.latestStableVersion);
          }
          if (typeof parsed.latestUnstableVersion === 'string') {
            cachedVersions.push(parsed.latestUnstableVersion);
          }
        } else if (typeof parsed.latestVersion === 'string') {
          cachedVersions.push(parsed.latestVersion);
        }
        const selection = selectAvailableUpdateVersions(currentVersion, cachedVersions);
        return buildUpdateCheckResult({
          checkedAtMs: parsed.checkedAtMs,
          currentVersion,
          selection,
          force,
          runningTaskCount,
          updating,
          channel: build.channel,
          ...(parsed.registry ? { registry: parsed.registry } : {}),
          fromCache: true,
          lastUpdateResult,
        });
      }
    } catch {
      // ignore malformed cache
    }
  }

  const allowLiveCheck =
    (build.channel === 'prod' || force) &&
    !process.env['CI'] &&
    process.env['NAN_STUDIO_NO_UPDATE_CHECK'] !== '1';

  if (!allowLiveCheck) {
    return buildUpdateCheckResult({
      checkedAtMs: nowMs,
      currentVersion,
      selection: emptySelection,
      force,
      runningTaskCount,
      updating,
      channel: build.channel,
      fromCache: false,
      lastUpdateResult,
    });
  }

  const envRegistry =
    process.env['NPM_CONFIG_REGISTRY']?.trim() || process.env['npm_config_registry']?.trim();
  const registry = resolveNpmRegistry();
  let versions: readonly string[] = [];
  let fetchError: string | undefined;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), force ? 6000 : 1500);
  try {
    const r = await fetch(`${registry}/${encodeURIComponent(NPM_PACKAGE_NAME)}`, {
      headers: { Accept: 'application/vnd.npm.install-v1+json, application/json' },
      signal: controller.signal,
    });
    if (!r.ok) {
      fetchError = `Registry HTTP ${r.status}`;
    } else {
      const payload = (await r.json()) as unknown;
      const extracted = extractRegistryVersions(payload);
      if (extracted.length > 0) {
        versions = extracted;
      } else {
        fetchError = 'Registry 未返回可用 versions 列表';
      }
    }
  } catch (cause) {
    fetchError =
      cause instanceof Error && cause.name === 'AbortError'
        ? '请求 npm registry 超时'
        : cause instanceof Error
          ? cause.message
          : '网络请求失败';
  } finally {
    clearTimeout(timer);
  }

  // 手动刷新且未显式指定 registry 时，回退到 `npm view nan-studio versions --json` 以继承完整的 .npmrc 与代理配置。
  if (fetchError && force && (!envRegistry || npmViewFallback)) {
    const viaNpmView = (npmViewFallback ?? queryNpmViewVersions)(registry);
    if (viaNpmView && viaNpmView.length > 0) {
      versions = viaNpmView;
      fetchError = undefined;
    }
  }

  if (fetchError) {
    return buildUpdateCheckResult({
      checkedAtMs: nowMs,
      currentVersion,
      selection: emptySelection,
      force,
      runningTaskCount,
      updating,
      channel: build.channel,
      registry,
      fromCache: false,
      checkFailed: true,
      error: fetchError,
      lastUpdateResult,
    });
  }

  const selection = selectAvailableUpdateVersions(currentVersion, versions);
  const cacheEntry = {
    checkedAtMs: nowMs,
    currentVersion,
    latestVersion: selection.autoAvailable
      ? (selection.recommendedVersion ?? currentVersion)
      : currentVersion,
    latestStableVersion: selection.latestStableVersion,
    latestUnstableVersion: selection.latestUnstableVersion,
    available: selection.autoAvailable,
    registry,
  };
  try {
    mkdirSync(homeDir, { recursive: true });
    const tmp = `${cachePath}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(cacheEntry, null, 2), 'utf8');
    renameSync(tmp, cachePath);
  } catch {
    // ignore cache write failure
  }

  return buildUpdateCheckResult({
    checkedAtMs: nowMs,
    currentVersion,
    selection,
    force,
    runningTaskCount,
    updating,
    channel: build.channel,
    registry,
    fromCache: false,
    lastUpdateResult,
  });
}

function resolveSelfSuccessorSpawn(opts: {
  readonly channel: BuildInfo['channel'];
  readonly homeDir: string;
  readonly host?: string;
  readonly port?: number;
  readonly oldPid: number;
}): { readonly execPath: string; readonly args: readonly string[] } | null {
  const entry = process.argv[1] ? resolve(process.argv[1]) : '';
  if (!entry) return null;
  const extra: string[] = ['--channel', opts.channel, '--home', opts.homeDir];
  if (opts.port !== undefined) extra.push('--port', String(opts.port));
  if (opts.host) extra.push('--host', opts.host);
  extra.push('--successor-of', String(opts.oldPid));

  if (entry.endsWith('server.js')) {
    return { execPath: process.execPath, args: [entry, ...extra] };
  }
  const siblingServer = resolve(entry, '..', 'server.js');
  if (entry.endsWith('cli.js') && existsSync(siblingServer)) {
    return { execPath: process.execPath, args: [siblingServer, ...extra] };
  }
  return {
    execPath: process.execPath,
    args: [...process.execArgv, entry, 'server', 'run', ...extra],
  };
}

export async function triggerSelfUpdate(opts: {
  readonly homeDir: string;
  readonly build: BuildInfo;
  readonly runningTaskCount: number;
  readonly serverUrl: string;
  readonly host?: string;
  readonly port?: number;
  readonly token: string;
  readonly force?: boolean;
  readonly requestedVersion?: string;
}): Promise<Result<SelfUpdateTriggerResult, StudioError>> {
  const { homeDir, build, runningTaskCount, serverUrl, host, port, token, force, requestedVersion } = opts;

  if (build.channel !== 'prod' && process.env['NAN_ALLOW_TEST_UPDATE'] !== '1') {
    return err(
      makeError(
        'FORBIDDEN',
        `Web 一键更新仅允许在正式版 (prod) 通道执行，当前通道为 "${build.channel}"。源码开发环境请使用 git pull && pnpm build:release。`,
      ),
    );
  }

  const normalizedRequested = requestedVersion !== undefined ? requestedVersion.trim() : undefined;
  if (normalizedRequested !== undefined) {
    if (!isValidSemverVersion(normalizedRequested)) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `目标版本号格式无效："${normalizedRequested}"`));
    }
    const cleanRequested = normalizeVersion(normalizedRequested);
    if (compareSemverVersions(cleanRequested, build.version) < 0) {
      return err(
        makeError(
          'INVALID_COMMAND_PAYLOAD',
          `禁止降级更新：目标版本 v${cleanRequested} 低于当前版本 v${build.version}`,
        ),
      );
    }
  }

  mkdirSync(homeDir, { recursive: true });
  const lockPath = join(homeDir, 'update.lock');
  const lockRes = ExclusiveFileLock.acquire(lockPath);
  if (!lockRes.ok) {
    return err(makeError('LOCKED', '已有另一个更新任务正在进行，请稍候'));
  }

  try {
    if (isSelfUpdateInProgress(homeDir)) {
      return err(makeError('LOCKED', '已有另一个更新任务正在进行，请稍候'));
    }

    const check = await checkSelfUpdate({
      homeDir,
      build,
      force: true,
      runningTaskCount,
    });
    if (check.checkFailed && !normalizedRequested) {
      return err(makeError('STORE_UNAVAILABLE', `无法查询 npm registry: ${check.error ?? '未知错误'}`));
    }

    const toVersion = normalizedRequested
      ? normalizeVersion(normalizedRequested)
      : (check.recommendedVersion ?? check.latestVersion);
    const cmp = compareSemverVersions(toVersion, build.version);
    if (cmp < 0) {
      return err(
        makeError(
          'INVALID_COMMAND_PAYLOAD',
          `禁止降级更新：目标版本 v${toVersion} 低于当前版本 v${build.version}`,
        ),
      );
    }
    if (cmp === 0 && !force) {
      return ok({
        status: 'up_to_date',
        fromVersion: build.version,
        toVersion,
        ...(check.registry ? { registry: check.registry } : {}),
        startedAtMs: Date.now(),
      });
    }

    const postUpdateSelection = selectAvailableUpdateVersions(
      toVersion,
      [check.latestStableVersion, check.latestUnstableVersion].filter((v): v is string => v !== null),
    );

    const installSpec = detectSelfPackageManagerInstallSpec(
      toVersion,
      check.registry && check.registry !== DEFAULT_NPM_REGISTRY ? check.registry : undefined,
    );
    const successor = resolveSelfSuccessorSpawn({
      channel: build.channel,
      homeDir,
      ...(host ? { host } : {}),
      ...(port !== undefined ? { port } : {}),
      oldPid: process.pid,
    });

    const updatesDir = join(homeDir, 'runtime');
    mkdirSync(updatesDir, { recursive: true });
    const scriptPath = join(updatesDir, `web-updater-${process.pid}.mjs`);
    const markerPath = join(updatesDir, 'update-in-progress.json');
    const resultPath = join(homeDir, 'update-result.json');
    const versionCachePath = join(homeDir, 'version-check.json');
    const startedAtMs = Date.now();

    const specJson = JSON.stringify({
      markerPath,
      resultPath,
      versionCachePath,
      fromVersion: build.version,
      toVersion,
      latestVersion: postUpdateSelection.autoAvailable
        ? (postUpdateSelection.recommendedVersion ?? toVersion)
        : toVersion,
      latestStableVersion: postUpdateSelection.latestStableVersion,
      latestUnstableVersion: postUpdateSelection.latestUnstableVersion,
      available: postUpdateSelection.autoAvailable,
      registry: check.registry ?? null,
      channel: build.channel,
      managerCommand: installSpec.command,
      managerArgs: installSpec.args,
      serverUrl,
      serverPid: process.pid,
      token,
      force: Boolean(force),
      successorExecPath: successor?.execPath ?? null,
      successorArgs: successor ? [...successor.args] : null,
    });

    const scriptSource = `
import { spawn, spawnSync } from 'node:child_process';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';

const spec = ${specJson};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  try {
    await sleep(300);

    const isWin = process.platform === 'win32';
    const cmd = isWin ? (process.env.ComSpec || 'cmd.exe') : spec.managerCommand;
    const args = isWin
      ? ['/d', '/s', '/c', spec.managerCommand, ...spec.managerArgs]
      : [...spec.managerArgs];

    const res = spawnSync(cmd, args, {
      encoding: 'utf8',
      stdio: 'pipe',
      shell: false,
      windowsHide: true,
    });

    const ok = res.status === 0;
    if (ok) {
      try {
        const cacheEntry = {
          checkedAtMs: Date.now(),
          currentVersion: spec.toVersion,
          latestVersion: spec.latestVersion,
          latestStableVersion: spec.latestStableVersion,
          latestUnstableVersion: spec.latestUnstableVersion,
          available: Boolean(spec.available),
          ...(spec.registry ? { registry: spec.registry } : {}),
        };
        const cacheTmp = spec.versionCachePath + '.tmp-' + process.pid;
        writeFileSync(cacheTmp, JSON.stringify(cacheEntry, null, 2), 'utf8');
        renameSync(cacheTmp, spec.versionCachePath);
      } catch {
        // ignore cache write failure
      }
    }

    const summary = {
      ok,
      fromVersion: spec.fromVersion,
      toVersion: spec.toVersion,
      channel: spec.channel,
      finishedAtMs: Date.now(),
      ...(ok ? {} : { message: (res.stderr || res.stdout || '安装失败').trim().slice(0, 400) }),
    };
    const tmp = spec.resultPath + '.tmp-' + process.pid;
    writeFileSync(tmp, JSON.stringify(summary, null, 2), 'utf8');
    renameSync(tmp, spec.resultPath);

    if (ok && spec.serverUrl) {
      let pendingRestart = false;
      try {
        const restartRes = await fetch(spec.serverUrl + '/api/admin/restart', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(spec.token ? { Authorization: 'Bearer ' + spec.token } : {}),
          },
          body: JSON.stringify({ when: spec.force ? 'now' : 'idle' }),
        });
        if (restartRes.ok) {
          const body = await restartRes.json().catch(() => null);
          pendingRestart = Boolean(body && body.pending);
        }
      } catch {
        // server might already be stopping
      }

      if (spec.successorExecPath && Array.isArray(spec.successorArgs)) {
        if (typeof spec.serverPid === 'number') {
          const waitMs = pendingRestart ? 10 * 60 * 1000 : 10_000;
          const stopDeadline = Date.now() + waitMs;
          while (Date.now() < stopDeadline && pidAlive(spec.serverPid)) {
            await sleep(150);
          }
        }
        try {
          const nextSrv = spawn(spec.successorExecPath, spec.successorArgs, {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
          nextSrv.unref();
        } catch {
          // ignore successor spawn failure
        }
      }
    }
  } finally {
    try {
      unlinkSync(spec.markerPath);
    } catch {}
    try {
      unlinkSync(new URL(import.meta.url));
    } catch {}
  }
}

void main();
`;

    writeFileSync(scriptPath, scriptSource, 'utf8');
    const child = spawn(process.execPath, [scriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    if (child.pid !== undefined) {
      try {
        writeFileSync(
          markerPath,
          JSON.stringify({ pid: child.pid, startedAtMs, toVersion }, null, 2),
          'utf8',
        );
      } catch {
        // ignore marker write failure
      }
    }
    child.unref();

    return ok({
      status: 'scheduled',
      fromVersion: build.version,
      toVersion,
      command: installSpec.displayCommand,
      ...(check.registry ? { registry: check.registry } : {}),
      startedAtMs,
    });
  } finally {
    lockRes.value.release();
  }
}

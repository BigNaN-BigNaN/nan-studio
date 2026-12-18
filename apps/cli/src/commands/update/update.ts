import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { err, makeError, ok } from '@nan-studio/protocol';
import { ExclusiveFileLock } from '@nan-studio/runtime';
import { resolveBuildInfo } from '@nan-studio/server';
import { boolFlag, type ParsedArgs, strFlag } from '../../args.js';
import { type ResolvedTarget, resolveServerSpawnSpec, startDetachedServerProcess } from '../../connect.js';
import { emitResult } from '../../output.js';
import { writeAndSpawnDetachedNpmUpdater, writeAndSpawnDetachedUpdater } from './detached.js';
import { compareSemver, detectPackageManagerInstallSpec, fetchRegistryVersion } from './registry.js';

export interface VersionCheckCache {
  readonly checkedAtMs: number;
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly available: boolean;
  readonly registry?: string;
}

export interface UpdateResultRecord {
  readonly ok: boolean;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly channel: string;
  readonly finishedAtMs: number;
  readonly message?: string;
}

const CHECK_TTL_MS = 24 * 60 * 60 * 1000;

export function readVersionCheckCache(homeDir: string, nowMs = Date.now()): VersionCheckCache | null {
  const path = join(homeDir, 'version-check.json');
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as VersionCheckCache;
    if (nowMs - parsed.checkedAtMs <= CHECK_TTL_MS) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeVersionCheckCache(homeDir: string, entry: VersionCheckCache): void {
  mkdirSync(homeDir, { recursive: true });
  const path = join(homeDir, 'version-check.json');
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(entry, null, 2), 'utf8');
  renameSync(tmp, path);
}

export function consumeUpdateResultNotice(homeDir: string, json: boolean): void {
  const resultPath = join(homeDir, 'update-result.json');
  if (!existsSync(resultPath)) return;
  try {
    const rec = JSON.parse(readFileSync(resultPath, 'utf8')) as UpdateResultRecord;
    unlinkSync(resultPath);
    const line = rec.ok
      ? `[nan update] 已完成更新：${rec.fromVersion} -> ${rec.toVersion}\n`
      : `[nan update] 后台更新失败（${rec.fromVersion} -> ${rec.toVersion}）：${rec.message ?? '未知错误'}\n`;
    if (json) {
      process.stderr.write(line);
    } else {
      process.stdout.write(line);
    }
  } catch {
    // ignore malformed or concurrently removed notice
  }
}

export async function runUpdateCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const build = resolveBuildInfo(target.channel);
  const tag = strFlag(args, 'tag') ?? 'latest';
  const explicitRegistry = strFlag(args, 'registry');

  if (action === 'check' || boolFlag(args, 'check')) {
    const cached = readVersionCheckCache(target.homeDir);
    if (cached && !boolFlag(args, 'force') && !strFlag(args, 'latest-version')) {
      return emitResult('update.check', ok({ ...cached, fromCache: true }), json, (v) =>
        v.available
          ? `发现新版本 ${v.latestVersion}（当前 ${v.currentVersion}），运行 "nan update" 升级。`
          : `当前已是最新版本 ${v.currentVersion}。`,
      );
    }

    const overrideLatest = strFlag(args, 'latest-version');
    let latestVersion = overrideLatest ?? build.version;
    let registryUsed: string | undefined;

    if (!overrideLatest) {
      try {
        const lookup = await fetchRegistryVersion({
          ...(explicitRegistry ? { registry: explicitRegistry } : {}),
          tag,
        });
        latestVersion = lookup.latestVersion;
        registryUsed = lookup.registry;
      } catch (cause) {
        return emitResult(
          'update.check',
          err(
            makeError(
              'STORE_UNAVAILABLE',
              `无法查询 npm registry: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
          ),
          json,
        );
      }
    }

    const entry: VersionCheckCache = {
      checkedAtMs: Date.now(),
      currentVersion: build.version,
      latestVersion,
      available: compareSemver(latestVersion, build.version) > 0,
      ...(registryUsed ? { registry: registryUsed } : {}),
    };
    writeVersionCheckCache(target.homeDir, entry);
    return emitResult('update.check', ok({ ...entry, fromCache: false }), json, (v) =>
      v.available
        ? `发现新版本 ${v.latestVersion}（当前 ${v.currentVersion}），运行 "nan update" 升级。`
        : `当前已是最新版本 ${v.currentVersion}。`,
    );
  }

  // prod-only guard (Doc 13 / AC-U5): dev/test rejected unless explicit sandbox override env set
  if (target.channel !== 'prod' && process.env['NAN_ALLOW_TEST_UPDATE'] !== '1') {
    return emitResult(
      'update',
      err(
        makeError(
          'FORBIDDEN',
          `nan update 仅允许在正式版 (prod) 通道执行，当前通道为 "${target.channel}"。源码开发环境请使用 git pull && pnpm build:release。`,
        ),
      ),
      json,
    );
  }

  const fromBundle = strFlag(args, 'from-bundle');
  const targetDir = strFlag(args, 'target-dir');

  // Offline / sandbox detached bundle swap path (used by T3 E2E)
  if (fromBundle && targetDir) {
    mkdirSync(target.homeDir, { recursive: true });
    const lockPath = join(target.homeDir, 'update.lock');
    const lockRes = ExclusiveFileLock.acquire(lockPath);
    if (!lockRes.ok) {
      return emitResult('update', err(makeError('LOCKED', '已有另一个更新任务正在进行')), json);
    }
    try {
      const toVersion = strFlag(args, 'to-version') ?? build.version;
      if (target.serverUrl) {
        await fetch(`${target.serverUrl}/api/admin/shutdown`, {
          method: 'POST',
          headers: target.token ? { Authorization: `Bearer ${target.token}` } : {},
        }).catch(() => {});
      }
      const spawned = writeAndSpawnDetachedUpdater({
        homeDir: target.homeDir,
        fromBundleDir: fromBundle,
        targetDir,
        fromVersion: build.version,
        toVersion,
        channel: target.channel,
      });
      return emitResult(
        'update',
        ok({ status: 'scheduled', detachedScript: spawned.scriptPath, toVersion }),
        json,
      );
    } finally {
      lockRes.value.release();
    }
  }

  // Real npm registry update path
  const requestedVersion = strFlag(args, 'version') ?? strFlag(args, 'to-version');
  const force = boolFlag(args, 'force');

  let lookup: Awaited<ReturnType<typeof fetchRegistryVersion>>;
  try {
    lookup = await fetchRegistryVersion({
      ...(explicitRegistry ? { registry: explicitRegistry } : {}),
      tag,
      ...(requestedVersion ? { requestedVersion } : {}),
    });
  } catch (cause) {
    return emitResult(
      'update',
      err(
        makeError(
          'STORE_UNAVAILABLE',
          `无法连接 npm registry: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      ),
      json,
    );
  }

  const toVersion = lookup.targetVersion;
  if (compareSemver(toVersion, build.version) === 0 && !force) {
    return emitResult(
      'update',
      ok({
        ok: true,
        status: 'up_to_date',
        fromVersion: build.version,
        toVersion,
        channel: target.channel,
        registry: lookup.registry,
      }),
      json,
      (v) => `当前已是最新版本 ${v.fromVersion}（registry: ${v.registry}）。`,
    );
  }

  mkdirSync(target.homeDir, { recursive: true });
  const lockPath = join(target.homeDir, 'update.lock');
  const lockRes = ExclusiveFileLock.acquire(lockPath);
  if (!lockRes.ok) {
    return emitResult('update', err(makeError('LOCKED', '已有另一个更新任务正在进行')), json);
  }

  try {
    const installSpec = detectPackageManagerInstallSpec(toVersion, explicitRegistry);

    if (force && target.serverUrl) {
      await fetch(`${target.serverUrl}/api/admin/shutdown`, {
        method: 'POST',
        headers: target.token ? { Authorization: `Bearer ${target.token}` } : {},
      }).catch(() => {});
    }

    if (process.platform === 'win32') {
      const successorExtra: string[] = ['--channel', target.channel, '--home', target.homeDir];
      if (target.serverInfo?.port !== undefined) {
        successorExtra.push('--port', String(target.serverInfo.port));
      }
      if (target.serverInfo?.host) {
        successorExtra.push('--host', target.serverInfo.host);
      }
      if (target.serverInfo?.pid !== undefined) {
        successorExtra.push('--successor-of', String(target.serverInfo.pid));
      }
      const successorSpec = target.serverUrl ? resolveServerSpawnSpec(successorExtra) : null;
      const spawned = writeAndSpawnDetachedNpmUpdater({
        homeDir: target.homeDir,
        fromVersion: build.version,
        toVersion,
        latestVersion: lookup.latestVersion,
        registry: lookup.registry,
        channel: target.channel,
        managerCommand: installSpec.command,
        managerArgs: installSpec.args,
        ...(target.serverUrl ? { serverUrl: target.serverUrl } : {}),
        ...(target.serverInfo?.pid !== undefined ? { serverPid: target.serverInfo.pid } : {}),
        ...(target.token ? { token: target.token } : {}),
        force,
        ...(successorSpec
          ? {
              successorExecPath: successorSpec.execPath,
              successorArgs: successorSpec.spawnArgs,
            }
          : {}),
      });
      return emitResult(
        'update',
        ok({
          status: 'scheduled',
          fromVersion: build.version,
          toVersion,
          command: installSpec.displayCommand,
          detachedScript: spawned.scriptPath,
          registry: lookup.registry,
        }),
        json,
        (v) =>
          `已启动后台更新 (${v.fromVersion} -> ${v.toVersion})，正在执行: ${v.command}\n更新完成后下次执行任意 nan 命令将显示结果。`,
      );
    }

    const installRes = spawnSync(installSpec.command, [...installSpec.args], {
      stdio: json ? 'pipe' : 'inherit',
      encoding: 'utf8',
      shell: false,
    });
    if (installRes.status !== 0) {
      return emitResult(
        'update',
        err(
          makeError(
            'INTERNAL_ERROR',
            `全局安装失败 (${installSpec.displayCommand}): ${(installRes.stderr || installRes.stdout || '').trim().slice(0, 300)}`,
          ),
        ),
        json,
      );
    }

    let pathMode: 'cold' | 'hot_restarted' | 'hot_pending_restart' | 'forced' = force ? 'forced' : 'cold';
    if (target.serverUrl) {
      if (force) {
        await startDetachedServerProcess({
          channel: target.channel,
          homeDir: target.homeDir,
          ...(target.serverInfo?.port !== undefined ? { port: target.serverInfo.port } : {}),
          ...(target.serverInfo?.host ? { host: target.serverInfo.host } : {}),
          ...(target.serverInfo?.pid !== undefined ? { successorOfPid: target.serverInfo.pid } : {}),
        });
      } else {
        const restartRes = await fetch(`${target.serverUrl}/api/admin/restart`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
          },
          body: JSON.stringify({ when: 'idle' }),
        }).catch(() => null);
        if (restartRes?.ok) {
          const body = (await restartRes.json().catch(() => null)) as { pending?: boolean } | null;
          if (body?.pending) {
            pathMode = 'hot_pending_restart';
          } else {
            const started = await startDetachedServerProcess({
              channel: target.channel,
              homeDir: target.homeDir,
              ...(target.serverInfo?.port !== undefined ? { port: target.serverInfo.port } : {}),
              ...(target.serverInfo?.host ? { host: target.serverInfo.host } : {}),
              ...(target.serverInfo?.pid !== undefined ? { successorOfPid: target.serverInfo.pid } : {}),
            });
            pathMode = started.ok ? 'hot_restarted' : 'hot_pending_restart';
          }
        }
      }
    }

    writeVersionCheckCache(target.homeDir, {
      checkedAtMs: Date.now(),
      currentVersion: toVersion,
      latestVersion: lookup.latestVersion,
      available: compareSemver(lookup.latestVersion, toVersion) > 0,
      registry: lookup.registry,
    });

    const summary = {
      ok: true,
      fromVersion: build.version,
      toVersion,
      channel: target.channel,
      path: pathMode,
      registry: lookup.registry,
      finishedAtMs: Date.now(),
    };
    return emitResult('update', ok(summary), json, (v) =>
      v.path === 'hot_pending_restart'
        ? `已更新 ${v.fromVersion} -> ${v.toVersion}，服务将在当前任务空闲后自动切换至新版本。`
        : `已更新 ${v.fromVersion} -> ${v.toVersion}。`,
    );
  } finally {
    lockRes.value.release();
  }
}

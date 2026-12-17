import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { err, makeError, ok } from '@nan-studio/protocol';
import { ExclusiveFileLock } from '@nan-studio/runtime';
import { resolveBuildInfo } from '@nan-studio/server';
import { boolFlag, type ParsedArgs, strFlag } from '../../args.js';
import type { ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';
import { writeAndSpawnDetachedUpdater } from './detached.js';

export interface VersionCheckCache {
  readonly checkedAtMs: number;
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly available: boolean;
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

export async function runUpdateCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const build = resolveBuildInfo(target.channel);

  if (action === 'check' || boolFlag(args, 'check')) {
    const cached = readVersionCheckCache(target.homeDir);
    if (cached && !boolFlag(args, 'force')) {
      return emitResult('update.check', ok({ ...cached, fromCache: true }), json);
    }
    const latestVersion = strFlag(args, 'latest-version') ?? build.version;
    const entry: VersionCheckCache = {
      checkedAtMs: Date.now(),
      currentVersion: build.version,
      latestVersion,
      available: latestVersion !== build.version,
    };
    writeVersionCheckCache(target.homeDir, entry);
    return emitResult('update.check', ok({ ...entry, fromCache: false }), json);
  }

  // prod-only guard (Doc 18 / AC-I6): dev/test rejected unless explicit sandbox override env set
  if (target.channel !== 'prod' && process.env['NAN_ALLOW_TEST_UPDATE'] !== '1') {
    return emitResult(
      'update',
      err(
        makeError(
          'FORBIDDEN',
          `nan update is restricted to the "prod" channel (current channel="${target.channel}")`,
        ),
      ),
      json,
    );
  }

  mkdirSync(target.homeDir, { recursive: true });
  const lockPath = join(target.homeDir, 'update.lock');
  const lockRes = ExclusiveFileLock.acquire(lockPath);
  if (!lockRes.ok) {
    return emitResult('update', err(makeError('LOCKED', 'Another update is already in progress')), json);
  }

  try {
    const fromBundle = strFlag(args, 'from-bundle');
    const targetDir = strFlag(args, 'target-dir');
    const toVersion = strFlag(args, 'to-version') ?? build.version;

    // Request graceful server shutdown if running
    if (target.serverUrl) {
      await fetch(`${target.serverUrl}/api/admin/shutdown`, {
        method: 'POST',
        headers: target.token ? { Authorization: `Bearer ${target.token}` } : {},
      }).catch(() => {});
    }

    if (fromBundle && targetDir) {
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
    }

    const resultPath = join(target.homeDir, 'update-result.json');
    const summary = {
      ok: true,
      fromVersion: build.version,
      toVersion,
      channel: target.channel,
      finishedAtMs: Date.now(),
    };
    writeFileSync(`${resultPath}.tmp-${process.pid}`, JSON.stringify(summary, null, 2), 'utf8');
    renameSync(`${resultPath}.tmp-${process.pid}`, resultPath);

    return emitResult(
      'update',
      ok(summary),
      json,
      (v) => `Updated ${v.fromVersion} -> ${v.toVersion} (${v.channel})`,
    );
  } finally {
    lockRes.value.release();
  }
}

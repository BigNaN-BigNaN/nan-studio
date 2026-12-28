import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, parse, resolve, sep } from 'node:path';
import type { Result, RuntimeChannel, StudioError } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';

declare const __NAN_BUILD_CHANNEL__: string | undefined;

export function getBuildChannel(): RuntimeChannel {
  if (typeof __NAN_BUILD_CHANNEL__ === 'string') {
    if (
      __NAN_BUILD_CHANNEL__ === 'prod' ||
      __NAN_BUILD_CHANNEL__ === 'dev' ||
      __NAN_BUILD_CHANNEL__ === 'test'
    ) {
      return __NAN_BUILD_CHANNEL__;
    }
  }
  return 'dev';
}

export function resolveRuntimeChannel(
  env: NodeJS.ProcessEnv = process.env,
): Result<RuntimeChannel, StudioError> {
  const raw = env['NAN_STUDIO_CHANNEL'];
  if (raw !== undefined && raw.trim() !== '') {
    if (raw === 'prod' || raw === 'dev' || raw === 'test') {
      return ok(raw);
    }
    return err(makeError('CHANNEL_INVALID', `Invalid NAN_STUDIO_CHANNEL "${raw}"`));
  }
  return ok(getBuildChannel());
}

export function defaultPortFor(channel: RuntimeChannel): number {
  switch (channel) {
    case 'prod':
      return 47120;
    case 'dev':
      return 47220;
    case 'test':
      return 0;
  }
}

export function defaultHomeFor(channel: RuntimeChannel, userHome = homedir()): string | null {
  switch (channel) {
    case 'prod':
      return join(userHome, '.ns');
    case 'dev':
      return join(userHome, '.ns-dev');
    case 'test':
      return null;
  }
}

export function cookieNameFor(channel: RuntimeChannel, port: number): string {
  return `nan_sid_${channel}_${port}`;
}

export function canonicalPath(targetPath: string): string {
  let cur = resolve(targetPath);
  const missingSegments: string[] = [];

  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    missingSegments.unshift(cur.slice(parent.length).replace(/^[/\\]+/, ''));
    cur = parent;
  }

  let base = cur;
  if (existsSync(cur)) {
    try {
      base = realpathSync.native(cur);
    } catch {
      base = realpathSync(cur);
    }
  }

  const joined = missingSegments.length > 0 ? join(base, ...missingSegments) : base;
  const root = parse(joined).root;
  const normalized = joined === root ? joined : joined.replace(/[/\\]+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isSameOrInside(candidate: string, ancestor: string): boolean {
  const a = canonicalPath(candidate);
  const b = canonicalPath(ancestor);
  if (a === b) return true;
  const prefix = b.endsWith(sep) ? b : `${b}${sep}`;
  return a.startsWith(prefix);
}

export function resolveStudioHome(
  env: NodeJS.ProcessEnv = process.env,
  channel?: RuntimeChannel,
  flagHome?: string,
): Result<string, StudioError> {
  const chRes = channel ? ok(channel) : resolveRuntimeChannel(env);
  if (!chRes.ok) return chRes;
  const ch = chRes.value;

  const explicit = flagHome?.trim() || env['NAN_STUDIO_HOME']?.trim() || undefined;
  const candidate = explicit ?? defaultHomeFor(ch);
  if (!candidate) {
    return err(makeError('HOME_REQUIRED', 'test channel requires explicit --home or NAN_STUDIO_HOME'));
  }

  const resolved = resolve(candidate);
  for (const owner of ['prod', 'dev'] as const) {
    if (ch === owner) continue;
    const reservedHome = defaultHomeFor(owner);
    if (reservedHome && isSameOrInside(resolved, reservedHome)) {
      return err(
        makeError(
          'HOME_FORBIDDEN',
          `Channel "${ch}" is forbidden from using ${owner} home "${reservedHome}"`,
        ),
      );
    }
  }

  return ok(resolved);
}

export function resolvePort(
  channel: RuntimeChannel,
  settingsPort?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env['NAN_STUDIO_PORT'];
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
      return parsed;
    }
  }
  if (settingsPort !== undefined && Number.isInteger(settingsPort) && settingsPort >= 0) {
    return settingsPort;
  }
  return defaultPortFor(channel);
}

import { err, makeError, ok } from '@nan-studio/protocol';
import { resolveBuildInfo } from '@nan-studio/server';
import { type ParsedArgs, strFlag } from '../../args.js';
import type { ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';

async function callAdmin(target: ResolvedTarget, method: 'GET' | 'POST', path: string, body?: unknown) {
  if (!target.serverUrl) {
    return err(makeError('STORE_UNAVAILABLE', `No running server at ${target.homeDir}`));
  }
  try {
    const res = await fetch(`${target.serverUrl}${path}`, {
      method,
      headers: {
        ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const raw = (await res.json()) as unknown;
    if (!res.ok) {
      const e = (raw as { error?: import('@nan-studio/protocol').StudioError }).error;
      return err(e ?? makeError('INTERNAL_ERROR', `HTTP ${res.status}`));
    }
    return ok(raw);
  } catch (cause) {
    return err(makeError('STORE_UNAVAILABLE', cause instanceof Error ? cause.message : String(cause)));
  }
}

export async function runAdminCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  if (action === 'version') {
    const info = resolveBuildInfo(target.channel);
    return emitResult(
      'admin.version',
      ok(info),
      json,
      (b) => `${b.version} (${b.channel}, build=${b.buildId})`,
    );
  }
  if (action === 'backup') {
    const path = strFlag(args, 'path') ?? args.positionals[2];
    return emitResult(
      'admin.backup',
      await callAdmin(target, 'POST', '/api/admin/backup', path ? { path } : {}),
      json,
    );
  }
  if (action === 'rebuild' || action === 'rebuild-projections') {
    return emitResult(
      'admin.rebuild',
      await callAdmin(target, 'POST', '/api/admin/rebuild-projections'),
      json,
    );
  }
  if (action === 'diagnostics') {
    return emitResult('admin.diagnostics', await callAdmin(target, 'GET', '/api/admin/diagnostics'), json);
  }
  return emitResult(
    'admin',
    err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown admin action "${action ?? ''}"`)),
    json,
  );
}

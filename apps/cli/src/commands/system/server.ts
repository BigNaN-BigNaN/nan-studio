import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FederatedRole } from '@nan-studio/protocol';
import { asFederatedNodeId, err, makeError, ok } from '@nan-studio/protocol';
import { acquireDevChannelFileLock, releaseDevChannelFileLock } from '@nan-studio/runtime';
import { startStudioServer } from '@nan-studio/server';
import { boolFlag, numFlag, type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget, startDetachedServerProcess } from '../../connect.js';
import { emitResult } from '../../output.js';

async function postAdmin(target: ResolvedTarget, path: string, body?: unknown) {
  if (!target.serverUrl) {
    return err(makeError('STORE_UNAVAILABLE', `No running server for channel "${target.channel}"`));
  }
  try {
    const res = await fetch(`${target.serverUrl}${path}`, {
      method: 'POST',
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

export async function runServerCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  if (action === 'run') {
    const port = numFlag(args, 'port');
    const host = strFlag(args, 'host');
    const fedRaw = args.flags['federated-bind'];
    const rolesRaw = strFlag(args, 'roles');
    const nodeIdRaw = strFlag(args, 'node-id');
    const joinToken = strFlag(args, 'join-token');
    const hubUrl = strFlag(args, 'hub-url');
    const successorOf = numFlag(args, 'successor-of');

    const res = await startStudioServer({
      channel: target.channel,
      homeDir: target.homeDir,
      ...(port !== undefined ? { port } : {}),
      ...(host ? { host } : {}),
      ...(fedRaw !== undefined ? { federatedBind: fedRaw } : {}),
      ...(rolesRaw ? { federationRoles: rolesRaw as FederatedRole } : {}),
      ...(nodeIdRaw ? { nodeId: asFederatedNodeId(nodeIdRaw) } : {}),
      ...(joinToken ? { joinToken } : {}),
      ...(hubUrl ? { hubUrl } : {}),
      ...(successorOf !== undefined ? { successorOfPid: successorOf } : {}),
      registerSignalHandlers: true,
      onExitProcess: (code) => {
        process.exit(code);
      },
    });
    if (!res.ok) {
      return emitResult('server.run', res, json);
    }
    if (json) {
      emitResult('server.run', ok(res.value.info), true);
    } else {
      process.stdout.write(`NaN-Studio listening at ${res.value.baseUrl} (channel=${target.channel})\n`);
    }
    await new Promise(() => {});
    return 0;
  }

  if (action === 'start') {
    if (boolFlag(args, 'foreground')) {
      return runServerCommand(args, 'run', target, json);
    }
    const port = numFlag(args, 'port');
    const host = strFlag(args, 'host');
    const fedRaw = args.flags['federated-bind'];
    const roles = strFlag(args, 'roles');
    const nodeId = strFlag(args, 'node-id');
    const joinToken = strFlag(args, 'join-token');
    const hubUrl = strFlag(args, 'hub-url');

    let devLockToken: string | undefined;
    if (target.channel === 'dev' && (port === undefined || port === 47220)) {
      const lockRes = await acquireDevChannelFileLock({
        homeDir: target.homeDir,
        label: 'nan server start (dev)',
        wait: false,
      });
      if (!lockRes.ok) {
        return emitResult(
          'server.start',
          err(
            makeError(
              'INVALID_STATE_TRANSITION',
              `开发环境 47220 独占锁已被占用（持有方：${lockRes.holder?.label ?? `PID ${lockRes.holder?.pid ?? '?'}`}），请等待其释放后重试。`,
            ),
          ),
          json,
        );
      }
      devLockToken = lockRes.record.token;
    }

    try {
      const res = await startDetachedServerProcess({
        channel: target.channel,
        homeDir: target.homeDir,
        ...(port !== undefined ? { port } : {}),
        ...(host ? { host } : {}),
        ...(fedRaw !== undefined ? { federatedBind: fedRaw } : {}),
        ...(roles ? { roles } : {}),
        ...(nodeId ? { nodeId } : {}),
        ...(joinToken ? { joinToken } : {}),
        ...(hubUrl ? { hubUrl } : {}),
      });
      return emitResult(
        'server.start',
        res,
        json,
        (info) => `Started at http://${info.host}:${info.port} (pid=${info.pid})`,
      );
    } finally {
      if (devLockToken) releaseDevChannelFileLock(target.homeDir, devLockToken);
    }
  }

  if (action === 'status') {
    const conn = await connectClient(target);
    if (!conn.ok) return emitResult('server.status', conn, json);
    try {
      const hello = await conn.value.hello();
      return emitResult(
        'server.status',
        hello,
        json,
        (h) =>
          `${h.build.channel} port=${target.serverInfo?.port ?? '?'} build=${h.build.buildId} fed=${h.federationEnabled}`,
      );
    } finally {
      conn.value.dispose();
    }
  }

  if (action === 'stop') {
    let devLockToken: string | undefined;
    if (target.channel === 'dev') {
      const lockRes = await acquireDevChannelFileLock({
        homeDir: target.homeDir,
        label: 'nan server stop (dev)',
        wait: false,
      });
      if (!lockRes.ok) {
        return emitResult(
          'server.stop',
          err(
            makeError(
              'INVALID_STATE_TRANSITION',
              `开发环境 47220 独占锁已被占用（持有方：${lockRes.holder?.label ?? `PID ${lockRes.holder?.pid ?? '?'}`}），请等待其释放后重试。`,
            ),
          ),
          json,
        );
      }
      devLockToken = lockRes.record.token;
    }
    try {
      return emitResult(
        'server.stop',
        await postAdmin(target, '/api/admin/shutdown'),
        json,
        () => 'Server shutting down',
      );
    } finally {
      if (devLockToken) releaseDevChannelFileLock(target.homeDir, devLockToken);
    }
  }

  if (action === 'restart') {
    let devLockToken: string | undefined;
    if (target.channel === 'dev') {
      const lockRes = await acquireDevChannelFileLock({
        homeDir: target.homeDir,
        label: 'nan server restart (dev)',
        wait: false,
      });
      if (!lockRes.ok) {
        return emitResult(
          'server.restart',
          err(
            makeError(
              'INVALID_STATE_TRANSITION',
              `开发环境 47220 独占锁已被占用（持有方：${lockRes.holder?.label ?? `PID ${lockRes.holder?.pid ?? '?'}`}），请等待其释放后重试。`,
            ),
          ),
          json,
        );
      }
      devLockToken = lockRes.record.token;
    }
    try {
      const when = boolFlag(args, 'idle') ? 'idle' : 'now';
      const restartRes = await postAdmin(target, '/api/admin/restart', { when });
      if (!restartRes.ok) {
        return emitResult('server.restart', restartRes, json);
      }
      const pending = Boolean((restartRes.value as { pending?: boolean } | null)?.pending);
      if (pending) {
        return emitResult(
          'server.restart',
          restartRes,
          json,
          () => 'Restart scheduled when current tasks become idle',
        );
      }
      const started = await startDetachedServerProcess({
        channel: target.channel,
        homeDir: target.homeDir,
        ...(target.serverInfo?.port !== undefined ? { port: target.serverInfo.port } : {}),
        ...(target.serverInfo?.host ? { host: target.serverInfo.host } : {}),
        ...(target.serverInfo?.pid !== undefined ? { successorOfPid: target.serverInfo.pid } : {}),
      });
      return emitResult(
        'server.restart',
        started,
        json,
        (info) => `Restarted at http://${info.host}:${info.port} (pid=${info.pid})`,
      );
    } finally {
      if (devLockToken) releaseDevChannelFileLock(target.homeDir, devLockToken);
    }
  }

  if (action === 'restart-cancel') {
    return emitResult('server.restart_cancel', await postAdmin(target, '/api/admin/restart/cancel'), json);
  }

  if (action === 'logs') {
    const logsDir = join(target.homeDir, 'logs');
    if (!existsSync(logsDir)) {
      return emitResult('server.logs', ok({ lines: [] }), json, () => '(no logs yet)');
    }
    const files = readdirSync(logsDir)
      .filter((f) => f.startsWith('server-') && f.endsWith('.jsonl'))
      .sort();
    const latest = files.at(-1);
    const content = latest ? readFileSync(join(logsDir, latest), 'utf8').trim().split('\n').slice(-50) : [];
    return emitResult('server.logs', ok({ file: latest ?? null, lines: content }), json, (v) =>
      v.lines.join('\n'),
    );
  }

  return emitResult(
    'server',
    err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown server action "${action ?? ''}"`)),
    json,
  );
}

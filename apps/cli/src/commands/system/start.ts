import { spawn } from 'node:child_process';
import { err, makeError, ok } from '@nan-studio/protocol';
import { boolFlag, numFlag, type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget, startDetachedServerProcess } from '../../connect.js';
import { emitResult } from '../../output.js';

export function openUrlInBrowser(url: string): boolean {
  try {
    if (process.platform === 'win32') {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-Command', `Start-Process '${url.replace(/'/g, "''")}'`],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        },
      );
      child.unref();
      return true;
    }
    if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    }
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function runStartCommand(
  args: ParsedArgs,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  let serverUrl = target.serverUrl;
  let token = target.token;
  let startedNow = false;

  const existing = await connectClient(target);
  if (existing.ok) {
    existing.value.dispose();
  } else {
    const port = numFlag(args, 'port');
    const host = strFlag(args, 'host');
    const started = await startDetachedServerProcess({
      channel: target.channel,
      homeDir: target.homeDir,
      ...(port !== undefined ? { port } : {}),
      ...(host ? { host } : {}),
    });
    if (!started.ok) {
      return emitResult('start', started, json);
    }
    serverUrl = `http://${started.value.host}:${started.value.port}`;
    token = started.value.token;
    startedNow = true;
  }

  if (!serverUrl) {
    return emitResult('start', err(makeError('STORE_UNAVAILABLE', '无法获取服务地址')), json);
  }

  try {
    const nextFlag = strFlag(args, 'next');
    const viewFlag = strFlag(args, 'view');
    const planFlag = strFlag(args, 'plan');
    const workFlag = strFlag(args, 'work');

    let nextPath = nextFlag;
    if (!nextPath && (viewFlag || planFlag || workFlag)) {
      const qs = new URLSearchParams();
      if (viewFlag) qs.set('view', viewFlag);
      if (planFlag) qs.set('plan', planFlag);
      if (workFlag) qs.set('work', workFlag);
      nextPath = `/?${qs.toString()}`;
    }

    const res = await fetch(`${serverUrl}/api/auth/ticket`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const raw = (await res.json()) as {
      ticket?: string;
      error?: import('@nan-studio/protocol').StudioError;
    };
    if (!res.ok || !raw.ticket) {
      return emitResult('start', err(raw.error ?? makeError('UNAUTHENTICATED', `HTTP ${res.status}`)), json);
    }

    const nextQuery = nextPath?.startsWith('/') ? `&next=${encodeURIComponent(nextPath)}` : '';
    const url = `${serverUrl}/auth/redeem?ticket=${encodeURIComponent(raw.ticket)}${nextQuery}`;

    const noOpen = boolFlag(args, 'no-open') || json || process.env['CI'] === 'true';
    const opened = noOpen ? false : openUrlInBrowser(url);

    return emitResult(
      'start',
      ok({
        serverUrl,
        url,
        startedNow,
        opened,
        channel: target.channel,
      }),
      json,
      (v) =>
        [
          v.startedNow ? `NaN-Studio 服务已启动: ${v.serverUrl}` : `NaN-Studio 服务运行中: ${v.serverUrl}`,
          v.opened ? `已在浏览器打开工作台: ${v.url}` : `请在浏览器打开: ${v.url}`,
        ].join('\n'),
    );
  } catch (cause) {
    return emitResult(
      'start',
      err(makeError('STORE_UNAVAILABLE', cause instanceof Error ? cause.message : String(cause))),
      json,
    );
  }
}

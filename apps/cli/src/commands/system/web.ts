import { err, makeError, ok } from '@nan-studio/protocol';
import { boolFlag, type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';
import { openUrlInBrowser } from './start.js';

export async function runWebCommand(
  args: ParsedArgs,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('web', conn, json);
  conn.value.dispose();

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

    const res = await fetch(`${target.serverUrl}/api/auth/ticket`, {
      method: 'POST',
      headers: target.token ? { Authorization: `Bearer ${target.token}` } : {},
    });
    const raw = (await res.json()) as { ticket?: string; error?: import('@nan-studio/protocol').StudioError };
    if (!res.ok || !raw.ticket) {
      return emitResult('web', err(raw.error ?? makeError('UNAUTHENTICATED', `HTTP ${res.status}`)), json);
    }
    const nextQuery = nextPath?.startsWith('/') ? `&next=${encodeURIComponent(nextPath)}` : '';
    const url = `${target.serverUrl}/auth/redeem?ticket=${encodeURIComponent(raw.ticket)}${nextQuery}`;
    const opened = !json && boolFlag(args, 'open') ? openUrlInBrowser(url) : false;
    return emitResult(
      'web',
      ok({ url, ticket: raw.ticket, opened, ...(nextPath ? { next: nextPath } : {}) }),
      json,
      (v) => v.url,
    );
  } catch (cause) {
    return emitResult(
      'web',
      err(makeError('STORE_UNAVAILABLE', cause instanceof Error ? cause.message : String(cause))),
      json,
    );
  }
}

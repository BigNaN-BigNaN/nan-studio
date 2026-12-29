import { createInterface } from 'node:readline';
import type { WorkspaceMcpRow } from '@nan-studio/protocol';
import { spawn } from 'cross-spawn';

interface Status {
  name: string;
  authStatus: string;
  serverInfo?: unknown;
  toolsError?: string;
  tools?: Record<string, unknown>;
}
export function applyCodexStatus(rows: WorkspaceMcpRow[], statuses: Status[]) {
  for (const row of rows) {
    if (!row.effective.enabled) continue;
    const status = statuses.find((s) => s.name === row.name);
    if (!status) {
      row.connection = '与 CLI 不一致';
      continue;
    }
    if (status.authStatus === 'oAuth' || status.authStatus === 'oauth') row.auth = '已授权';
    if (status.authStatus === 'bearerToken') row.auth = '已配置令牌';
    if (
      status.authStatus === 'notLoggedIn' ||
      status.authStatus === 'not_logged_in' ||
      /\b401\b|unauthorized|auth(?:entication)? required/i.test(status.toolsError ?? '')
    )
      row.auth = '待认证';
    row.tools = Object.keys(status.tools ?? {}).filter((k) => /^[\w.-]{1,128}$/.test(k));
    if (row.auth === '待认证') row.connection = '待认证';
    else if (status.toolsError) row.connection = '连接失败';
    else if (status.serverInfo || row.tools.length) row.connection = '已连接';
  }
}

// One short-lived native status session, no thread or model request.
export async function codexStatus(bin: string, cwd: string, serverName?: string): Promise<Status[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['app-server'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    const result: Status[] = [];
    let id = 1,
      bytes = 0,
      done = false;
    const finish = (success = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      if (!success) {
        child.kill();
        reject(new Error('Codex status unavailable'));
      } else resolve(result);
    };
    const timer = setTimeout(() => finish(), 18000);
    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.on('error', () => finish());
    child.stdin.on('error', () => finish());
    child.on('close', () => finish());
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > 8388608) finish();
    });
    lines.on('line', (line) => {
      if (done) return;
      try {
        const message = JSON.parse(line);
        if (message.id !== id || message.method) return;
        if (message.error) return finish();
        if (id === 1) send({ method: 'initialized' });
        else {
          if (!Array.isArray(message.result.data)) return finish();
          result.push(...message.result.data);
          if (!message.result.nextCursor) return finish(true);
        }
        const cursor = id === 1 ? null : message.result.nextCursor;
        send({ method: 'mcpServerStatus/list', id: ++id, params: { cursor, limit: 50, serverName } });
      } catch {
        finish();
      }
    });
    send({
      method: 'initialize',
      id,
      params: { clientInfo: { name: 'nan_studio', title: 'NaN Studio', version: '1' } },
    });
  });
}

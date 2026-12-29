import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RemoteStudioClient } from '@nan-studio/client';
import type { ServerInfo } from '@nan-studio/protocol';

// A previous process may still have a discovery file during a restart.
// Require both a matching process (when supplied) and a successful handshake.
export async function waitForServer(
  home: string,
  options: { pid?: number; timeoutMs?: number } = {},
): Promise<ServerInfo> {
  const file = join(home, 'server.json');
  const end = Date.now() + (options.timeoutMs ?? 12_000);
  let status = 'missing metadata';
  do {
    try {
      const info = JSON.parse(readFileSync(file, 'utf8')) as ServerInfo;
      if (options.pid !== undefined && info.pid !== options.pid) {
        status = 'waiting for process ' + options.pid + ', found ' + info.pid;
      } else {
        const client = new RemoteStudioClient({
          baseUrl: `http://${info.host}:${info.port}`,
          token: info.token,
        });
        try {
          const hello = await client.hello();
          if (hello.ok) return info;
          status = 'handshake failed (' + hello.error.code + ')';
        } finally {
          client.dispose();
        }
      }
    } catch (error) {
      // Metadata may be replaced between read and parse. Never print it or the token.
      status = error instanceof SyntaxError ? 'incomplete server metadata' : 'server not reachable';
    }
    await delay(100);
  } while (Date.now() < end);
  throw new Error('Test server startup failed in ' + home + ' (' + status + ')');
}

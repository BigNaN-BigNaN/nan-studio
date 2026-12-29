import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type { Result, RuntimeChannel, ServerInfo, StudioError } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';
import { resolveRuntimeChannel, resolveStudioHome } from '@nan-studio/runtime';
import { type ParsedArgs, strFlag } from './args.js';

export interface ResolvedTarget {
  readonly channel: RuntimeChannel;
  readonly homeDir: string;
  readonly serverUrl?: string;
  readonly token?: string;
  readonly serverInfo?: ServerInfo;
}

const RESTRICTED_AGENT_DOMAINS = new Set(['server', 'hub', 'admin', 'update', 'operator', 'review']);

export function checkAgentCredentialGuard(
  channel: RuntimeChannel,
  domain: string,
  action: string | undefined,
): StudioError | null {
  const credToken = process.env['NAN_STUDIO_TOKEN'];
  const credChan = process.env['NAN_STUDIO_CRED_CHANNEL'];
  if (!credToken) return null;

  if (credChan && credChan !== channel) {
    return makeError(
      'CHANNEL_MISMATCH',
      `Inherited agent credential belongs to channel "${credChan}", cannot access "${channel}"`,
    );
  }
  if (RESTRICTED_AGENT_DOMAINS.has(domain)) {
    return makeError('FORBIDDEN', `Agent credential cannot invoke "${domain}" commands`);
  }
  if (domain === 'workspace' && action === 'lease') {
    return makeError('FORBIDDEN', 'Agent credential cannot invoke lease mutations directly');
  }
  return null;
}

export function resolveCliTarget(args: ParsedArgs): Result<ResolvedTarget, StudioError> {
  const flagChannel = strFlag(args, 'channel');
  let channel: RuntimeChannel;
  if (flagChannel) {
    if (flagChannel !== 'prod' && flagChannel !== 'dev' && flagChannel !== 'test') {
      return err(makeError('CHANNEL_INVALID', `Invalid --channel "${flagChannel}"`));
    }
    channel = flagChannel;
  } else {
    const chRes = resolveRuntimeChannel(process.env);
    if (!chRes.ok) return chRes;
    channel = chRes.value;
  }

  const flagHome = strFlag(args, 'home');
  const homeRes = resolveStudioHome(process.env, channel, flagHome);
  if (!homeRes.ok) return homeRes;
  const homeDir = homeRes.value;

  const flagServer = strFlag(args, 'server');
  const flagToken = strFlag(args, 'token') ?? process.env['NAN_STUDIO_TOKEN'];

  if (flagServer) {
    return ok({
      channel,
      homeDir,
      serverUrl: flagServer.replace(/\/+$/, ''),
      ...(flagToken ? { token: flagToken } : {}),
    });
  }

  const serverJsonPath = join(homeDir, 'server.json');
  if (existsSync(serverJsonPath)) {
    try {
      const info = JSON.parse(readFileSync(serverJsonPath, 'utf8')) as ServerInfo;
      return ok({
        channel,
        homeDir,
        serverUrl: `http://${info.host}:${info.port}`,
        token: flagToken ?? info.token,
        serverInfo: info,
      });
    } catch {
      // ignore invalid server.json
    }
  }

  return ok({ channel, homeDir, ...(flagToken ? { token: flagToken } : {}) });
}

export async function connectClient(
  target: ResolvedTarget,
): Promise<Result<RemoteStudioClient, StudioError>> {
  if (!target.serverUrl) {
    return err(
      makeError(
        'STORE_UNAVAILABLE',
        `No running server found for channel "${target.channel}" (home: ${target.homeDir}). Start one with "nan server start".`,
      ),
    );
  }
  const client = new RemoteStudioClient({
    baseUrl: target.serverUrl,
    ...(target.token ? { token: target.token } : {}),
  });
  const hello = await client.hello();
  if (!hello.ok) {
    client.dispose();
    return hello;
  }
  return ok(client);
}

export function resolveServerSpawnSpec(extraArgs: readonly string[]): {
  readonly execPath: string;
  readonly spawnArgs: readonly string[];
} {
  const entry = process.argv[1] ? resolve(process.argv[1]) : '';
  // When bundled as release dist/cli.js, sibling dist/server.js exists
  const siblingServer = entry ? resolve(entry, '..', 'server.js') : '';
  if (entry.endsWith('cli.js') && existsSync(siblingServer)) {
    return { execPath: process.execPath, spawnArgs: [siblingServer, ...extraArgs] };
  }
  // Dev / tsx execution: invoke CLI's own `server run` command with same execArgv
  return {
    execPath: process.execPath,
    spawnArgs: [...process.execArgv, entry, 'server', 'run', ...extraArgs],
  };
}

export async function waitForServerReady(
  homeDir: string,
  timeoutMs = 10_000,
  isChildExited?: () => boolean,
): Promise<Result<ServerInfo, StudioError>> {
  const serverJsonPath = join(homeDir, 'server.json');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(serverJsonPath)) {
      try {
        const info = JSON.parse(readFileSync(serverJsonPath, 'utf8')) as ServerInfo;
        const client = new RemoteStudioClient({
          baseUrl: `http://${info.host}:${info.port}`,
          token: info.token,
        });
        const h = await client.hello();
        client.dispose();
        if (h.ok) return ok(info);
      } catch {
        // retry until ready
      }
    }
    if (isChildExited?.()) {
      return err(
        makeError('LOCKED', `Server failed to start (studio.lock busy or bind error at ${homeDir})`),
      );
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return err(makeError('STORE_UNAVAILABLE', `Timed out waiting for server at ${homeDir}`));
}

export async function startDetachedServerProcess(opts: {
  readonly channel: RuntimeChannel;
  readonly homeDir: string;
  readonly port?: number;
  readonly host?: string;
  readonly federatedBind?: string | boolean;
  readonly roles?: string;
  readonly nodeId?: string;
  readonly joinToken?: string;
  readonly hubUrl?: string;
  readonly successorOfPid?: number;
}): Promise<Result<ServerInfo, StudioError>> {
  const extra: string[] = ['--channel', opts.channel, '--home', opts.homeDir];
  if (opts.port !== undefined) extra.push('--port', String(opts.port));
  if (opts.host) extra.push('--host', opts.host);
  if (opts.federatedBind === true) extra.push('--federated-bind');
  else if (typeof opts.federatedBind === 'string') extra.push('--federated-bind', opts.federatedBind);
  if (opts.roles) extra.push('--roles', opts.roles);
  if (opts.nodeId) extra.push('--node-id', opts.nodeId);
  if (opts.joinToken) extra.push('--join-token', opts.joinToken);
  if (opts.hubUrl) extra.push('--hub-url', opts.hubUrl);
  if (opts.successorOfPid !== undefined) extra.push('--successor-of', String(opts.successorOfPid));

  const spec = resolveServerSpawnSpec(extra);
  let childExited = false;
  const child = spawn(spec.execPath, [...spec.spawnArgs], {
    detached: true,
    stdio: 'ignore',
    env: process.env,
    windowsHide: true,
  });
  child.once('exit', () => {
    childExited = true;
  });
  child.unref();
  return waitForServerReady(opts.homeDir, 12_000, () => childExited);
}

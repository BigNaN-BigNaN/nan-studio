import { randomBytes, randomUUID } from 'node:crypto';
import type { FederatedRole, HubJoinRequest, HubJoinResponse } from '@nan-studio/protocol';
import { asFederatedNodeId, asWorkId, err, makeError, ok } from '@nan-studio/protocol';
import { resolveBuildInfo, startStudioServer } from '@nan-studio/server';
import { boolFlag, numFlag, type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget, startDetachedServerProcess } from '../../connect.js';
import { emitResult } from '../../output.js';

export async function runHubCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  if (action === 'init') {
    const port = numFlag(args, 'port');
    const bind = strFlag(args, 'federated-bind') ?? true;
    const roles = (strFlag(args, 'roles') as FederatedRole | undefined) ?? 'both';
    const nodeId = asFederatedNodeId(strFlag(args, 'node-id') ?? 'hub-main');
    const joinToken = strFlag(args, 'join-token') ?? randomBytes(16).toString('base64url');

    if (boolFlag(args, 'foreground')) {
      const res = await startStudioServer({
        channel: target.channel,
        homeDir: target.homeDir,
        ...(port !== undefined ? { port } : {}),
        federatedBind: bind,
        federationRoles: roles,
        nodeId,
        joinToken,
        registerSignalHandlers: true,
        onExitProcess: (c) => process.exit(c),
      });
      if (!res.ok) return emitResult('hub.init', res, json);
      emitResult(
        'hub.init',
        ok({ baseUrl: res.value.baseUrl, nodeId, roles, joinToken }),
        json,
        (v) => `Hub ready at ${v.baseUrl} nodeId=${v.nodeId} joinToken=${v.joinToken}`,
      );
      await new Promise(() => {});
      return 0;
    }

    const started = await startDetachedServerProcess({
      channel: target.channel,
      homeDir: target.homeDir,
      ...(port !== undefined ? { port } : {}),
      federatedBind: bind,
      roles,
      nodeId,
      joinToken,
    });
    if (!started.ok) return emitResult('hub.init', started, json);
    const info = started.value;
    return emitResult(
      'hub.init',
      ok({
        baseUrl: `http://${info.host}:${info.port}`,
        pid: info.pid,
        nodeId: info.nodeId ?? nodeId,
        roles,
        joinToken,
      }),
      json,
      (v) => `Hub started at ${v.baseUrl} (pid=${v.pid}) nodeId=${v.nodeId} joinToken=${v.joinToken}`,
    );
  }

  if (action === 'join') {
    const hubUrl = (strFlag(args, 'hub-url') ?? args.positionals[2])?.replace(/\/+$/, '');
    const joinToken = strFlag(args, 'token') ?? strFlag(args, 'join-token');
    if (!hubUrl || !joinToken) {
      return emitResult(
        'hub.join',
        err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan hub join <hubUrl> --token <joinToken>')),
        json,
      );
    }

    const roles = (strFlag(args, 'roles') as FederatedRole | undefined) ?? 'node';
    const nodeId = strFlag(args, 'node-id') ?? `node-${randomBytes(4).toString('hex')}`;
    const memberToken = strFlag(args, 'member-token');
    const port = numFlag(args, 'port');
    const bind = strFlag(args, 'federated-bind') ?? true;

    // If local server is already running with federation, register directly; otherwise start Node server with auto-join
    if (target.serverUrl) {
      const cfgRes = await (
        await fetch(`${target.serverUrl}/api/config/snapshot`, {
          headers: target.token ? { Authorization: `Bearer ${target.token}` } : {},
        })
      )
        .json()
        .catch(() => null);
      const workspaces =
        (cfgRes as { workspaces?: readonly { id: string; title: string; isolation: string }[] } | null)
          ?.workspaces ?? [];
      const build = resolveBuildInfo(target.channel);
      const reqBody: HubJoinRequest = {
        nodeId: asFederatedNodeId(nodeId),
        displayName: strFlag(args, 'name') ?? nodeId,
        baseUrl: target.serverUrl,
        joinToken,
        ...(memberToken ? { memberToken } : {}),
        channel: target.channel,
        protocolMajor: build.protocol.major,
        buildId: build.buildId,
        roles,
        workspaces: workspaces.map((w) => ({
          workspaceId: w.id as never,
          title: w.title,
          isolation: w.isolation as never,
        })),
      };
      const res = await fetch(`${hubUrl}/api/federation/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
      });
      const raw = (await res.json()) as unknown;
      if (!res.ok) {
        const e = (raw as { error?: import('@nan-studio/protocol').StudioError }).error;
        return emitResult(
          'hub.join',
          err(e ?? makeError('FEDERATED_AUTH_FAILED', `HTTP ${res.status}`)),
          json,
        );
      }
      return emitResult('hub.join', ok(raw as HubJoinResponse), json);
    }

    const started = await startDetachedServerProcess({
      channel: target.channel,
      homeDir: target.homeDir,
      ...(port !== undefined ? { port } : {}),
      federatedBind: bind,
      roles,
      nodeId,
      joinToken,
      hubUrl,
    });
    return emitResult(
      'hub.join',
      started,
      json,
      (info) => `Node joined Hub ${hubUrl} as ${info.nodeId ?? nodeId} (pid=${info.pid})`,
    );
  }

  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('hub', conn, json);
  const client = conn.value;

  try {
    if (action === 'status' || action === undefined) {
      return emitResult('hub.status', await client.getFederationStatus(), json);
    }
    if (action === 'members') {
      return emitResult('hub.members', await client.listFederatedMembers(), json, (list) =>
        list.map((m) => `${m.nodeId}\t${m.status}\t${m.roles}\t${m.baseUrl}`).join('\n'),
      );
    }
    if (action === 'workspaces') {
      return emitResult('hub.workspaces', await client.listFederatedWorkspaces(), json, (list) =>
        list.map((w) => `${w.nodeId}\t${w.workspaceId}\t${w.isolation}\t${w.title}`).join('\n'),
      );
    }
    if (action === 'sync') {
      const resp = await fetch(`${target.serverUrl}/api/federation/sync`, {
        method: 'POST',
        headers: target.token ? { Authorization: `Bearer ${target.token}` } : {},
      });
      const data = await resp.json();
      return emitResult(
        'hub.sync',
        resp.ok ? ok(data) : err(makeError('FEDERATION_DISABLED', `HTTP ${resp.status}`)),
        json,
      );
    }
    if (action === 'dispatch') {
      const nodeId = args.positionals[2];
      const rawCmd = strFlag(args, 'command');
      if (!nodeId || !rawCmd) {
        return emitResult(
          'hub.dispatch',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan hub dispatch <nodeId> --command <json>')),
          json,
        );
      }
      const cmd = JSON.parse(rawCmd) as unknown;
      const idem = strFlag(args, 'idempotency-key') ?? randomUUID();
      return emitResult(
        'hub.dispatch',
        await client.dispatchFederated({
          targetNodeId: asFederatedNodeId(nodeId),
          command: cmd,
          idempotencyKey: idem,
        }),
        json,
      );
    }
    if (action === 'diff') {
      const nodeId = args.positionals[2];
      const workId = args.positionals[3];
      if (!nodeId || !workId) {
        return emitResult(
          'hub.diff',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan hub diff <nodeId> <workId> [--file <p>]')),
          json,
        );
      }
      const file = strFlag(args, 'file');
      if (file) {
        return emitResult(
          'hub.diff',
          await client.getFederatedDiffFile(asFederatedNodeId(nodeId), asWorkId(workId), file),
          json,
        );
      }
      return emitResult(
        'hub.diff',
        await client.getFederatedDiffSummary(asFederatedNodeId(nodeId), asWorkId(workId)),
        json,
      );
    }
    return emitResult(
      'hub',
      err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown hub action "${action}"`)),
      json,
    );
  } finally {
    client.dispose();
  }
}

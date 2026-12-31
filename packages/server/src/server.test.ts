import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { RemoteStudioClient } from '@nan-studio/client';
import type {
  FederatedNodeSummaryDto,
  FederatedSummaryEnvelope,
  PlanCanvasSidecarState,
  StreamFrame,
} from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  asAgentRef,
  asCanvasGroupId,
  asFederatedNodeId,
  asLeaseId,
  asMaterialBatchId,
  asNodeId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  BUILTIN_THEMES,
  CONFIG_IF_MATCH_ABSENT,
  createEmptyCanvasSidecar,
  makeAssistantNodeRunId,
} from '@nan-studio/protocol';
import { NodeSqliteDriver } from '@nan-studio/runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSummaryEventAllowed } from './federation/index.js';
import { compareSemverVersions } from './http.js';
import { type StudioServerHandle, startStudioServer } from './index.js';

const handles: StudioServerHandle[] = [];
const tempDirs: string[] = [];

function makeTempHome(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  vi.stubEnv('CODEX_HOME', makeTempHome('nan-srv-codex-'));
  vi.stubEnv('OPENAI_API_KEY', '');
});

afterEach(async () => {
  while (handles.length > 0) {
    const h = handles.pop()!;
    await h.stop();
  }
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite handle release lag
    }
  }
});

describe('packages/server lifecycle, HTTP/WS & Hub Federation', () => {
  it('[PLAN-S01] [PLAN-S02] freezes commands and replays a snapshot without appending events', async () => {
    const homeDir = makeTempHome('nan-snapshot-');
    const first = await startStudioServer({ homeDir, channel: 'test', port: 0 });
    if (!first.ok) throw Error(first.error.message);
    try {
      for (const id of ['first', 'second']) {
        const ack = await first.value.engine.client.dispatch({
          type: 'plan.create',
          planId: asPlanId(id),
          scope: { kind: 'global' },
          title: id,
          goal: id,
        });
        expect(ack.ok).toBe(true);
      }
    } finally {
      await first.value.stop();
    }
    const db = new NodeSqliteDriver().open(join(homeDir, 'runtime', 'studio.db'));
    db.exec("INSERT INTO meta VALUES('frozen_plan','first')");
    db.close();
    const copy = await startStudioServer({ homeDir, channel: 'test', port: 0 });
    if (!copy.ok) throw Error(copy.error.message);
    handles.push(copy.value);
    const { baseUrl, info, engine } = copy.value;
    const request = (path: string, method = 'GET') =>
      fetch(baseUrl + '/api/' + path, { method, headers: { Authorization: 'Bearer ' + info.token } });
    const data = (await (await request('snapshot')).json()) as { position: number };
    expect(engine.host.listPlans()).toHaveLength(2);
    expect((await request('commands', 'POST')).status).toBe(403);
    expect((await request('plans/first', 'DELETE')).status).toBe(403);
    expect((await request('snapshot?position=0', 'POST')).status).toBe(400);
    expect((await request('snapshot?position=1', 'POST')).status).toBe(200);
    expect(engine.host.listPlans()).toHaveLength(1);
    expect((await request('snapshot?position=' + data.position, 'POST')).status).toBe(200);
    expect(engine.host.listPlans()).toHaveLength(2);
    expect(((await (await request('snapshot')).json()) as { events: unknown[] }).events).toHaveLength(
      data.position,
    );
  });
  it('[WORK-W06] replays frame zero and independently catches up listeners over WebSocket', async () => {
    const started = await startStudioServer({
      homeDir: makeTempHome('nan-srv-turn-stream-'),
      channel: 'test',
      port: 0,
    });
    if (!started.ok) throw new Error(started.error.message);
    handles.push(started.value);
    const { engine, baseUrl, info } = started.value;
    const sockets: WebSocket[] = [];
    const client = new RemoteStudioClient({
      baseUrl,
      token: info.token,
      wsFactory: (url, protocols) => {
        const socket = new WebSocket(url, protocols);
        sockets.push(socket);
        return socket;
      },
    });
    const turn = asTurnId('turn_replay');
    const liveTurn = asTurnId('turn_live');
    const stream = engine.host.streamHub;
    const sink = stream.createSink(turn);
    const card: StreamFrame[] = [];
    const detail: StreamFrame[] = [];
    const live: StreamFrame[] = [];
    const poll = (frames: StreamFrame[]) => expect.poll(() => frames.map((frame) => frame.data));
    try {
      sink.write('text', 'first');
      await stream.flush(turn);
      const closeCard = client.subscribeStream(turn, { fromOffset: 0 }, (batch) => card.push(...batch));
      await poll(card).toEqual(['first']);

      sink.write('text', 'second');
      await stream.flush(turn);
      await poll(card).toEqual(['first', 'second']);
      client.subscribeStream(turn, { fromOffset: 0 }, (batch) => detail.push(...batch));
      await poll(detail).toEqual(['first', 'second']);
      closeCard();

      client.subscribeStream(liveTurn, { fromOffset: 0 }, (batch) => live.push(...batch));
      const socket = sockets[0]!;
      // The pong confirms the server has processed the live subscription before the first write.
      await new Promise<void>((resolve) => {
        const onMessage = (event: MessageEvent) => {
          if (JSON.parse(String(event.data)).t !== 'pong') return;
          socket.removeEventListener('message', onMessage);
          resolve();
        };
        socket.addEventListener('message', onMessage);
        socket.send(JSON.stringify({ t: 'ping' }));
      });
      stream.createSink(liveTurn).write('text', 'only live frame');
      await stream.close(liveTurn);
      await poll(live).toEqual(['only live frame']);

      socket.close();
      sink.write('text', 'third');
      await stream.close(turn);
      await poll(detail).toEqual(['first', 'second', 'third']);
      expect(sockets).toHaveLength(2);
      expect(card.map((frame) => frame.offset)).toEqual([0, 1]);
      expect(detail.map((frame) => frame.offset)).toEqual([0, 1, 2]);
      expect(live.map((frame) => frame.offset)).toEqual([0]);
    } finally {
      client.dispose();
    }
  });

  it('starts in single-machine default mode (no federation shell, loopback only) and enforces studio.lock', async () => {
    const home = makeTempHome('nan-srv-single-');
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    expect(started.value.info.host).toBe('127.0.0.1');
    expect(started.value.info.federatedBind).toBe(false);
    expect(existsSync(join(home, 'server.json'))).toBe(true);
    expect(existsSync(join(home, 'studio.lock'))).toBe(true);

    // Duplicate instance on same home must fail with PORT_OR_LOCK_BUSY
    const dup = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.error.code).toBe('LOCKED');
    }

    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });
    const hello = await client.hello();
    expect(hello.ok).toBe(true);
    if (hello.ok) {
      expect(hello.value.federationEnabled).toBe(false);
    }

    const fedStatus = await client.getFederationStatus();
    expect(fedStatus.ok).toBe(true);
    if (fedStatus.ok) {
      expect(fedStatus.value.enabled).toBe(false);
    }

    // Federation endpoints blocked in single-machine mode
    const fedMembers = await client.listFederatedMembers();
    expect(fedMembers.ok).toBe(false);
    if (!fedMembers.ok) {
      expect(fedMembers.error.code).toBe('FEDERATION_DISABLED');
    }

    client.dispose();
  });

  it('handles Idempotency-Key deduplication, 422 mismatch, If-Match 412, browser ticket cookie, and WS subscriptions', async () => {
    const home = makeTempHome('nan-srv-api-');
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });

    // WS subscription check
    const planUpdates: unknown[] = [];
    const unsub = client.subscribeList('plans', (c: unknown) => planUpdates.push(c));

    // Idempotent command dispatch
    const cmd1 = {
      type: 'plan.create' as const,
      planId: asPlanId('plan-1'),
      scope: { kind: 'global' as const },
      title: 'Auth Plan',
      goal: 'Verify auth and WS',
    };
    const ack1 = await client.dispatch(cmd1, { idempotencyKey: 'idem-plan-1' });
    expect(ack1.ok).toBe(true);
    const retired = await fetch(started.value.baseUrl + '/api/leases/missing/resolve-conflict', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + started.value.info.token, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(retired.status).toBe(404);
    for (const type of [
      'lease.resolve_conflict',
      'plan.land_preflight',
      'plan.land_approve',
      'plan.land_confirm_manual',
    ]) {
      const response = await fetch(started.value.baseUrl + '/api/commands', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + started.value.info.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command: { type, planId: cmd1.planId, leaseId: 'missing' },
          idempotencyKey: type,
        }),
      });
      expect([400, 422]).toContain(response.status);
    }
    const preview = await client.previewPlanRedraft(cmd1.planId, asPlanNodeId('missing'));
    expect(preview.ok && preview.value.nodeIds).toEqual([]);
    const ack2 = await client.dispatch(cmd1, { idempotencyKey: 'idem-plan-1' });
    expect(ack2.ok).toBe(true);
    if (ack1.ok && ack2.ok) {
      expect(ack2.value.toSeq).toBe(ack1.value.toSeq);
    }

    // Idempotency mismatch -> 422
    const mismatch = await client.dispatch(
      {
        type: 'plan.create',
        planId: asPlanId('plan-2'),
        scope: { kind: 'global' },
        title: 'Different',
        goal: 'Other',
      },
      { idempotencyKey: 'idem-plan-1' },
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.error.code).toBe('IDEMPOTENCY_MISMATCH');
    }

    // If-Match 412 conflict check on config
    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    expect(snap.ok && snap.value.assistantEngineResolution?.kind).toMatch(/^(pending|unavailable|ready)$/);
    const badPut = await client.putConfig('settings', 'settings', '{}', 'wrong-etag');
    expect(badPut.ok).toBe(false);
    if (!badPut.ok) {
      expect(badPut.error.code).toBe('CONFIG_CONFLICT');
    }

    // If-None-Match: * prevents concurrent creation; stale If-Match rejects writes/deletes after removal
    const treeDoc = JSON.stringify({
      schemaVersion: 1,
      id: 'assistant',
      baseBuiltinVersion: 5,
      baseBuiltinIds: ['plan.branch'],
      nodes: [{ kind: 'inline', id: 'plan.branch', title: '规则', text: '内容' }],
    });
    const createdTree = await client.putConfig(
      'prompt-trees',
      'assistant',
      treeDoc,
      CONFIG_IF_MATCH_ABSENT,
      'global',
    );
    expect(createdTree.ok).toBe(true);
    const secondCreate = await client.putConfig(
      'prompt-trees',
      'assistant',
      treeDoc,
      CONFIG_IF_MATCH_ABSENT,
      'global',
    );
    expect(secondCreate.ok).toBe(false);
    if (!secondCreate.ok) {
      expect(secondCreate.error.code).toBe('CONFIG_CONFLICT');
    }
    const deletedTree = await client.deleteConfig(
      'prompt-trees',
      'assistant',
      createdTree.ok ? createdTree.value.etag : '',
      'global',
    );
    expect(deletedTree.ok).toBe(true);
    const staleAfterDelete = await client.putConfig(
      'prompt-trees',
      'assistant',
      treeDoc,
      createdTree.ok ? createdTree.value.etag : '',
      'global',
    );
    expect(staleAfterDelete.ok).toBe(false);
    if (!staleAfterDelete.ok) {
      expect(staleAfterDelete.error.code).toBe('CONFIG_CONFLICT');
    }
    const contradictory = await fetch(`${started.value.baseUrl}/api/config/prompt-trees/assistant`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${started.value.info.token}`,
        'Content-Type': 'application/json',
        'If-Match': '*',
        'If-None-Match': '*',
      },
      body: JSON.stringify({ content: treeDoc, layer: 'global' }),
    });
    expect(contradictory.status).toBe(400);

    // Browser ticket -> cookie redemption
    const ticketRes = await fetch(`${started.value.baseUrl}/api/auth/ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${started.value.info.token}` },
    });
    expect(ticketRes.status).toBe(200);
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    const redeemRes = await fetch(
      `${started.value.baseUrl}/auth/redeem?ticket=${encodeURIComponent(ticket)}`,
      {
        redirect: 'manual',
      },
    );
    expect(redeemRes.status).toBe(302);
    const setCookie = redeemRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`nan_sid_test_${started.value.info.port}=`);
    const cookieVal = setCookie.split(';')[0]!;
    const authedHello = await fetch(`${started.value.baseUrl}/api/hello`, {
      headers: { Cookie: cookieVal },
    });
    expect(authedHello.status).toBe(200);

    // Wait briefly for WS frame delivery
    await new Promise((r) => setTimeout(r, 150));
    expect(planUpdates.length).toBeGreaterThanOrEqual(1);

    unsub();
    client.dispose();
  });

  it('survives malformed upgrades, and keeps agent tokens, stored files and MCP credentials contained', async () => {
    vi.stubEnv(
      'PATH',
      join(import.meta.dirname, '../../../tests/fakes/engines') + delimiter + process.env['PATH'],
    );
    const wsRoot = makeTempHome('nan-srv-sec-ws-');
    const started = await startStudioServer({
      homeDir: makeTempHome('nan-srv-sec-'),
      channel: 'test',
      port: 0,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);
    const { baseUrl, info, engine } = started.value;

    await new Promise<void>((done) => {
      const sock = connect(info.port, '127.0.0.1', () =>
        sock.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'),
      );
      sock.on('error', () => {});
      sock.on('close', () => done());
    });

    const client = new RemoteStudioClient({ baseUrl, token: info.token });
    const register = { id: 'ws_sec', rootPath: wsRoot, configMode: 'repo', setCurrent: true } as const;
    expect((await client.registerWorkspace(register)).ok).toBe(true);
    const manifest = JSON.stringify({ command: 'x', env: { KEY: 'mcp-secret' } });
    expect((await client.putConfig('assets', 'mcp/demo', manifest, '*', 'global')).ok).toBe(true);

    const runId = asRunId('run_sec');
    const run = { type: 'run.create', runId, agentId: ASSISTANT_AGENT_ID, title: 'r' } as const;
    expect((await client.dispatch({ ...run, workspaceId: asWorkspaceId('ws_sec') })).ok).toBe(true);
    const agentToken = engine.host.ports.credentials.issue({
      turnId: asTurnId('t_sec'),
      runId,
      origin: { kind: 'chat' },
      scopes: ['read'],
    })['NAN_STUDIO_TOKEN']!;
    const call = (token: string, method: string, path: string, body?: object) =>
      fetch(baseUrl + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });

    for (const [method, path] of [
      ['POST', '/api/admin/shutdown'],
      ['POST', '/api/workspaces/orphans/gc'],
      ['POST', '/api/locks/force-release'],
      ['POST', '/api/federation/commands'],
    ] as const) {
      expect((await call(agentToken, method, path, {})).status, path).toBe(403);
    }
    const create = (workspaceId: string) => ({
      command: { type: 'plan.create', scope: { kind: 'workspace', workspaceId }, title: 't', goal: 'g' },
    });
    expect((await call(agentToken, 'POST', '/api/commands', create('ws_sec'))).status).toBe(200);
    expect((await call(agentToken, 'POST', '/api/commands', create('other'))).status).toBe(403);

    expect(await (await call(agentToken, 'GET', '/api/config/snapshot')).text()).not.toContain('mcp-secret');
    expect(await (await call(info.token, 'GET', '/api/config/snapshot')).text()).toContain('mcp-secret');

    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const put = await fetch(`${baseUrl}/api/blobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'image/svg+xml' },
      body: svg,
    });
    const { sha256 } = (await put.json()) as { sha256: string };
    for (const query of ['', '?mime=text/html']) {
      const got = await call(info.token, 'GET', `/api/blobs/${sha256}${query}`);
      expect(got.headers.get('x-content-type-options')).toBe('nosniff');
      expect(got.headers.get('content-security-policy')).toContain('sandbox');
      expect(got.headers.get('content-disposition')).toBe('attachment');
    }

    const outside = join(makeTempHome('nan-srv-sec-out-'), 'victim.txt');
    writeFileSync(outside, 'ORIGINAL');
    const diff = (left: object, right: object) =>
      call(info.token, 'POST', '/api/diff/summary', { workspaceId: 'ws_sec', left, right });
    const inject = { kind: 'commit', sha: `--output=${outside}` };
    expect((await diff(inject, { kind: 'commit', sha: 'HEAD' })).ok).toBe(false);
    expect(readFileSync(outside, 'utf8')).toBe('ORIGINAL');
    const elsewhere = { kind: 'worktree', cwd: dirname(outside) };
    expect((await diff({ kind: 'commit', sha: 'HEAD' }, elsewhere)).status).toBe(403);

    expect((await call(info.token, 'GET', '/api/hello')).status).toBe(200);
    client.dispose();
  });

  it('supports Hub + Node federation: H7 join, A3 summary pull, command forwarding, and offline blocking', async () => {
    const hubHome = makeTempHome('nan-fed-hub-');
    const nodeHome = makeTempHome('nan-fed-node-');

    const hub = await startStudioServer({
      homeDir: hubHome,
      channel: 'test',
      port: 0,
      federatedBind: true,
      federationRoles: 'hub',
      nodeId: asFederatedNodeId('hub-main'),
      joinToken: 'secret-join-123',
    });
    expect(hub.ok).toBe(true);
    if (!hub.ok) return;
    handles.push(hub.value);

    const node = await startStudioServer({
      homeDir: nodeHome,
      channel: 'test',
      port: 0,
      federatedBind: true,
      federationRoles: 'node',
      nodeId: asFederatedNodeId('node-worker-1'),
    });
    expect(node.ok).toBe(true);
    if (!node.ok) return;
    handles.push(node.value);

    // Reject wrong join token
    const badJoin = await node.value.federation.joinHub(hub.value.baseUrl, 'wrong-token');
    expect(badJoin.ok).toBe(false);
    if (!badJoin.ok) {
      expect(badJoin.error.code).toBe('FEDERATED_AUTH_FAILED');
    }

    // Valid join
    const goodJoin = await node.value.federation.joinHub(hub.value.baseUrl, 'secret-join-123', 'Worker 1');
    expect(goodJoin.ok).toBe(true);
    if (!goodJoin.ok) return;

    // The shared join token must not be enough to take over an existing node.
    const takeover = {
      nodeId: 'node-worker-1',
      displayName: 'Impostor',
      baseUrl: 'http://127.0.0.1:9',
      joinToken: 'secret-join-123',
      channel: 'test',
      protocolMajor: hub.value.info.build.protocol.major,
      buildId: 'x',
      roles: 'node',
      workspaces: [],
    };
    const joinAs = (body: object) =>
      fetch(`${hub.value.baseUrl}/api/federation/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await joinAs(takeover)).status).toBe(403);
    expect((await joinAs({ ...takeover, nodeId: 'hub-main' })).status).toBe(403);
    expect(hub.value.federation.directory.getMember('node-worker-1')?.node.baseUrl).toBe(node.value.baseUrl);
    // The real node kept its credential and can rejoin.
    const rejoin = await node.value.federation.joinHub(hub.value.baseUrl, 'secret-join-123', 'Worker 1');
    expect(rejoin.ok && rejoin.value.memberToken).toBe(goodJoin.value.memberToken);
    expect(JSON.stringify(hub.value.federation.getStatus())).not.toContain('secret-join-123');

    // Dispatch work on Node via Hub federated command forward
    const hubClient = new RemoteStudioClient({
      baseUrl: hub.value.baseUrl,
      token: hub.value.info.token,
    });
    const workId = asWorkId('work-fed-1');
    const fedAck = await hubClient.dispatchFederated({
      targetNodeId: asFederatedNodeId('node-worker-1'),
      idempotencyKey: 'fed-create-1',
      command: {
        type: 'work.create',
        workId,
        title: 'Federated Work',
        goal: 'Run on node-worker-1',
        source: {
          kind: 'linear',
          steps: [{ id: 's1', name: 'Sim', executor: { kind: 'simulated' } }],
        },
      },
    });
    expect(fedAck.ok).toBe(true);

    // Pull summary events + DTO to Hub
    const syncRes = await hub.value.federation.syncer.syncNow();
    expect(syncRes.syncedNodes).toBeGreaterThanOrEqual(1);
    // Note: acceptJoin triggers an initial sync, so appliedEvents may be >= 0 on subsequent syncNow
    expect(syncRes.appliedEvents).toBeGreaterThanOrEqual(0);

    // B3: Verify strict event allowlist, explicit Summary DTO, and zero transcript/plan/patch/blob leaks
    expect(isSummaryEventAllowed('work.started')).toBe(true);
    expect(isSummaryEventAllowed('node.awaiting')).toBe(true);
    expect(isSummaryEventAllowed('lease.mounted')).toBe(true);
    expect(isSummaryEventAllowed('plan.created')).toBe(false);
    expect(isSummaryEventAllowed('plan.branch_added')).toBe(false);
    expect(isSummaryEventAllowed('turn.frame')).toBe(false);
    expect(isSummaryEventAllowed('blackboard.patched')).toBe(false);

    const nodeSummaryRes = await fetch(`${node.value.baseUrl}/api/federation/summary`, {
      headers: { Authorization: `Bearer ${node.value.info.token}` },
    });
    expect(nodeSummaryRes.status).toBe(200);
    const nodeSummary = (await nodeSummaryRes.json()) as FederatedNodeSummaryDto;
    expect(nodeSummary.nodeId).toBe('node-worker-1');
    expect(nodeSummary.health).toBe('online');
    expect(nodeSummary.plans).toEqual([]);
    expect(nodeSummary.works.some((w) => w.id === workId)).toBe(true);

    const sumEvRes = await fetch(`${node.value.baseUrl}/api/federation/summary-events?afterGlobalPos=0`, {
      headers: { Authorization: `Bearer ${node.value.info.token}` },
    });
    expect(sumEvRes.status).toBe(200);
    const sumEvText = await sumEvRes.text();
    const sumEvents = JSON.parse(sumEvText) as readonly FederatedSummaryEnvelope[];
    expect(sumEvents.length).toBeGreaterThanOrEqual(1);
    for (const item of sumEvents) {
      expect(item.event.type.startsWith('plan.')).toBe(false);
      expect(item.event.type).not.toBe('turn.frame');
    }
    expect(sumEvText).not.toContain('transcriptRef');
    expect(sumEvText).not.toContain('turn.frame');
    expect(sumEvText).not.toContain('"patch"');
    expect(sumEvText).not.toContain('"bytes"');

    const status = await hubClient.getFederationStatus();
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.value.works.some((w) => w.summary.id === workId && w.nodeId === 'node-worker-1')).toBe(
        true,
      );
    }

    // Read full remote Work via Hub proxy
    const remoteWork = await hubClient.getFederatedWork(asFederatedNodeId('node-worker-1'), workId);
    expect(remoteWork.ok).toBe(true);
    if (remoteWork.ok) {
      expect(remoteWork.value.title).toBe('Federated Work');
    }

    // Stop Node -> 2 sync failures transition node to offline -> block new Work dispatch
    await node.value.stop();
    await hub.value.federation.syncer.syncNow();
    await hub.value.federation.syncer.syncNow();

    const blockedAck = await hubClient.dispatchFederated({
      targetNodeId: asFederatedNodeId('node-worker-1'),
      idempotencyKey: 'fed-create-offline',
      command: {
        type: 'work.create',
        workId: asWorkId('work-fed-2'),
        title: 'Should fail offline',
        goal: 'Blocked',
        source: { kind: 'linear', steps: [] },
      },
    });
    expect(blockedAck.ok).toBe(false);
    if (!blockedAck.ok) {
      expect(blockedAck.error.code).toBe('FEDERATED_NODE_OFFLINE');
    }

    // Check JSONL audit log written
    mkdirSync(join(hubHome, 'logs'), { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const logText = readFileSync(join(hubHome, 'logs', `server-${day}.jsonl`), 'utf8');
    expect(logText).toContain('server.started');

    hubClient.dispose();
  });

  it('[CHAT-E07] previews model sources, rejects unsafe input and reports structured errors over HTTP', async () => {
    const started = await startStudioServer({
      homeDir: makeTempHome('model-preview-'),
      channel: 'test',
      port: 0,
    });
    if (!started.ok) throw new Error(started.error.message);
    handles.push(started.value);
    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });
    expect(
      await client.previewModelConfig({ engine: 'native', modelConfig: { model: 'temporary' } }),
    ).toMatchObject({ ok: true, value: { target: { id: 'temporary' }, sources: { model: 'explicit' } } });
    expect(
      await client.previewModelConfig({ engine: 'native', modelConfig: { model: '@missing' } }),
    ).toMatchObject({ ok: false, error: { code: 'MODEL_ALIAS_NOT_FOUND' } });
    expect(await client.previewModelConfig({ engine: 'native', modelConfig: { fast: 'on' } })).toMatchObject({
      ok: false,
      error: { code: 'MODEL_PARAMETER_UNSUPPORTED' },
    });
    expect(
      await client.previewModelConfig({ engine: 'native', modelConfig: { contextWindow: -2 } }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_COMMAND_PAYLOAD' } });
  });
  it('[PLAN-B29] projects advanced agent defaults in a fresh snapshot without a node override', async () => {
    const homeDir = makeTempHome('expected-agent-');
    const start = await startStudioServer({ homeDir, channel: 'test', port: 0 });
    if (!start.ok) throw new Error(start.error.message);
    handles.push(start.value);
    const client = new RemoteStudioClient({ baseUrl: start.value.baseUrl, token: start.value.info.token });
    vi.stubEnv('NAN_FAKE_SCRIPT', 'advanced_catalog');
    vi.stubEnv(
      'PATH',
      join(import.meta.dirname, '../../../tests/fakes/engines') + delimiter + process.env['PATH'],
    );
    try {
      const config =
        '---\nschemaVersion: 1\nname: projected\nengine: cursor\nmodelConfig: {model: gpt-6.2-sol, reasoningEffort: high}\n---\nPersona\n';
      const put = await client.putConfig('agents', 'projected', config, '*');
      expect(put).toMatchObject({ ok: true });
      const unsupported = config.replace('reasoningEffort: high', 'reasoningEffort: low');
      expect(
        await client.putConfig('agents', 'projected', unsupported, put.ok ? put.value.etag : '*'),
      ).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_UNSUPPORTED' } });
      const snapshot = await client.getConfigSnapshot();
      expect(
        snapshot.ok && snapshot.value.agents.find((a) => a.id === 'projected')?.config?.resolvedModelConfig,
      ).toMatchObject({ target: { id: 'gpt-6.2-sol-high' }, reasoningEffort: 'high' });
    } finally {
      client.dispose();
    }
  });
  it('[CHAT-E07] rejects advanced HTTP saves before persisting defaults, assistant and agent profiles', async () => {
    const started = await startStudioServer({
      homeDir: makeTempHome('invalid-effort-'),
      channel: 'test',
      port: 0,
    });
    if (!started.ok) throw new Error(started.error.message);
    handles.push(started.value);
    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });
    const before = await client.getConfigSnapshot();
    if (!before.ok) throw new Error(before.error.message);
    const modelConfig = { model: 'legacy-custom', reasoningEffort: 'unknown' };
    for (const data of [
      { defaultEngine: 'native', defaultModelConfig: modelConfig },
      { assistant: { engine: 'native', modelConfig } },
      { engines: { native: { defaultModelConfig: modelConfig } } },
    ]) {
      const result = await client.putConfig('settings', 'settings', JSON.stringify(data), '*');
      expect(result).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_UNSUPPORTED' } });
    }
    const profiles = {
      activeProfileId: 'a',
      profiles: [
        { id: 'a', name: 'primary', engine: 'native', modelConfig: {} },
        { id: 'b', name: 'invalid', engine: 'native', modelConfig },
      ],
    };
    const bad = await client.putConfig(
      'agents',
      'invalid-option',
      `---\nschemaVersion: 1\nname: sample\nmodelProfiles: ${JSON.stringify(profiles)}\n---\nPersona\n`,
      '*',
    );
    expect(bad).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_UNSUPPORTED' } });
    const after = await client.getConfigSnapshot();
    expect(after.ok && after.value.settings).toEqual(before.value.settings);
    expect(after.ok && after.value.agents).toEqual(before.value.agents);
    client.dispose();
  });
  it('serves /api/engines models, auth, tool validation, cli-jobs 404, and enforces 403 for agent tokens', async () => {
    const home = makeTempHome('nan-srv-cli-');
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });

    const enginesRes = await client.listEngines(false);
    expect(enginesRes.ok).toBe(true);
    const refreshed = await client.getConfigSnapshot();
    expect(refreshed.ok && refreshed.value.assistantEngineResolution?.kind).toMatch(/^(ready|unavailable)$/);
    if (enginesRes.ok) {
      const agy = enginesRes.value.find((e) => e.id === 'agy');
      expect(agy?.installCommand).toBeTruthy();
      expect(agy?.modelOptions?.length).toBeGreaterThan(0);
    }

    const modelsRes = await client.getEngineModels('codex', false);
    expect(modelsRes.ok).toBe(true);
    if (modelsRes.ok) {
      expect(modelsRes.value.engine).toBe('codex');
      expect(modelsRes.value.modelOptions.length).toBeGreaterThan(0);
    }

    const authRes = await client.getEngineAuth('agy', false);
    expect(authRes.ok).toBe(true);

    const badTool = await client.startEngineToolJob('native' as never, 'install');
    expect(badTool.ok).toBe(false);

    const missingJob = await client.getCliJob('missing-job-id');
    expect(missingJob.ok).toBe(false);
    if (!missingJob.ok) {
      expect(missingJob.error.code).toBe('CLI_JOB_NOT_FOUND');
    }

    // Agent turn token must be rejected with 403 FORBIDDEN on CLI management routes
    const agentEnv = started.value.auth['opts'].turnCredentials.issue({
      turnId: 't_cli_guard' as never,
      runId: 'r_cli_guard' as never,
      origin: { kind: 'work' },
      scopes: ['read'],
    });
    const agentClient = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: agentEnv['NAN_STUDIO_TOKEN']!,
    });
    const forbiddenTool = await agentClient.startEngineToolJob('codebuddy', 'install');
    expect(forbiddenTool.ok).toBe(false);
    if (!forbiddenTool.ok) {
      expect(forbiddenTool.error.code).toBe('FORBIDDEN');
    }
    const forbiddenKey = await agentClient.setCodebuddyApiKey('secret', 'ioa');
    expect(forbiddenKey.ok).toBe(false);
    if (!forbiddenKey.ok) {
      expect(forbiddenKey.error.code).toBe('FORBIDDEN');
    }

    agentClient.dispose();
    client.dispose();
  });

  it('exposes builtin themes in snapshot and supports PUT/DELETE /api/config/themes/:id with validation', async () => {
    const home = makeTempHome('nan-srv-theme-');
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });

    const snap1 = await client.getConfigSnapshot();
    expect(snap1.ok).toBe(true);
    if (snap1.ok) {
      expect(snap1.value.themes?.some((t) => t.id === 'graphite-amber')).toBe(true);
      expect(snap1.value.themes?.some((t) => t.id === 'paper-amber')).toBe(true);
    }

    const customTheme = {
      ...BUILTIN_THEMES[0]!,
      id: 'srv-custom',
      name: 'Server Custom Theme',
    };
    const putOk = await client.putConfig('themes', 'srv-custom', JSON.stringify(customTheme, null, 2), '*');
    expect(putOk.ok).toBe(true);

    const badPut = await client.putConfig('themes', 'srv-bad', JSON.stringify({ id: 'srv-bad' }), '*');
    expect(badPut.ok).toBe(false);

    const snap2 = await client.getConfigSnapshot();
    expect(snap2.ok).toBe(true);
    if (snap2.ok) {
      const entry = snap2.value.themes?.find((t) => t.id === 'srv-custom');
      expect(entry?.layer).toBe('global');
      expect(entry?.status).toBe('valid');
      if (entry) {
        const delRes = await client.deleteConfig('themes', 'srv-custom', entry.etag);
        expect(delRes.ok).toBe(true);
      }
    }

    client.dispose();
  });

  it('supports layer-scoped asset PUT/DELETE and /api/assets/cli/{inspect,preview,apply,scan,import}', async () => {
    const home = makeTempHome('nan-srv-assets-cli-');
    const wsRoot = makeTempHome('nan-srv-assets-ws-');
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });

    const reg = await client.registerWorkspace({
      id: 'ws_cli',
      title: 'CLI Sync WS',
      rootPath: wsRoot,
      configMode: 'repo',
      setCurrent: true,
    });
    expect(reg.ok).toBe(true);

    // Put workspace asset overriding builtin rule
    const putRule = await client.putConfig(
      'assets',
      'rules/engineering-safety',
      '---\nschemaVersion: 1\nname: WS Safety\nalwaysApply: true\n---\nWS safety body\n',
      '*',
      'workspace',
    );
    expect(putRule.ok).toBe(true);

    const snap = await client.getConfigSnapshot();
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      const rule = snap.value.assets.find((a) => a.kind === 'rules' && a.id === 'engineering-safety');
      expect(rule?.layer).toBe('workspace');
      expect(rule?.overridesLayers).toEqual(['builtin']);
    }

    // Preview and apply sync to cursor & agy inside wsRoot
    const preview = await client.previewCliAssetSync({
      scope: 'workspace',
      engines: ['cursor', 'agy'],
      keys: ['rules:engineering-safety'],
    });
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(preview.value.files.length).toBe(2);
    }

    const applied = await client.applyCliAssetSync({
      scope: 'workspace',
      engines: ['cursor', 'agy'],
      keys: ['rules:engineering-safety'],
    });
    expect(applied.ok).toBe(true);
    expect(existsSync(join(wsRoot, '.cursor', 'rules', 'engineering-safety.mdc'))).toBe(true);
    expect(existsSync(join(wsRoot, '.agent', 'rules', 'engineering-safety.md'))).toBe(true);

    // Scan from cursor and import under global layer
    const scanned = await client.scanCliAssets({
      engine: 'cursor',
      scope: 'workspace',
      targetLayer: 'global',
    });
    expect(scanned.ok).toBe(true);
    if (scanned.ok) {
      expect(scanned.value.some((d) => d.key === 'rules:engineering-safety')).toBe(true);
    }

    const imported = await client.importCliAssets({
      engine: 'cursor',
      scope: 'workspace',
      targetLayer: 'global',
      keys: ['rules:engineering-safety'],
    });
    expect(imported.ok && imported.value.importedCount).toBe(1);

    // Layer-scoped DELETE removes workspace override while keeping global import
    const delWs = await client.deleteConfig('assets', 'rules/engineering-safety', '*', 'workspace');
    expect(delWs.ok).toBe(true);
    const snapAfter = await client.getConfigSnapshot();
    expect(snapAfter.ok).toBe(true);
    if (snapAfter.ok) {
      const rule = snapAfter.value.assets.find((a) => a.kind === 'rules' && a.id === 'engineering-safety');
      expect(rule?.layer).toBe('global');
      expect(rule?.overridesLayers).toEqual(['builtin']);
    }

    client.dispose();
  });

  it('supports DELETE /api/runs/:id, DELETE /api/plans/:id (with active lease guard), persistence across restart, 403 token check, and prompt-trees CRUD + preview override', async () => {
    vi.stubEnv(
      'PATH',
      join(import.meta.dirname, '../../../tests/fakes/engines') + delimiter + process.env['PATH'],
    );
    const home = makeTempHome('nan-srv-delete-pt-');
    const wsRoot = makeTempHome('nan-srv-delete-ws-');
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });

    const reg = await client.registerWorkspace({
      id: 'ws_del',
      title: 'Delete Test WS',
      rootPath: wsRoot,
      configMode: 'repo',
      setCurrent: true,
    });
    expect(reg.ok).toBe(true);

    // 1. Create and delete a single-chat Run using ASSISTANT_AGENT_ID
    const runId = asRunId('run_del_1');
    const rCreate = await client.dispatch({
      type: 'run.create',
      runId,
      agentId: ASSISTANT_AGENT_ID,
      workspaceId: asWorkspaceId('ws_del'),
      title: 'Delete me run',
    });
    expect(rCreate).toMatchObject({ ok: true });

    const rSend = await client.dispatch({
      type: 'run.send',
      runId,
      text: 'Hello assistant',
    });
    expect(rSend.ok).toBe(true);

    // Agent token must be rejected with 403 FORBIDDEN on DELETE routes
    const agentEnv = started.value.auth['opts'].turnCredentials.issue({
      turnId: 't_del_guard' as never,
      runId,
      origin: { kind: 'chat' },
      scopes: ['read'],
    });
    const agentClient = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: agentEnv['NAN_STUDIO_TOKEN']!,
    });
    const forbiddenDelRun = await agentClient.deleteRun(runId);
    expect(forbiddenDelRun.ok).toBe(false);
    agentClient.dispose();

    const delRun = await client.deleteRun(runId);
    expect(delRun.ok).toBe(true);
    const getDeletedRun = await client.getRun(runId);
    expect(getDeletedRun.ok).toBe(false);

    // 2. Create Plan + Work + mounted Lease -> verify DELETE /api/plans/:id refuses until lease released
    const planId = asPlanId('plan_del_1');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws_del') },
          title: 'Delete Plan Test',
          goal: 'Verify deletion & lease guard',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          kind: 'work',
          title: 'Work 1',
          draft: false,
        })
      ).ok,
    ).toBe(true);
    let workId = asWorkId('missing');
    for (let i = 0; i < 40; i++) {
      const pAfterBranch = await client.getPlan(planId);
      if (pAfterBranch.ok && pAfterBranch.value.workIds.length > 0) {
        workId = pAfterBranch.value.workIds[0]!;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(workId).not.toBe('missing');
    const leaseId = asLeaseId('lease_del_1');
    expect(
      (
        await client.dispatch({
          type: 'lease.mount',
          leaseId,
          owner: { kind: 'work', workId },
          workspaceId: asWorkspaceId('ws_del'),
          strategy: 'shadow',
        })
      ).ok,
    ).toBe(true);

    const blockedPlanDel = await client.deletePlan(planId);
    expect(blockedPlanDel.ok).toBe(false);
    if (!blockedPlanDel.ok) {
      expect(blockedPlanDel.error.code).toBe('ISOLATION_SWITCH_BLOCKED');
    }

    const leaseState = await client.getLease(leaseId);
    expect(leaseState.ok).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'lease.release',
          leaseId,
          seenSeq: leaseState.ok ? leaseState.value.lastSeq : 1,
          dirty: 'discard',
        })
      ).ok,
    ).toBe(true);
    const delPlan = await client.deletePlan(planId);
    expect(delPlan.ok).toBe(true);
    expect((await client.getPlan(planId)).ok).toBe(false);

    // 2b. Create standalone Work + Lease -> verify DELETE /api/works/:id refuses non-admin & active lease, then deletes
    const standaloneWorkId = asWorkId('work_del_standalone');
    expect(
      (
        await client.dispatch({
          type: 'work.create',
          workId: standaloneWorkId,
          title: 'Standalone Work Delete Test',
          goal: 'Verify work deletion & lease guard',
          workspaceId: asWorkspaceId('ws_del'),
          source: {
            kind: 'linear',
            steps: [{ kind: 'task', id: asNodeId('s1'), name: 'Sim', executor: { kind: 'simulated' } }],
          },
        })
      ).ok,
    ).toBe(true);

    const agentClient2 = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: agentEnv['NAN_STUDIO_TOKEN']!,
    });
    const forbiddenDelWork = await agentClient2.deleteWork(standaloneWorkId);
    expect(forbiddenDelWork.ok).toBe(false);
    agentClient2.dispose();

    const workLeaseId = asLeaseId('lease_work_del_1');
    expect(
      (
        await client.dispatch({
          type: 'lease.mount',
          leaseId: workLeaseId,
          owner: { kind: 'work', workId: standaloneWorkId },
          workspaceId: asWorkspaceId('ws_del'),
          strategy: 'shadow',
        })
      ).ok,
    ).toBe(true);

    const blockedWorkDel = await client.deleteWork(standaloneWorkId);
    expect(blockedWorkDel.ok).toBe(false);
    if (!blockedWorkDel.ok) {
      expect(blockedWorkDel.error.code).toBe('ISOLATION_SWITCH_BLOCKED');
    }

    const workLeaseState = await client.getLease(workLeaseId);
    expect(workLeaseState.ok).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'lease.release',
          leaseId: workLeaseId,
          seenSeq: workLeaseState.ok ? workLeaseState.value.lastSeq : 1,
          dirty: 'discard',
        })
      ).ok,
    ).toBe(true);

    const delWork = await client.deleteWork(standaloneWorkId);
    expect(delWork.ok).toBe(true);
    expect((await client.getWork(standaloneWorkId)).ok).toBe(false);

    // 3. Prompt-trees CRUD + preview treeOverride
    const putPt = await client.putConfig(
      'prompt-trees',
      'assistant',
      JSON.stringify({
        schemaVersion: 1,
        id: 'assistant',
        baseBuiltinVersion: 2,
        nodes: [{ id: 'custom.block', kind: 'inline', title: 'Server Block', text: 'SERVER_TREE_MARKER' }],
      }),
      '*',
      'workspace',
    );
    expect(putPt.ok).toBe(true);

    const previewRes = await client.previewAssistantPrompt({
      workspaceId: asWorkspaceId('ws_del'),
      treeOverride: [{ id: 'ovr.inline', kind: 'inline', title: 'Override', text: 'OVERRIDE_MARKER' }],
    });
    expect(previewRes.ok).toBe(true);
    if (previewRes.ok) {
      expect(previewRes.value.systemPrompt).toContain('OVERRIDE_MARKER');
      expect(previewRes.value.sections?.length).toBeGreaterThan(0);
    }

    const delPt = await client.deleteConfig('prompt-trees', 'assistant', '*', 'workspace');
    expect(delPt.ok).toBe(true);
    client.dispose();

    // 4. Restart server on same home: deleted run and plan remain absent
    await started.value.stop();
    handles.pop();
    const restarted = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(restarted.ok).toBe(true);
    if (!restarted.ok) return;
    handles.push(restarted.value);

    const client2 = new RemoteStudioClient({
      baseUrl: restarted.value.baseUrl,
      token: restarted.value.info.token,
    });
    const listRuns2 = await client2.listRuns();
    expect(listRuns2.ok && listRuns2.value.some((r) => r.id === runId)).toBe(false);
    const listPlans2 = await client2.listPlans();
    expect(listPlans2.ok && listPlans2.value.some((c) => c.id === planId)).toBe(false);
    client2.dispose();
  });

  it('supports GET /api/admin/update-check?force=1 bypassing cache and semver comparison', async () => {
    expect(compareSemverVersions('0.1.4', '0.1.3')).toBeGreaterThan(0);
    expect(compareSemverVersions('0.1.3', '0.1.4')).toBeLessThan(0);
    expect(compareSemverVersions('0.1.4', '0.1.4')).toBe(0);
    expect(compareSemverVersions('0.1.4', '0.1.4-beta.1')).toBeGreaterThan(0);

    const home = makeTempHome('nan-srv-upd-');
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    // Seed stale cache showing no update available
    writeFileSync(
      join(home, 'version-check.json'),
      JSON.stringify({
        checkedAtMs: Date.now(),
        currentVersion: started.value.info.build.version,
        latestVersion: started.value.info.build.version,
        available: false,
      }),
      'utf8',
    );

    // Without force=1 -> serves from cache
    const cachedRes = await fetch(`${started.value.baseUrl}/api/admin/update-check`, {
      headers: { Authorization: `Bearer ${started.value.info.token}` },
    });
    expect(cachedRes.status).toBe(200);
    const cachedJson = (await cachedRes.json()) as {
      available: boolean;
      fromCache: boolean;
      latestVersion: string;
    };
    expect(cachedJson.fromCache).toBe(true);
    expect(cachedJson.available).toBe(false);

    // Stub local npm registry returning 9.9.9 in versions map
    const stubRegistry = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          'dist-tags': { latest: '9.9.9', next: '99.0.0' },
          versions: { '9.9.9': {} },
        }),
      );
    });
    await new Promise<void>((r) => stubRegistry.listen(0, '127.0.0.1', () => r()));
    const regAddr = stubRegistry.address();
    const regPort = typeof regAddr === 'object' && regAddr ? regAddr.port : 0;

    const prevRegistry = process.env['NPM_CONFIG_REGISTRY'];
    const prevCi = process.env['CI'];
    const prevNoCheck = process.env['NAN_STUDIO_NO_UPDATE_CHECK'];
    process.env['NPM_CONFIG_REGISTRY'] = `http://127.0.0.1:${regPort}`;
    delete process.env['CI'];
    delete process.env['NAN_STUDIO_NO_UPDATE_CHECK'];

    try {
      const forcedRes = await fetch(`${started.value.baseUrl}/api/admin/update-check?force=1`, {
        headers: { Authorization: `Bearer ${started.value.info.token}` },
      });
      expect(forcedRes.status).toBe(200);
      const forcedJson = (await forcedRes.json()) as {
        available: boolean;
        fromCache: boolean;
        latestVersion: string;
        canUpdate: boolean;
        cannotUpdateReason?: string;
        updateCommand?: string;
        runningTaskCount: number;
        updating: boolean;
      };
      expect(forcedJson.fromCache).toBe(false);
      expect(forcedJson.latestVersion).toBe('9.9.9');
      expect(forcedJson.available).toBe(true);
      // test channel is not prod, so canUpdate must be false with an explicit reason
      expect(forcedJson.canUpdate).toBe(false);
      expect(forcedJson.cannotUpdateReason).toBeTruthy();
      expect(forcedJson.updateCommand).toContain('nan-studio@9.9.9');
      expect(forcedJson.runningTaskCount).toBe(0);
      expect(forcedJson.updating).toBe(false);

      // POST /api/admin/update in non-prod channel is rejected with 403 FORBIDDEN
      const blockedUpdate = await fetch(`${started.value.baseUrl}/api/admin/update`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${started.value.info.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      expect(blockedUpdate.status).toBe(403);
      const blockedJson = (await blockedUpdate.json()) as { error?: { code?: string } };
      expect(blockedJson.error?.code).toBe('FORBIDDEN');

      // [REL-U03] Downgrade and invalid version payloads are rejected with 400 INVALID_COMMAND_PAYLOAD even with force: true
      process.env['NAN_ALLOW_TEST_UPDATE'] = '1';
      try {
        const downgradeRes = await fetch(`${started.value.baseUrl}/api/admin/update`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${started.value.info.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ version: '0.0.1', force: true }),
        });
        expect(downgradeRes.status).toBe(400);
        const downgradeJson = (await downgradeRes.json()) as { error?: { code?: string; message?: string } };
        expect(downgradeJson.error?.code).toBe('INVALID_COMMAND_PAYLOAD');
        expect(downgradeJson.error?.message).toContain('禁止降级更新');

        for (const badBody of [
          { version: '' },
          { version: '   ' },
          { version: 123 },
          { version: null },
          [],
        ]) {
          const invalidRes = await fetch(`${started.value.baseUrl}/api/admin/update`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${started.value.info.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(badBody),
          });
          expect(invalidRes.status).toBe(400);
          const invalidJson = (await invalidRes.json()) as { error?: { code?: string } };
          expect(invalidJson.error?.code).toBe('INVALID_COMMAND_PAYLOAD');
        }
      } finally {
        delete process.env['NAN_ALLOW_TEST_UPDATE'];
      }
    } finally {
      if (prevRegistry === undefined) delete process.env['NPM_CONFIG_REGISTRY'];
      else process.env['NPM_CONFIG_REGISTRY'] = prevRegistry;
      if (prevCi !== undefined) process.env['CI'] = prevCi;
      if (prevNoCheck !== undefined) process.env['NAN_STUDIO_NO_UPDATE_CHECK'] = prevNoCheck;
      await new Promise<void>((r) => stubRegistry.close(() => r()));
    }
  });

  it('[WEB-A02] [WEB-A03] only bootstraps an unauthenticated local browser handshake', async () => {
    const server = await startStudioServer({
      homeDir: makeTempHome('nan-srv-local-'),
      channel: 'test',
      port: 0,
    });
    if (!server.ok) throw Error(server.error.message);
    handles.push(server.value);
    const { baseUrl } = server.value;
    const local = { Referer: `${baseUrl}/`, 'Sec-Fetch-Site': 'same-origin' };
    const hello = (extra: Record<string, string> = {}) =>
      fetch(`${baseUrl}/api/hello`, { headers: { ...local, ...extra } });
    for (const header of [
      'Forwarded',
      'X-Forwarded-For',
      'X-Forwarded-Proto',
      'X-Forwarded-Port',
      'Via',
      'X-Real-IP',
      'CF-Connecting-IP',
    ]) {
      const denied = await hello({ [header]: header === 'Forwarded' ? '' : '127.0.0.1' });
      expect(denied.status, header).toBe(401);
      expect(denied.headers.has('set-cookie')).toBe(false);
    }
    expect((await hello({ Referer: 'https://tunnel.example/' })).status).toBe(401);
    expect((await hello({ 'Sec-Fetch-Site': 'cross-site' })).status).toBe(401);
    expect((await hello({ Origin: 'https://untrusted.example' })).status).toBe(403);
    expect((await hello({ Authorization: 'Bearer invalid' })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/hello`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/plans`, { headers: local })).status).toBe(401);

    const initial = await hello();
    expect(initial.status).toBe(200);
    const setCookie = initial.headers.get('set-cookie')!;
    expect(setCookie).toContain('HttpOnly; SameSite=Lax');
    const cookie = setCookie.split(';')[0]!;
    expect((await hello({ Cookie: cookie })).headers.has('set-cookie')).toBe(false);
    expect((await fetch(`${baseUrl}/api/plans`, { headers: { Cookie: cookie } })).status).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/auth/ticket`, { method: 'POST', headers: { Cookie: cookie } })).status,
    ).toBe(403);
    await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Cookie: cookie } });
    const revoked = await hello({ Cookie: cookie });
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('[WEB-A04] [WEB-N04] accepts a shared ticket twice and rejects invalid links in Chinese', async () => {
    const server = await startStudioServer({
      homeDir: makeTempHome('nan-srv-ticket-'),
      channel: 'test',
      port: 0,
    });
    if (!server.ok) throw Error(server.error.message);
    handles.push(server.value);
    const { baseUrl, info } = server.value;
    const issued = await fetch(`${baseUrl}/api/auth/ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}` },
    });
    const { ticket } = (await issued.json()) as { ticket: string };
    const proxy = { 'X-Forwarded-For': '192.0.2.3' };
    const redeem = (value: string) =>
      fetch(`${baseUrl}/auth/redeem?ticket=${value}`, { redirect: 'manual', headers: proxy });
    const first = await redeem(ticket);
    const second = await redeem(ticket);
    expect([first.status, second.status]).toEqual([302, 302]);
    const cookies = [first, second].map((r) => r.headers.get('set-cookie')!.split(';')[0]!);
    expect(new Set(cookies).size).toBe(2);
    for (const cookie of cookies) {
      expect((await fetch(`${baseUrl}/api/plans`, { headers: { ...proxy, Cookie: cookie } })).status).toBe(
        200,
      );
    }
    const invalid = await redeem('invalid-web-n04');
    expect(invalid.status).toBe(401);
    expect(invalid.headers.has('set-cookie')).toBe(false);
    expect(await invalid.text()).toContain('登录链接无效或已过期');
  });

  it('supports HTTPS reverse-proxy Host/Origin headers, POST /api/auth/session cookie exchange for blob previews, and assistant.reset over HTTP', async () => {
    const home = makeTempHome('nan-srv-proxy-blob-');
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    const baseUrl = started.value.baseUrl;
    const token = started.value.info.token;

    // 1. Exchange Bearer token for HttpOnly browser session cookie via POST /api/auth/session
    //    Simulates reverse proxy forwarding Origin: https://proxy.example.com with X-Forwarded-* headers
    const sessionRes = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://proxy.example.com',
        'X-Forwarded-Host': 'proxy.example.com',
        'X-Forwarded-Proto': 'https',
      },
    });
    expect(sessionRes.status).toBe(200);
    const setCookie = sessionRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`nan_sid_test_${started.value.info.port}=`);
    const cookieVal = setCookie.split(';')[0]!;

    // 2. Upload PNG blob via reverse proxy (cookie auth + Origin: https://proxy.example.com + X-Forwarded-*)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const uploadRes = await fetch(`${baseUrl}/api/blobs`, {
      method: 'POST',
      headers: {
        Cookie: cookieVal,
        'Content-Type': 'image/png',
        Origin: 'https://proxy.example.com',
        'X-Forwarded-Host': 'proxy.example.com',
        'X-Forwarded-Proto': 'https',
      },
      body: pngBytes,
    });
    expect(uploadRes.status).toBe(201);
    const blobRef = (await uploadRes.json()) as { sha256: string; size: number; mime: string };
    expect(blobRef.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(blobRef.mime).toBe('image/png');

    // 3. Browser <img> preview (Cookie only, NO Authorization header) succeeds with private Cache-Control
    const imgRes = await fetch(`${baseUrl}/api/blobs/${blobRef.sha256}`, {
      headers: { Cookie: cookieVal },
    });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    expect(imgRes.headers.get('cache-control')).toContain('private');
    const gotBytes = new Uint8Array(await imgRes.arrayBuffer());
    expect(Array.from(gotBytes)).toEqual(Array.from(pngBytes));

    // 4. Minimal reverse proxy without X-Forwarded-* headers still works with valid Bearer token
    const minimalProxyUpload = await fetch(`${baseUrl}/api/blobs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'image/png',
        Origin: 'https://minimal-proxy.example.com',
      },
      body: pngBytes,
    });
    expect(minimalProxyUpload.status).toBe(201);

    // 5. CSRF guard remains active for cookie-only requests with foreign Origin & no proxy headers
    const csrfBlocked = await fetch(`${baseUrl}/api/blobs`, {
      method: 'POST',
      headers: {
        Cookie: cookieVal,
        'Content-Type': 'image/png',
        Origin: 'https://evil.example.com',
      },
      body: pngBytes,
    });
    expect(csrfBlocked.status).toBe(403);

    // 6. Unauthenticated <img> request without cookie or Bearer still fails with 401
    const unauthImg = await fetch(`${baseUrl}/api/blobs/${blobRef.sha256}`);
    expect(unauthImg.status).toBe(401);

    // 7. assistant.reset over HTTP clears plan timeline notes
    const client = new RemoteStudioClient({ baseUrl, token });
    const planId = asPlanId('plan_srv_reset');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: 'HTTP Reset Plan',
          goal: 'Verify assistant.reset over HTTP',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client.dispatch({
          type: 'assistant.chat',
          planId,
          text: 'Initial prompt before reset',
        })
      ).ok,
    ).toBe(true);
    const resetAck = await client.dispatch({ type: 'assistant.reset', planId });
    expect(resetAck.ok).toBe(true);
    const planAfter = await client.getPlan(planId);
    expect(planAfter.ok).toBe(true);
    if (planAfter.ok) {
      expect(planAfter.value.timeline.filter((e) => e.kind === 'note' || e.kind === 'decision')).toEqual([]);
    }
    client.dispose();
  });

  it('persists browser sessions from /auth/redeem and POST /api/auth/session across server restarts and revokes on logout', async () => {
    const home = makeTempHome('nan-srv-auth-persist-');

    // Find an ephemeral free port to simulate fixed-port channel restarts
    const probeSrv = createHttpServer();
    await new Promise<void>((r) => probeSrv.listen(0, '127.0.0.1', () => r()));
    const addr = probeSrv.address();
    const fixedPort = typeof addr === 'object' && addr ? addr.port : 0;
    await new Promise<void>((r) => probeSrv.close(() => r()));
    expect(fixedPort).toBeGreaterThan(0);

    const started1 = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: fixedPort,
    });
    expect(started1.ok).toBe(true);
    if (!started1.ok) return;
    handles.push(started1.value);

    // 1. /auth/redeem issues persistent HttpOnly cookie with Max-Age
    const ticketRes = await fetch(`${started1.value.baseUrl}/api/auth/ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${started1.value.info.token}` },
    });
    expect(ticketRes.status).toBe(200);
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    const redeemRes = await fetch(
      `${started1.value.baseUrl}/auth/redeem?ticket=${encodeURIComponent(ticket)}`,
      { redirect: 'manual' },
    );
    expect(redeemRes.status).toBe(302);
    const redeemSetCookie = redeemRes.headers.get('set-cookie') ?? '';
    expect(redeemSetCookie).toContain('HttpOnly');
    expect(redeemSetCookie).toContain('SameSite=Lax');
    expect(redeemSetCookie).toContain('Max-Age=');
    const redeemCookie = redeemSetCookie.split(';')[0]!;

    // 2. POST /api/auth/session rejects invalid Bearer (401) and agent token (403)
    const badLogin = await fetch(`${started1.value.baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(badLogin.status).toBe(401);

    const agentCreds = started1.value.engine.host.ports.credentials.issue({
      turnId: asTurnId('t_auth_test'),
      runId: asRunId('r_auth_test'),
      origin: { kind: 'chat' },
      scopes: ['read'],
    });
    const agentSessionRes = await fetch(`${started1.value.baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentCreds['NAN_STUDIO_TOKEN']}` },
    });
    expect(agentSessionRes.status).toBe(403);

    // 3. POST /api/auth/session with admin token sets persistent HttpOnly cookie
    const sessionRes = await fetch(`${started1.value.baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${started1.value.info.token}` },
    });
    expect(sessionRes.status).toBe(200);
    const sessionBody = (await sessionRes.json()) as { ok: boolean; expiresAtMs: number };
    expect(sessionBody.ok).toBe(true);
    expect(sessionBody.expiresAtMs).toBeGreaterThan(Date.now());
    const sessionSetCookie = sessionRes.headers.get('set-cookie') ?? '';
    expect(sessionSetCookie).toContain('HttpOnly');
    expect(sessionSetCookie).toContain('Max-Age=');
    const loginCookie = sessionSetCookie.split(';')[0]!;

    // Restart server on same homeDir & fixedPort (adminToken rotates!)
    const adminToken1 = started1.value.info.token;
    await started1.value.stop();
    handles.pop();
    // Allow OS/undici keep-alive pool to drain FIN before rebinding the same port
    await new Promise((r) => setTimeout(r, 30));

    const started2 = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: fixedPort,
    });
    expect(started2.ok).toBe(true);
    if (!started2.ok) return;
    handles.push(started2.value);
    expect(started2.value.info.token).not.toBe(adminToken1);

    // Old adminToken is no longer valid, but both persisted browser cookies remain valid!
    const oldTokenHello = await fetch(`${started2.value.baseUrl}/api/hello`, {
      headers: { Authorization: `Bearer ${adminToken1}` },
    });
    expect(oldTokenHello.status).toBe(401);

    const redeemCookieHello = await fetch(`${started2.value.baseUrl}/api/hello`, {
      headers: { Cookie: redeemCookie },
    });
    expect(redeemCookieHello.status).toBe(200);

    const loginCookieHello = await fetch(`${started2.value.baseUrl}/api/hello`, {
      headers: { Cookie: loginCookie },
    });
    expect(loginCookieHello.status).toBe(200);

    // 4. Logout revokes session on disk and clears cookie
    const logoutRes = await fetch(`${started2.value.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: loginCookie },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie') ?? '').toContain('Max-Age=0');

    // Subsequent call with revoked cookie gets 401 and Max-Age=0 cleanup header
    const afterLogoutHello = await fetch(`${started2.value.baseUrl}/api/hello`, {
      headers: { Cookie: loginCookie },
    });
    expect(afterLogoutHello.status).toBe(401);
    expect(afterLogoutHello.headers.get('set-cookie') ?? '').toContain('Max-Age=0');
  });

  it('recovers historical done/cancelled plans and legacy case:* streams via GET /api/plans across restart', async () => {
    const home = makeTempHome('nan-srv-hist-plan-');
    const started1 = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(started1.ok).toBe(true);
    if (!started1.ok) return;
    handles.push(started1.value);

    const client1 = new RemoteStudioClient({
      baseUrl: started1.value.baseUrl,
      token: started1.value.info.token,
    });

    const donePlanId = asPlanId('plan_hist_done');
    const cancelledPlanId = asPlanId('plan_hist_cancelled');
    expect(
      (
        await client1.dispatch({
          type: 'plan.create',
          planId: donePlanId,
          scope: { kind: 'global' },
          title: '已完成规划',
          goal: '验证历史已完成规划返回',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client1.dispatch({
          type: 'plan.update_meta',
          planId: donePlanId,
          pinned: true,
          tags: ['历史'],
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client1.dispatch({
          type: 'plan.close',
          planId: donePlanId,
          status: 'done',
          reason: 'completed',
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await client1.dispatch({
          type: 'plan.create',
          planId: cancelledPlanId,
          scope: { kind: 'global' },
          title: '已取消规划',
          goal: '验证历史已取消规划返回',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await client1.dispatch({
          type: 'plan.close',
          planId: cancelledPlanId,
          status: 'cancelled',
          reason: 'aborted',
        })
      ).ok,
    ).toBe(true);
    client1.dispose();

    await started1.value.stop();
    handles.pop();

    // Inject a pre-rename legacy case:* closed stream directly into studio.db
    const db = new NodeSqliteDriver().open(join(home, 'runtime', 'studio.db'));
    const legacyCaseId = 'c_legacy_hist';
    db.prepare(
      'INSERT INTO streams (stream_id, kind, last_seq, terminal, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(`case:${legacyCaseId}`, 'case', 2, 1, 1000, 2000);
    const insEv = db.prepare(
      'INSERT INTO events (stream_id, seq, event_id, type, schema_v, occurred_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    insEv.run(
      `case:${legacyCaseId}`,
      1,
      'ev_leg_1',
      'case.created',
      1,
      1000,
      JSON.stringify({
        caseId: legacyCaseId,
        scope: { kind: 'global' },
        brief: { title: '旧版历史规划', goal: '旧版 Case 迁移恢复', revision: 1 },
        rootNodeId: 'root',
        canvasIsolation: 'parallel',
        branchAssist: 'propose',
        joinAssist: 'propose',
      }),
    );
    insEv.run(
      `case:${legacyCaseId}`,
      2,
      'ev_leg_2',
      'case.closed',
      1,
      2000,
      JSON.stringify({ status: 'done', reason: 'legacy_done' }),
    );
    db.close();

    const started2 = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(started2.ok).toBe(true);
    if (!started2.ok) return;
    handles.push(started2.value);

    const client2 = new RemoteStudioClient({
      baseUrl: started2.value.baseUrl,
      token: started2.value.info.token,
    });
    const plansRes = await client2.listPlans();
    expect(plansRes.ok).toBe(true);
    if (plansRes.ok) {
      const doneSum = plansRes.value.find((p) => p.id === donePlanId);
      const cancelledSum = plansRes.value.find((p) => p.id === cancelledPlanId);
      const legacySum = plansRes.value.find((p) => p.id === asPlanId(legacyCaseId));
      expect(doneSum).toMatchObject({
        id: donePlanId,
        title: '已完成规划',
        status: 'done',
        pinned: true,
        tags: ['历史'],
      });
      expect(cancelledSum).toMatchObject({
        id: cancelledPlanId,
        title: '已取消规划',
        status: 'cancelled',
      });
      expect(legacySum).toMatchObject({
        id: legacyCaseId,
        title: '旧版历史规划',
        status: 'done',
      });
    }

    const legacyDetail = await client2.getPlan(asPlanId(legacyCaseId));
    expect(legacyDetail.ok).toBe(true);
    if (legacyDetail.ok) {
      expect(legacyDetail.value.status).toBe('done');
      expect(legacyDetail.value.brief.title).toBe('旧版历史规划');
    }

    // Verify GET /api/usage/stats endpoint and invalid query rejection
    const statsRes = await client2.getUsageStats();
    expect(statsRes.ok).toBe(true);
    if (statsRes.ok) {
      expect(Array.isArray(statsRes.value.byEngine)).toBe(true);
      expect(Array.isArray(statsRes.value.byEngineModel)).toBe(true);
      expect(typeof statsRes.value.totals.activeDurationMs).toBe('number');
    }
    const badStatsRes = await fetch(`${started2.value.baseUrl}/api/usage/stats?engine=unknown`, {
      headers: { Authorization: `Bearer ${started2.value.info.token}` },
    });
    expect(badStatsRes.status).toBe(400);

    client2.dispose();
  });

  it('aggregates byEngine & byEngineModel via GET /api/usage/stats across server restart', async () => {
    const home = makeTempHome('nan-srv-usage-home-');
    const wsDir = makeTempHome('nan-srv-usage-ws-');
    const started1 = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(started1.ok).toBe(true);
    if (!started1.ok) return;
    handles.push(started1.value);
    await started1.value.stop();
    handles.pop();

    // Seed run stream with permission pause/resume and reported + unreported turns into SQLite
    const db = new NodeSqliteDriver().open(join(home, 'runtime', 'studio.db'));
    const runId = 'r_usage_srv';
    const streamId = `run:${runId}`;
    db.prepare(
      'INSERT INTO streams (stream_id, kind, last_seq, terminal, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(streamId, 'run', 5, 0, 1000, 16_000);
    const ins = db.prepare(
      'INSERT INTO events (stream_id, seq, event_id, type, schema_v, occurred_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    ins.run(
      streamId,
      1,
      'ev_u_1',
      'run.opened',
      1,
      1000,
      JSON.stringify({
        runId,
        title: 'Usage Run',
        origin: { kind: 'chat', agentId: 'dev', workspaceId: 'ws_u' },
        config: {
          engine: 'codebuddy',
          cwd: wsDir,
          workspaceId: 'ws_u',
          model: 'claude-sonnet-5',
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        },
      }),
    );
    ins.run(
      streamId,
      2,
      'ev_u_2',
      'turn.started',
      1,
      2000,
      JSON.stringify({
        turnId: 't_u_1',
        index: 1,
        origin: { kind: 'chat' },
        session: 'new',
        model: 'claude-sonnet-5',
        permission: { mode: 'auto' },
        inputRef: { sha256: 'in1', size: 4, mime: 'text/plain' },
      }),
    );
    ins.run(
      streamId,
      3,
      'ev_u_3',
      'permission.requested',
      1,
      5000,
      JSON.stringify({
        turnId: 't_u_1',
        requestId: 'req_u_1',
        tool: 'bash',
        category: 'shell',
        summary: 'ls',
      }),
    );
    ins.run(
      streamId,
      4,
      'ev_u_4',
      'permission.decided',
      1,
      15_000,
      JSON.stringify({ requestId: 'req_u_1', decision: 'allow', by: 'human' }),
    );
    ins.run(
      streamId,
      5,
      'ev_u_5',
      'turn.completed',
      1,
      18_000,
      JSON.stringify({
        turnId: 't_u_1',
        summary: 'ok',
        usage: { inputTokens: 300, outputTokens: 120, totalTokens: 420, source: 'reported' },
        logRef: { turnId: 't_u_1', path: 't.jsonl', frameCount: 1, byteSize: 1 },
        transcriptRef: { sha256: 'tr1', size: 2, mime: 'application/json' },
      }),
    );
    db.close();

    const started2 = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(started2.ok).toBe(true);
    if (!started2.ok) return;
    handles.push(started2.value);

    const client = new RemoteStudioClient({
      baseUrl: started2.value.baseUrl,
      token: started2.value.info.token,
    });

    const runsRes = await client.listRuns();
    expect(runsRes.ok).toBe(true);
    if (runsRes.ok) {
      const rSum = runsRes.value.find((r) => r.id === runId);
      // [2000..5000] + [15000..18000] = 6000ms (10s permission wait excluded)
      expect(rSum?.activeDurationMs).toBe(6000);
      expect(rSum?.usage?.totalTokens).toBe(420);
      expect(rSum?.model).toBe('claude-sonnet-5');
    }

    const statsRes = await client.getUsageStats({ engine: 'codebuddy' });
    expect(statsRes.ok).toBe(true);
    if (statsRes.ok) {
      expect(statsRes.value.totals).toMatchObject({
        inputTokens: 300,
        outputTokens: 120,
        totalTokens: 420,
        activeDurationMs: 6000,
        turnCount: 1,
        reportedTurnCount: 1,
        unreportedTurnCount: 0,
        usageStatus: 'complete',
      });
      expect(statsRes.value.byEngine).toHaveLength(1);
      expect(statsRes.value.byEngine[0]?.engine).toBe('codebuddy');
      expect(statsRes.value.byEngineModel).toHaveLength(1);
      expect(statsRes.value.byEngineModel[0]?.model).toBe('claude-sonnet-5');
      expect(statsRes.value.byEngineModel[0]?.activeDurationMs).toBe(6000);
    }
    client.dispose();
  });

  it('[PLAN-P15] exposes preflight and rejects missing versions and assistant deletes over HTTP', async () => {
    const started = await startStudioServer({
      homeDir: makeTempHome('nan-delete-node-'),
      channel: 'test',
      port: 0,
    });
    if (!started.ok) throw Error(started.error.message);
    handles.push(started.value);
    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });
    const planId = asPlanId('delete-test');
    await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'global' },
      title: '删除',
      goal: '测试',
    });
    const planNodeId = asPlanNodeId('missing');
    expect(await client.previewCompletedNodeDelete(planId, planNodeId)).toMatchObject({
      ok: true,
      value: { status: 'ineligible' },
    });
    for (const fields of [{ by: 'assistant', expectedSeq: 1 }, { by: 'human' }, { expectedSeq: 1 }]) {
      const response = await fetch(`${started.value.baseUrl}/api/commands`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${started.value.info.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command: { type: 'plan.completed_node_delete', planId, planNodeId, ...fields },
          idempotencyKey: JSON.stringify(fields),
        }),
      });
      expect([400, 422]).toContain(response.status);
    }
  });

  it('accepts node.cowork_signoff and work.stage_append in HTTP /api/commands dispatchCommandSchema', async () => {
    const home = makeTempHome('nan-srv-cowork-');
    const started = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });

    const createRes = await client.dispatch({
      type: 'work.create',
      workId: asWorkId('w_srv_cw'),
      title: 'Server Cowork Test',
      goal: 'Verify schema',
      source: {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('t1'),
            name: 'T1',
            mode: 'cowork',
            executor: { kind: 'simulated' },
          },
        ],
      },
    });
    expect(createRes.ok).toBe(true);

    const appendRes = await client.dispatch({
      type: 'work.stage_append',
      workId: asWorkId('w_srv_cw'),
      nodeId: asNodeId('t2'),
      name: '追加审查',
      mode: 'auto',
      executor: { kind: 'simulated' },
    });
    expect(appendRes.ok).toBe(true);

    const signoffRes = await client.dispatch({
      type: 'node.cowork_signoff',
      workId: asWorkId('w_srv_cw'),
      nodeId: asNodeId('t1'),
      attempt: 0,
    });
    // Schema passes; domain rejects because node is still pending (not coworking)
    expect(signoffRes.ok).toBe(false);
    if (!signoffRes.ok) {
      expect(signoffRes.error.code).toBe('INVALID_STATE_TRANSITION');
    }

    const workRes = await client.getWork(asWorkId('w_srv_cw'));
    expect(workRes.ok).toBe(true);
    if (workRes.ok) {
      expect(workRes.value.plan.nodes.some((n) => n.id === asNodeId('t2'))).toBe(true);
    }

    const rejectUnknownAgent = await client.dispatch({
      type: 'work.stage_append',
      workId: asWorkId('w_srv_cw'),
      name: 'bad',
      agentRef: asAgentRef('missing'),
    });
    expect(rejectUnknownAgent.ok).toBe(false);
    if (!rejectUnknownAgent.ok) {
      expect(rejectUnknownAgent.error.code).toBe('AGENT_NOT_FOUND');
    }

    client.dispose();
  });

  it('[PLAN-B27] [PLAN-B09] [PLAN-B23] [PLAN-B26] persists grouped sidecars across restarts without changing events or plan topology and cleans up on delete', async () => {
    const home = makeTempHome('nan-srv-canvas-sidecar-');
    const started1 = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(started1.ok).toBe(true);
    if (!started1.ok) return;
    handles.push(started1.value);

    const client1 = new RemoteStudioClient({
      baseUrl: started1.value.baseUrl,
      token: started1.value.info.token,
    });

    const planId = asPlanId('plan-canvas-1');

    // Unauthenticated request -> 401
    const unauthRes = await fetch(`${started1.value.baseUrl}/api/plans/${planId}/canvas-sidecar`);
    expect(unauthRes.status).toBe(401);

    // Nonexistent plan -> 404 PLAN_NOT_FOUND
    const missingGet = await client1.getPlanCanvasSidecar(planId);
    expect(missingGet.ok).toBe(false);
    if (!missingGet.ok) expect(missingGet.error.code).toBe('PLAN_NOT_FOUND');

    const missingPut = await client1.savePlanCanvasSidecar(planId, createEmptyCanvasSidecar());
    expect(missingPut.ok).toBe(false);
    if (!missingPut.ok) expect(missingPut.error.code).toBe('PLAN_NOT_FOUND');

    // Create plan
    const created = await client1.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'global' },
      title: 'Canvas Sidecar Plan',
      goal: 'Verify sidecar persistence',
    });
    expect(created.ok).toBe(true);

    // Initial GET returns empty default sidecar
    const view = { showArchived: false, collapsedGroups: [] };
    const summary = await client1.queryPlanCanvasSummary(planId, view);
    expect(summary).toMatchObject({
      ok: true,
      value: { plan: { id: planId }, version: { displayRevision: 0 } },
    });
    if (!summary.ok) throw Error('缺少画布摘要');
    expect(
      await client1.queryPlanCanvasSummary(planId, {
        ...view,
        collapsedGroups: [
          { groupId: asCanvasGroupId('bad'), memberIds: [asPlanNodeId('foreign'), asPlanNodeId('foreign')] },
        ],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_COMMAND_PAYLOAD' } });
    const target = { kind: 'body' as const, nodeId: asPlanNodeId('foreign'), detailVersion: '-' };
    const query = { version: summary.value.version, scope: view, targets: [target] };
    expect(await client1.queryPlanCanvasDetails(planId, query)).toMatchObject({
      ok: true,
      value: [{ kind: 'failed' }],
    });
    expect(
      await client1.queryPlanCanvasDetails(planId, { ...query, targets: Array(65).fill(target) }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_COMMAND_PAYLOAD' } });
    expect(
      await client1.queryPlanCanvasDetails(planId, {
        ...query,
        version: { ...query.version, planId: asPlanId('another') },
      }),
    ).toMatchObject({ ok: false, error: { code: 'STALE_VIEW' } });
    const initialSidecar = await client1.getPlanCanvasSidecar(planId);
    expect(initialSidecar).toEqual({ ok: true, value: createEmptyCanvasSidecar() });

    // Invalid payload -> 400 INVALID_COMMAND_PAYLOAD
    const invalidPut = await fetch(`${started1.value.baseUrl}/api/plans/${planId}/canvas-sidecar`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${started1.value.info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        schemaVersion: 2,
        materials: [],
        strokes: [],
        workOverrides: {},
      }),
    });
    expect(invalidPut.status).toBe(400);
    const invalidBody = (await invalidPut.json()) as { error: { code: string } };
    expect(invalidBody.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    for (const title of ['接口', '联调']) {
      expect(
        (await client1.dispatch({ type: 'plan.branch_add', planId, kind: 'work', title, draft: true })).ok,
      ).toBe(true);
    }
    const snapshot = await client1.getPlan(planId);
    if (!snapshot.ok) throw new Error(snapshot.error.message);
    const members = snapshot.value.nodes
      .filter((node) => node.kind !== 'root')
      .map((node, index) => ({
        nodeId: node.id,
        offset: { x: index * 320, y: -16 },
      }));
    expect(members).toHaveLength(2);
    const group = { id: asCanvasGroupId('g'), name: '组 1', anchor: { x: -50, y: 39 }, members };
    expect(snapshot.value.nodes.some((node) => node.kind === 'root')).toBe(false);
    for (const invalid of [
      { groups: [{ ...group, id: 'constructor' }] },
      { groups: [{ ...group, name: '  ' }] },
      { groups: [{ ...group, anchor: { x: 1 } }] },
      { groups: [{ ...group, members: members.slice(1) }] },
      { groups: [{ ...group, members: [...members, members[0]] }] },
      {
        groups: [{ ...group, members: [...members, { nodeId: asPlanNodeId('root'), offset: group.anchor }] }],
      },
      { groups: [{ ...group, members: [...members, { nodeId: 'missing', offset: group.anchor }] }] },
      { groups: [{ ...group, members: [...members, { nodeId: 'third', offset: { y: 2 } }] }] },
      { groups: [group, { ...group, id: 'other' }] },
      { groups: [group, { ...group, members: members.map((m) => ({ ...m, nodeId: `${m.nodeId}-other` })) }] },
      { viewport: { x: 0, y: 0, zoom: 0.17 } },
      { viewport: { x: 0, y: 0, zoom: 1.61 } },
      { viewport: { x: null, y: 0, zoom: 1 } },
      { workOverrides: { root: { position: { x: 1 } } } },
      { workOverrides: { root: { height: 0 } } },
      { workOverrides: { root: { stageHistoryOpen: 1 } } },
      { materialOverrides: { m: { bodyExpanded: 'false' } } },
      { groupOverrides: { ['__proto__']: { collapsed: true } } },
      { groupOverrides: { ' ': { collapsed: false } } },
    ]) {
      const rejected = await fetch(`${started1.value.baseUrl}/api/plans/${planId}/canvas-sidecar`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${started1.value.info.token}`,
          'Content-Type': 'application/json',
          'X-Expected-Sidecar-Revision': '0',
        },
        body: JSON.stringify({ ...createEmptyCanvasSidecar(), ...invalid }),
      });
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({ error: { code: 'INVALID_COMMAND_PAYLOAD' } });
    }

    // Legacy payload containing areas / areaId / area-owned strokes is silently normalized
    const legacyPut = await fetch(`${started1.value.baseUrl}/api/plans/${planId}/canvas-sidecar`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${started1.value.info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        schemaVersion: 1,
        areas: [
          {
            id: 'area-legacy',
            title: 'Legacy',
            color: 'blue',
            x: 10,
            y: 20,
            width: 300,
            height: 200,
            collapsed: false,
          },
        ],
        materials: [
          {
            id: 'mat-legacy',
            x: 40,
            y: 50,
            width: 280,
            height: 160,
            title: 'Preserved material',
            createdAtMs: 1700000000000,
            source: {
              kind: 'artifact',
              sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
              size: 9,
              mime: 'text/plain',
              snapshotHash: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
            },
            snapshot: {
              kind: 'artifact',
              text: 'Preserved',
              binary: false,
              truncated: false,
            },
          },
        ],
        strokes: [
          {
            id: 'stroke-legacy',
            ownerType: 'area',
            ownerId: 'area-legacy',
            color: '#2563eb',
            points: [[10, 20]],
          },
        ],
        workOverrides: {
          'node-1': { width: 300, height: 190, collapsed: false, areaId: 'area-legacy' },
        },
      }),
    });
    expect(legacyPut.status).toBe(200);
    expect(await legacyPut.json()).toEqual({
      schemaVersion: 1,
      materials: [
        {
          id: 'mat-legacy',
          x: 40,
          y: 50,
          width: 280,
          height: 160,
          title: 'Preserved material',
          createdAtMs: 1700000000000,
          source: {
            kind: 'artifact',
            sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
            size: 9,
            mime: 'text/plain',
            snapshotHash: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
          },
          snapshot: {
            kind: 'artifact',
            text: 'Preserved',
            binary: false,
            truncated: false,
          },
        },
      ],
      strokes: [
        {
          id: 'stroke-legacy',
          ownerType: 'global',
          ownerId: null,
          color: '#2563eb',
          points: [[10, 20]],
        },
      ],
      workOverrides: {
        'node-1': { width: 300, height: 190, collapsed: false },
      },
    });

    // Agent credential cannot mutate canvas sidecar -> 403 FORBIDDEN
    const agentEnv = started1.value.engine.host.ports.credentials.issue({
      turnId: asTurnId('t_sidecar_agent'),
      runId: asRunId('r_sidecar_agent'),
      origin: { kind: 'chat' },
      scopes: ['read'],
    });
    const agentPut = await fetch(`${started1.value.baseUrl}/api/plans/${planId}/canvas-sidecar`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${agentEnv['NAN_STUDIO_TOKEN']}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(createEmptyCanvasSidecar()),
    });
    expect(agentPut.status).toBe(403);
    const agentBody = (await agentPut.json()) as { error: { code: string } };
    expect(agentBody.error.code).toBe('FORBIDDEN');

    // Extract artifact material via /api/plans/:planId/materials/extract
    const blobRes = await fetch(`${started1.value.baseUrl}/api/blobs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${started1.value.info.token}`,
        'Content-Type': 'text/markdown',
      },
      body: '# 固定版本产物\n\n不可变内容',
    });
    expect(blobRes.status).toBe(201);
    const uploadedBlob = (await blobRes.json()) as { sha256: string };

    const ref = await client1.materialReference(planId, uploadedBlob.sha256);
    expect(ref.ok && ref.value.path.endsWith(uploadedBlob.sha256)).toBe(true);
    expect((await client1.materialReference(planId, '0'.repeat(64))).ok).toBe(false);
    const badExtract = await fetch(`${started1.value.baseUrl}/api/plans/${planId}/materials/extract`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${started1.value.info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ kind: 'artifact' }),
    });
    expect(badExtract.status).toBe(400);

    const extracted = await client1.extractPlanMaterial(planId, {
      kind: 'artifact',
      sha256: uploadedBlob.sha256,
      path: 'report.md',
    });
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) throw new Error(extracted.error.message);
    expect(extracted.value.title).toBe('report.md');
    expect(extracted.value.snapshot).toEqual({
      kind: 'artifact',
      text: '# 固定版本产物\n\n不可变内容',
      binary: false,
      truncated: false,
    });

    // Valid PUT persists full PlanCanvasSidecarState
    const savedState: PlanCanvasSidecarState = {
      schemaVersion: 1,
      materials: [
        {
          id: 'mat-main',
          x: 150,
          y: 140,
          width: 280,
          height: 180,
          title: extracted.value.title,
          createdAtMs: extracted.value.createdAtMs,
          source: extracted.value.source,
          snapshot: extracted.value.snapshot,
        },
      ],
      strokes: [
        {
          id: 'stroke-main',
          ownerType: 'work',
          ownerId: 'node-1',
          color: '#f59e0b',
          points: [
            [12.5, 24],
            [48, 64.5],
          ],
        },
      ],
      workOverrides: {
        'node-1': {
          width: 300,
          height: 190,
          collapsed: false,
          bodyExpanded: true,
          stagesOpen: true,
          stageHistoryOpen: false,
          position: { x: -13, y: 0 },
        },
        root: { collapsed: true },
      },
      materialOverrides: { 'mat-main': { collapsed: true, bodyExpanded: true } },
      groups: [group],
      groupOverrides: { g: { collapsed: false } },
      viewport: { x: -14, y: 88, zoom: 0.18 },
    };

    const planEventsBefore = await client1.getStreamEvents(`plan:${planId}` as never, 0);
    const planBefore = await client1.getPlan(planId);

    const putRes = await client1.savePlanCanvasSidecar(planId, savedState, { expectedRevision: 1 });
    expect(putRes).toEqual({ ok: true, value: savedState });
    expect(existsSync(join(home, 'runtime', 'plan-canvas-sidecars', `${planId}.json`))).toBe(true);

    const stale = await client1.savePlanCanvasSidecar(planId, createEmptyCanvasSidecar(), {
      expectedRevision: 1,
    });
    expect(stale).toMatchObject({
      ok: false,
      error: { code: 'INVALID_STATE_TRANSITION', details: { reason: 'sidecar_revision_conflict' } },
    });

    // Event stream and PlanState are untouched
    const planEventsAfter = await client1.getStreamEvents(`plan:${planId}` as never, 0);
    const planAfter = await client1.getPlan(planId);
    expect(planEventsAfter).toEqual(planEventsBefore);
    expect(planAfter).toEqual(planBefore);

    // Stop server and restart on same homeDir
    client1.dispose();
    await started1.value.stop();
    handles.pop();

    const started2 = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(started2.ok).toBe(true);
    if (!started2.ok) return;
    handles.push(started2.value);

    const client2 = new RemoteStudioClient({
      baseUrl: started2.value.baseUrl,
      token: started2.value.info.token,
    });

    const restored = await client2.getPlanCanvasSidecar(planId);
    expect(restored).toEqual({ ok: true, value: savedState });

    // Deleting plan cleans up sidecar file
    const delRes = await client2.deletePlan(planId);
    expect(delRes).toEqual({ ok: true, value: undefined });
    expect(existsSync(join(home, 'runtime', 'plan-canvas-sidecars', `${planId}.json`))).toBe(false);

    const afterDelete = await client2.getPlanCanvasSidecar(planId);
    expect(afterDelete.ok).toBe(false);
    if (!afterDelete.ok) expect(afterDelete.error.code).toBe('PLAN_NOT_FOUND');

    client2.dispose();
  });

  it('[PLAN-B13] persists annotation regions via canvas-sidecar API across restarts without affecting PlanState, leases, or locks', async () => {
    const home = makeTempHome('nan-srv-canvas-annotations-');

    const started1 = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(started1.ok).toBe(true);
    if (!started1.ok) return;
    handles.push(started1.value);

    const client1 = new RemoteStudioClient({
      baseUrl: started1.value.baseUrl,
      token: started1.value.info.token,
    });

    const planId = asPlanId('plan_annotations_1');
    const createRes = await client1.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'global' },
      title: 'Annotation Sidecar Plan',
      goal: 'Verify annotation region persistence',
    });
    expect(createRes.ok).toBe(true);

    // Invalid annotation region is rejected with 400 INVALID_COMMAND_PAYLOAD
    const invalidPut = await fetch(`${started1.value.baseUrl}/api/plans/${planId}/canvas-sidecar`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${started1.value.info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        schemaVersion: 1,
        materials: [],
        strokes: [],
        workOverrides: {},
        annotations: [{ id: 'ann-bad', x: 0, y: 0, width: 0, height: 100, color: '#fef08a' }],
      }),
    });
    expect(invalidPut.status).toBe(400);
    const invalidBody = (await invalidPut.json()) as { error: { code: string } };
    expect(invalidBody.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    // Payload with both deprecated areas and new annotations strips areas and preserves annotations
    const mixedPut = await fetch(`${started1.value.baseUrl}/api/plans/${planId}/canvas-sidecar`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${started1.value.info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        schemaVersion: 1,
        areas: [{ id: 'legacy-area', title: 'Legacy', color: 'blue', x: 0, y: 0, width: 100, height: 100 }],
        materials: [],
        strokes: [],
        workOverrides: {},
        annotations: [
          {
            id: 'ann-1',
            x: 120,
            y: 80,
            width: 340,
            height: 220,
            color: '#fef08a',
            label: '背景区',
          },
          {
            id: 'ann-2',
            x: 500,
            y: 100,
            width: 240,
            height: 160,
            color: 'rgba(16, 185, 129, 0.14)',
          },
        ],
      }),
    });
    expect(mixedPut.status).toBe(200);
    const expectedSidecar: PlanCanvasSidecarState = {
      schemaVersion: 1,
      materials: [],
      strokes: [],
      workOverrides: {},
      annotations: [
        {
          id: 'ann-1',
          x: 120,
          y: 80,
          width: 340,
          height: 220,
          color: '#fef08a',
          label: '背景区',
        },
        {
          id: 'ann-2',
          x: 500,
          y: 100,
          width: 240,
          height: 160,
          color: 'rgba(16, 185, 129, 0.14)',
        },
      ],
    };
    expect(await mixedPut.json()).toEqual(expectedSidecar);

    const planEventsBefore = await client1.getStreamEvents(`plan:${planId}` as never, 0);
    const planBefore = await client1.getPlan(planId);
    const locksBefore = await client1.getLocks();
    const leasesBefore = await client1.listLeases();

    const putRes = await client1.savePlanCanvasSidecar(planId, expectedSidecar, { expectedRevision: 1 });
    expect(putRes).toEqual({ ok: true, value: expectedSidecar });

    // PlanState, event stream, locks, and leases are completely untouched
    expect(await client1.getStreamEvents(`plan:${planId}` as never, 0)).toEqual(planEventsBefore);
    expect(await client1.getPlan(planId)).toEqual(planBefore);
    expect(await client1.getLocks()).toEqual(locksBefore);
    expect(await client1.listLeases()).toEqual(leasesBefore);

    // Restart server and verify restoration
    client1.dispose();
    await started1.value.stop();
    handles.pop();

    const started2 = await startStudioServer({ homeDir: home, channel: 'test', port: 0 });
    expect(started2.ok).toBe(true);
    if (!started2.ok) return;
    handles.push(started2.value);

    const client2 = new RemoteStudioClient({
      baseUrl: started2.value.baseUrl,
      token: started2.value.info.token,
    });
    expect(await client2.getPlanCanvasSidecar(planId)).toEqual({ ok: true, value: expectedSidecar });

    client2.dispose();
  });

  it('[PLAN-A06] [PLAN-A07] [PLAN-B03] [PLAN-B09] handles material draft disambiguation, atomic confirm, idempotency, 403/409 guards, and restart receipt reconciliation', async () => {
    const home = makeTempHome('nan-srv-mat-drafts-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'settings.json'),
      JSON.stringify({
        schemaVersion: 1,
        defaultEngine: 'native',
        assistant: { engine: 'native', model: 'native-default' },
      }),
    );

    let turnCounter = 0;
    const capturedUserPrompts: string[] = [];
    const scriptedReplies = [
      JSON.stringify({
        summary: '请确认拆分方式',
        steps: [
          {
            kind: 'request_human',
            prompt: '请确认要生成素材草稿还是拆分为规划任务：',
            options: [
              { label: '仅生成素材草稿（不创建执行任务）', value: 'material', recommended: true },
              { label: '拆分为规划任务分支（供后续派发执行）', value: 'task' },
            ],
          },
        ],
      }),
      JSON.stringify({
        summary: '拆出 2 份素材草稿',
        steps: [
          { kind: 'reply', markdown: '已根据原始素材拆出 2 份草稿：' },
          {
            kind: 'draft_materials',
            items: [
              { title: '模块A：鉴权', text: '# 鉴权\n\n用户登录与令牌校验' },
              { title: '模块B：画布', text: '# 画布\n\n自动防重叠排布' },
            ],
          },
        ],
      }),
      JSON.stringify({
        summary: '崩溃恢复验证批次',
        steps: [
          {
            kind: 'draft_materials',
            items: [{ title: '模块C：恢复', text: '# 恢复\n\n重启回执补齐' }],
          },
        ],
      }),
    ];

    const fakeNativeProvider = {
      async *streamTurn(req: {
        readonly messages: readonly { readonly role: string; readonly content: string }[];
      }) {
        const userMsg = req.messages.find((m) => m.role === 'user')?.content ?? '';
        capturedUserPrompts.push(userMsg);
        const text =
          scriptedReplies[turnCounter++] ??
          JSON.stringify({ summary: 'ok', steps: [{ kind: 'reply', markdown: 'ok' }] });
        yield { kind: 'text' as const, text };
        yield {
          kind: 'done' as const,
          stopReason: 'end_turn' as const,
          sessionId: `sess_mat_${turnCounter}`,
        };
      },
    };

    const started1 = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
      fakeNativeProvider,
    });
    expect(started1.ok).toBe(true);
    if (!started1.ok) return;
    handles.push(started1.value);

    const client1 = new RemoteStudioClient({
      baseUrl: started1.value.baseUrl,
      token: started1.value.info.token,
    });

    const planId = asPlanId('plan_srv_mat_1');
    expect(
      (
        await client1.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: '素材协同测试',
          goal: '验证端到端素材草稿流程',
          branchAssist: 'off',
        })
      ).ok,
    ).toBe(true);

    const origMaterial = {
      id: 'mat_orig',
      x: 80,
      y: 120,
      width: 280,
      height: 160,
      title: '原始需求文档',
      createdAtMs: 1_000,
      source: {
        kind: 'text' as const,
        snapshotHash: '0123456789abcdef0123456789abcdef',
      },
      snapshot: {
        kind: 'text' as const,
        text: '1. 登录鉴权；2. 画布排布。',
      },
    };
    const putInit = await client1.savePlanCanvasSidecarSnapshot(
      planId,
      { schemaVersion: 1, materials: [origMaterial], strokes: [], workOverrides: {} },
      { expectedRevision: 0 },
    );
    expect(putInit).toEqual({
      ok: true,
      value: {
        state: { schemaVersion: 1, materials: [origMaterial], strokes: [], workOverrides: {} },
        revision: 1,
      },
    });

    const display = await client1.getPlanCanvasDisplaySnapshot(planId);
    if (!display.ok) throw Error(display.error.message);
    expect(display.value.revision).toBe(1);
    expect(display.value.state.materials[0]).not.toHaveProperty('snapshot');
    expect(JSON.stringify(display.value)).not.toContain(origMaterial.snapshot.text);
    const scope = { showArchived: false, collapsedGroups: [] };
    const summary = await client1.queryPlanCanvasSummary(planId, scope);
    if (!summary.ok) throw Error(summary.error.message);
    expect(
      await client1.queryPlanCanvasDetails(planId, {
        scope,
        version: summary.value.version,
        targets: [{ kind: 'material-body', materialId: origMaterial.id }],
      }),
    ).toMatchObject({ ok: true, value: [{ kind: 'loaded', value: { material: origMaterial } }] });
    const incomplete = {
      ...display.value,
      removeMaterialIds: [],
      upsertMaterials: [],
      state: { ...display.value.state, materials: [] },
    };
    expect(await client1.savePlanCanvasDisplaySnapshot(planId, incomplete)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_COMMAND_PAYLOAD' },
    });
    const planInitial = await client1.getPlan(planId);
    expect(planInitial.ok).toBe(true);
    if (!planInitial.ok) return;
    const baselineNodes = structuredClone(planInitial.value.nodes);
    const baselineEdges = structuredClone(planInitial.value.edges);
    const baselineWorkIds = structuredClone(planInitial.value.workIds);

    // 1. Ambiguous prompt with selected sourceRefs triggers request_human with options
    const chat1 = await client1.dispatch({
      type: 'assistant.chat',
      planId,
      entry: 'selection',
      sourceRefs: { nodeIds: [], materialIds: ['mat_orig'] },
      text: '帮我拆成两块',
    });
    expect(chat1.ok).toBe(true);

    let foundClarify = false;
    let lastPlanTimeline: unknown;
    for (let i = 0; i < 200; i++) {
      const p = await client1.getPlan(planId);
      if (p.ok) {
        lastPlanTimeline = p.value.timeline;
        if (
          p.value.timeline.some(
            (e) => e.kind === 'note' && e.by === 'assistant' && (e.decisionOptions?.length ?? 0) === 2,
          )
        ) {
          foundClarify = true;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(foundClarify, JSON.stringify(lastPlanTimeline)).toBe(true);
    expect(capturedUserPrompts[0]).toContain('1. 登录鉴权；2. 画布排布。');

    // 2. Explicit intent='material' generates pendingMaterialDrafts with sourceRefs preserved
    const chat2 = await client1.dispatch({
      type: 'assistant.chat',
      planId,
      intent: 'material',
      sourceRefs: { nodeIds: [], materialIds: ['mat_orig'] },
      text: '仅生成素材草稿',
    });
    expect(chat2.ok).toBe(true);

    let batchId = asMaterialBatchId('');
    let draftIds: readonly string[] = [];
    for (let i = 0; i < 200; i++) {
      const p = await client1.getPlan(planId);
      if (p.ok && (p.value.pendingMaterialDrafts?.length ?? 0) === 1) {
        const b = p.value.pendingMaterialDrafts![0]!;
        batchId = b.batchId;
        draftIds = b.drafts.map((d) => d.draftId);
        expect(b.sourceRefs).toEqual({ nodeIds: [], materialIds: ['mat_orig'] });
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(draftIds).toHaveLength(2);

    // 3. Agent token cannot confirm material drafts -> 403 FORBIDDEN
    const agentCreds = started1.value.engine.host.ports.credentials.issue({
      turnId: asTurnId('t_agent_forbidden'),
      runId: asRunId('r_agent_forbidden'),
      origin: { kind: 'chat' },
      scopes: ['read'],
    });
    const agentClient = new RemoteStudioClient({
      baseUrl: started1.value.baseUrl,
      token: agentCreds['NAN_STUDIO_TOKEN']!,
    });
    const forbiddenConfirm = await agentClient.dispatch({
      type: 'plan.material_draft_resolve',
      planId,
      batchId,
      action: 'confirm',
      expectedSidecarRevision: 1,
      items: [
        {
          draftId: draftIds[0]! as never,
          title: '模块A',
          rect: { x: 400, y: 120, width: 280, height: 180 },
        },
      ],
    });
    expect(forbiddenConfirm.ok).toBe(false);
    if (!forbiddenConfirm.ok) expect(forbiddenConfirm.error.code).toBe('FORBIDDEN');
    agentClient.dispose();

    // 4. Stale expectedSidecarRevision=0 -> 409 INVALID_STATE_TRANSITION (draft preserved)
    const staleConfirm = await client1.dispatch({
      type: 'plan.material_draft_resolve',
      planId,
      batchId,
      action: 'confirm',
      expectedSidecarRevision: 0,
      items: [
        {
          draftId: draftIds[0]! as never,
          title: '模块A：鉴权',
          rect: { x: 400, y: 120, width: 280, height: 180 },
        },
      ],
    });
    expect(staleConfirm.ok).toBe(false);
    if (!staleConfirm.ok) expect(staleConfirm.error.code).toBe('INVALID_STATE_TRANSITION');

    // 5. Valid confirm with expectedSidecarRevision=1 persists both materials & clears pendingMaterialDrafts
    const confirmItems = [
      {
        draftId: draftIds[0]! as never,
        title: '模块A：鉴权',
        rect: { x: 400, y: 120, width: 280, height: 180 },
      },
      {
        draftId: draftIds[1]! as never,
        title: '模块B：画布',
        rect: { x: 400, y: 320, width: 280, height: 180 },
      },
    ];
    const okConfirm = await client1.dispatch(
      {
        type: 'plan.material_draft_resolve',
        planId,
        batchId,
        action: 'confirm',
        expectedSidecarRevision: 1,
        items: confirmItems,
      },
      { idempotencyKey: 'idem-confirm-1' },
    );
    expect(okConfirm.ok).toBe(true);

    // Idempotent retry with a DIFFERENT idempotencyKey still returns ok without creating duplicates
    const dupConfirm = await client1.dispatch(
      {
        type: 'plan.material_draft_resolve',
        planId,
        batchId,
        action: 'confirm',
        expectedSidecarRevision: 1,
        items: confirmItems,
      },
      { idempotencyKey: 'idem-confirm-2' },
    );
    expect(dupConfirm).toEqual(okConfirm);

    // Stale PUT with old revision=1 is rejected with 409 so it cannot overwrite the newly created materials
    const staleSidecarPut = await client1.savePlanCanvasSidecarSnapshot(
      planId,
      { schemaVersion: 1, materials: [origMaterial], strokes: [], workOverrides: {} },
      { expectedRevision: 1 },
    );
    expect(staleSidecarPut.ok).toBe(false);
    if (!staleSidecarPut.ok) expect(staleSidecarPut.error.code).toBe('INVALID_STATE_TRANSITION');

    // Legacy/unversioned PUT without X-Expected-Sidecar-Revision is also rejected with 409 once revision > 0
    const unversionedPut = await client1.savePlanCanvasSidecar(planId, {
      schemaVersion: 1,
      materials: [origMaterial],
      strokes: [],
      workOverrides: {},
    });
    expect(unversionedPut.ok).toBe(false);
    if (!unversionedPut.ok) expect(unversionedPut.error.code).toBe('INVALID_STATE_TRANSITION');

    const sidecarAfter = await client1.getPlanCanvasSidecarSnapshot(planId);
    expect(sidecarAfter.ok).toBe(true);
    if (!sidecarAfter.ok) return;
    expect(sidecarAfter.value.revision).toBe(2);
    expect(sidecarAfter.value.state.materials).toHaveLength(3);
    expect(sidecarAfter.value.state.materials[0]).toEqual(origMaterial);
    expect(sidecarAfter.value.state.materials[1]?.source).toEqual(
      expect.objectContaining({
        kind: 'text',
        sourceRefs: { nodeIds: [], materialIds: ['mat_orig'] },
      }),
    );

    // Two concurrent pages saving against revision 2: first succeeds (rev 2 -> 3), second gets 409 conflict
    const tab1Save = await client1.savePlanCanvasSidecarSnapshot(
      planId,
      {
        ...sidecarAfter.value.state,
        strokes: [{ id: 's_tab1', ownerType: 'global', ownerId: null, color: '#111', points: [[1, 2]] }],
      },
      { expectedRevision: 2 },
    );
    expect(tab1Save.ok).toBe(true);
    if (tab1Save.ok) expect(tab1Save.value.revision).toBe(3);

    const tab2StaleSave = await client1.savePlanCanvasSidecarSnapshot(
      planId,
      { schemaVersion: 1, materials: [origMaterial], strokes: [], workOverrides: {} },
      { expectedRevision: 2 },
    );
    expect(tab2StaleSave.ok).toBe(false);
    if (!tab2StaleSave.ok) expect(tab2StaleSave.error.code).toBe('INVALID_STATE_TRANSITION');

    const planAfter = await client1.getPlan(planId);
    expect(planAfter.ok).toBe(true);
    if (planAfter.ok) {
      expect(planAfter.value.pendingMaterialDrafts).toEqual([]);
      expect(planAfter.value.nodes).toEqual(baselineNodes);
      expect(planAfter.value.edges).toEqual(baselineEdges);
      expect(planAfter.value.workIds).toEqual(baselineWorkIds);
    }

    // 6. Crash recovery: propose another batch, commit directly to sidecar store (simulating crash before event append),
    // then restart server and verify recoverAll() emits plan.material_draft_resolved & reconciles cleanly!
    const chat3 = await client1.dispatch({
      type: 'assistant.chat',
      planId,
      intent: 'material',
      text: '再拆一份恢复素材',
    });
    expect(chat3.ok).toBe(true);

    let crashBatch: NonNullable<typeof planInitial.value.pendingMaterialDrafts>[number] | undefined;
    for (let i = 0; i < 200; i++) {
      const p = await client1.getPlan(planId);
      if (p.ok && (p.value.pendingMaterialDrafts?.length ?? 0) === 1) {
        crashBatch = p.value.pendingMaterialDrafts![0];
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(crashBatch).toBeDefined();
    if (!crashBatch) return;

    const directCommit = started1.value.engine.host.ports.planCanvasSidecar!.commitMaterialBatch({
      planId,
      batchId: crashBatch.batchId,
      expectedRevision: 3,
      requestDigestInput: 'crash-recovery-digest',
      sourceRefs: crashBatch.sourceRefs,
      createdAtMs: Date.now(),
      items: [
        {
          draftId: crashBatch.drafts[0]!.draftId,
          materialId: `mat_${crashBatch.batchId}_${crashBatch.drafts[0]!.draftId}`,
          title: crashBatch.drafts[0]!.title,
          text: crashBatch.drafts[0]!.text,
          rect: { x: 700, y: 120, width: 280, height: 180 },
        },
      ],
    });
    expect(directCommit.ok).toBe(true);

    // Stop server BEFORE plan.material_draft_resolved event is appended
    client1.dispose();
    await started1.value.stop();
    handles.pop();

    const started2 = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
      fakeNativeProvider,
    });
    expect(started2.ok).toBe(true);
    if (!started2.ok) return;
    handles.push(started2.value);

    const client2 = new RemoteStudioClient({
      baseUrl: started2.value.baseUrl,
      token: started2.value.info.token,
    });
    const recoveredPlan = await client2.getPlan(planId);
    expect(recoveredPlan.ok).toBe(true);
    if (recoveredPlan.ok) {
      expect(recoveredPlan.value.pendingMaterialDrafts).toEqual([]);
      expect(recoveredPlan.value.nodes).toEqual(baselineNodes);
      expect(recoveredPlan.value.edges).toEqual(baselineEdges);
      expect(recoveredPlan.value.workIds).toEqual(baselineWorkIds);
    }
    const recoveredSidecar = await client2.getPlanCanvasSidecarSnapshot(planId);
    expect(recoveredSidecar.ok).toBe(true);
    if (recoveredSidecar.ok) {
      expect(recoveredSidecar.value.revision).toBe(4);
      expect(recoveredSidecar.value.state.materials).toHaveLength(4);
      const display = await client2.getPlanCanvasDisplaySnapshot(planId);
      if (!display.ok) throw Error(display.error.message);
      const write = {
        ...display.value,
        upsertMaterials: [],
        removeMaterialIds: [],
        state: {
          ...display.value.state,
          viewport: { x: 5, y: 6, zoom: 1 },
          materials: display.value.state.materials.map((m) => ({ ...m, x: m.x + 40 })),
        },
      };
      expect(await client2.savePlanCanvasDisplaySnapshot(planId, write)).toMatchObject({
        ok: true,
        value: { revision: 5 },
      });
      expect(await client2.savePlanCanvasDisplaySnapshot(planId, write)).toMatchObject({
        ok: false,
        error: { details: { reason: 'sidecar_revision_conflict' } },
      });
      const full = await client2.getPlanCanvasSidecar(planId);
      if (!full.ok) throw Error(full.error.message);
      expect(full.value.materials).toEqual(
        recoveredSidecar.value.state.materials.map((m) => ({ ...m, x: m.x + 40 })),
      );
      expect(full.value.viewport).toEqual(write.state.viewport);
    }
    client2.dispose();
  });

  it('[WEB-N01] freezes the plan assistant engine and model across a default change', async () => {
    const home = makeTempHome('nan-srv-frozen-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'settings.json'),
      JSON.stringify({
        schemaVersion: 1,
        defaultEngine: 'native',
        assistant: { model: 'native-default' },
      }),
    );
    const models: string[] = [];
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
      fakeNativeProvider: {
        async *streamTurn(req) {
          models.push(req.model);
          yield {
            kind: 'text' as const,
            text: JSON.stringify({ summary: 'ok', steps: [{ kind: 'reply', markdown: 'ok' }] }),
          };
          yield { kind: 'done' as const, stopReason: 'end_turn' as const, sessionId: 'frozen-assistant' };
        },
      },
    });
    if (!started.ok) throw new Error(started.error.message);
    handles.push(started.value);
    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });
    const planId = asPlanId('frozen_followup');
    const runId = makeAssistantNodeRunId(planId);
    try {
      expect(
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: 'Frozen',
          goal: 'Followup',
        }),
      ).toMatchObject({ ok: true });
      for (const number of [1, 2]) {
        expect(
          await client.dispatch({ type: 'assistant.chat', planId, text: `turn ${number}` }),
        ).toMatchObject({ ok: true });
        await expect
          .poll(
            async () => {
              const run = await client.getRun(runId);
              return run.ok && run.value.status === 'idle' && run.value.turns.length;
            },
            { timeout: 15000 },
          )
          .toBe(number);
        if (number === 1) {
          expect(
            await client.putConfig(
              'settings',
              'settings',
              JSON.stringify({
                schemaVersion: 1,
                defaultEngine: 'codex',
                assistant: { engine: 'codex', model: 'different-model' },
              }),
              '*',
            ),
          ).toMatchObject({ ok: true });
          const snapshot = await client.getConfigSnapshot();
          expect(snapshot.ok && snapshot.value.settings.defaultEngine).toBe('codex');
        }
      }
      expect(models).toEqual(['native-default', 'native-default']);
      const run = await client.getRun(runId);
      expect(run.ok && run.value.sessionId).toBe('frozen-assistant');
      expect(run.ok && run.value.config.resolvedModelConfig).toMatchObject({
        engine: 'native',
        target: { kind: 'model', id: 'native-default' },
      });
    } finally {
      client.dispose();
    }
  });

  it('[PLAN-B06] derives detached task nodes with sourceRefs from selection both directly and after request_human clarification', async () => {
    const home = makeTempHome('nan-srv-sel-task-');
    mkdirSync(join(home, 'config', 'agents'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'settings.json'),
      JSON.stringify({
        schemaVersion: 1,
        defaultEngine: 'native',
        assistant: { engine: 'native', model: 'native-default' },
      }),
    );
    writeFileSync(
      join(home, 'config', 'agents', 'dev.md'),
      `---\nschemaVersion: 1\nname: 研发\nengine: native\npermission: auto\n---\n研发。\n`,
    );

    let turnCounter = 0;
    const scriptedReplies = [
      JSON.stringify({
        summary: '请确认意图',
        steps: [
          {
            kind: 'request_human',
            prompt: '请确认生成素材还是拆分为规划任务：',
            options: [
              { label: '仅生成素材草稿（不创建执行任务）', value: 'material', recommended: true },
              { label: '拆分为规划任务分支（供后续派发执行）', value: 'task' },
            ],
          },
        ],
      }),
      JSON.stringify({
        summary: '选区派生规划任务',
        steps: [
          {
            kind: 'propose_branch',
            title: '选区派生任务',
            sourceRefs: { nodeIds: [], materialIds: ['mat_sel_1'] },
            goal: '基于选中素材实现功能',
            nodeKind: 'run',
            agentId: 'dev',
          },
        ],
      }),
    ];

    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
      fakeNativeProvider: {
        async *streamTurn() {
          const text = scriptedReplies[turnCounter++] ?? '{}';
          yield { kind: 'text' as const, text };
          yield {
            kind: 'done' as const,
            stopReason: 'end_turn' as const,
            sessionId: `sess_sel_${turnCounter}`,
          };
        },
      },
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });
    const planId = asPlanId('plan_srv_sel_task');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: '选区派生任务验证',
          goal: '验证追问后选区无父派生',
          branchAssist: 'propose',
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await client.savePlanCanvasSidecarSnapshot(
          planId,
          {
            schemaVersion: 1,
            materials: [
              {
                id: 'mat_sel_1',
                x: 80,
                y: 120,
                width: 280,
                height: 160,
                title: '来源素材',
                createdAtMs: 1_000,
                source: { kind: 'text', snapshotHash: '0123456789abcdef0123456789abcdef' },
                snapshot: { kind: 'text', text: '来源需求说明' },
              },
            ],
            strokes: [],
            workOverrides: {},
          },
          { expectedRevision: 0 },
        )
      ).ok,
    ).toBe(true);

    // 1. Ambiguous selection chat triggers request_human
    expect(
      (
        await client.dispatch({
          type: 'assistant.chat',
          planId,
          entry: 'selection',
          sourceRefs: { nodeIds: [], materialIds: ['mat_sel_1'] },
          text: '基于选中素材处理一下',
        })
      ).ok,
    ).toBe(true);

    let clarified = false;
    for (let i = 0; i < 200; i++) {
      const p = await client.getPlan(planId);
      if (
        p.ok &&
        p.value.timeline.some(
          (e) => e.kind === 'note' && e.by === 'assistant' && (e.decisionOptions?.length ?? 0) === 2,
        )
      ) {
        clarified = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(clarified).toBe(true);

    // 2. Follow-up intent='task' (without repeating sourceRefs/entry) inherits selection & creates detached node
    expect(
      (
        await client.dispatch({
          type: 'assistant.chat',
          planId,
          intent: 'task',
          text: '拆分为规划任务分支',
        })
      ).ok,
    ).toBe(true);

    let derivedFound = false;
    for (let i = 0; i < 200; i++) {
      const p = await client.getPlan(planId);
      if (p.ok && p.value.nodes.some((n) => n.title === '选区派生任务')) {
        const derived = p.value.nodes.find((n) => n.title === '选区派生任务')!;
        expect(derived.sourceRefs).toMatchObject({
          nodeIds: [],
          materialIds: ['mat_sel_1'],
          pins: [{ materialId: 'mat_sel_1', blob: { mime: 'text/plain' } }],
        });
        expect(p.value.edges.filter((e) => e.to === derived.id)).toEqual([]);
        derivedFound = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(derivedFound).toBe(true);
    client.dispose();
  });

  it('[PLAN-A08] [CHAT-T07] validates assistant.abort and run.abort payloads on HTTP /api/commands and executes assistant.abort end-to-end', async () => {
    const home = makeTempHome('nan-srv-http-abort-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'settings.json'),
      JSON.stringify({
        schemaVersion: 1,
        defaultEngine: 'native',
        assistant: { engine: 'native', model: 'native-default' },
      }),
    );
    let streamEntered = false;
    const started = await startStudioServer({
      homeDir: home,
      channel: 'test',
      port: 0,
      fakeNativeProvider: {
        async *streamTurn(_req, signal) {
          streamEntered = true;
          yield { kind: 'text' as const, text: '思考中' };
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        },
      },
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    handles.push(started.value);

    const client = new RemoteStudioClient({
      baseUrl: started.value.baseUrl,
      token: started.value.info.token,
    });

    // Reject invalid assistant.abort requestSeq at HTTP schema boundary
    const badRes = await fetch(`${started.value.baseUrl}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${started.value.info.token}`,
      },
      body: JSON.stringify({
        command: { type: 'assistant.abort', planId: 'plan_1', requestSeq: 0 },
      }),
    });
    expect(badRes.status).toBe(400);

    // Reject invalid run.abort empty turnId at HTTP schema boundary
    const badRunAbort = await fetch(`${started.value.baseUrl}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${started.value.info.token}`,
      },
      body: JSON.stringify({
        command: { type: 'run.abort', runId: 'run_1', turnId: '   ' },
      }),
    });
    expect(badRunAbort.status).toBe(400);

    // Real plan assistant.chat -> assistant.abort over HTTP
    const planId = asPlanId('plan_http_abort');
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: 'HTTP Abort Plan',
          goal: 'Verify HTTP assistant.abort',
        })
      ).ok,
    ).toBe(true);
    expect((await client.dispatch({ type: 'assistant.chat', planId, text: '先思考不要退出' })).ok).toBe(true);

    let reqSeq = 0;
    for (let i = 0; i < 200; i++) {
      const p = await client.getPlan(planId);
      const rootRunId = p.ok
        ? makeAssistantNodeRunId(planId, undefined, p.value.nodes.find((n) => n.kind === 'root')?.id)
        : undefined;
      if (
        streamEntered &&
        p.ok &&
        rootRunId &&
        p.value.assistantRequests?.[rootRunId]?.status === 'running'
      ) {
        reqSeq = p.value.assistantRequests[rootRunId]!.requestSeq;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(reqSeq).toBeGreaterThan(0);

    const abortAck = await client.dispatch({
      type: 'assistant.abort',
      planId,
      requestSeq: reqSeq,
    });
    expect(abortAck.ok).toBe(true);

    let aborted = false;
    for (let i = 0; i < 200; i++) {
      const p = await client.getPlan(planId);
      const rootRunId = p.ok
        ? makeAssistantNodeRunId(planId, undefined, p.value.nodes.find((n) => n.kind === 'root')?.id)
        : undefined;
      if (p.ok && rootRunId && p.value.assistantRequests?.[rootRunId]?.status === 'aborted') {
        aborted = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(aborted).toBe(true);
    client.dispose();
  });
});

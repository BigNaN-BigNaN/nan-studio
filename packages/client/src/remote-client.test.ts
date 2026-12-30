import type {
  AnyEnvelope,
  BlobRef,
  ConfigKind,
  DispatchAck,
  FederatedCommand,
  FederatedNodeId,
  HelloResponse,
  PlanCanvasSidecarState,
  PlanId,
  RunId,
  StreamFrame,
  StreamId,
  TurnId,
  WsClientFrame,
  WsServerFrame,
} from '@nan-studio/protocol';
import {
  asAgentRef,
  asEventId,
  asFederatedNodeId,
  asLeaseId,
  asNodeId,
  asPlanId,
  asStreamId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  CONFIG_IF_MATCH_ABSENT,
} from '@nan-studio/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteStudioClient } from './index.js';

it('[PLAN-B27] forwards the abort signal and keeps canvas errors structured', async () => {
  const controller = new AbortController();
  const client = new RemoteStudioClient({
    baseUrl: 'http://localhost',
    fetchFn: async (input, init) => {
      expect(String(input)).toBe('http://localhost/api/plans/p%2Fa/canvas-summary');
      expect(init?.signal).toBe(controller.signal);
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify(scope));
      return Response.json({ error: { code: 'STALE_VIEW', message: '过期' } }, { status: 409 });
    },
  });
  const scope = { showArchived: false, collapsedGroups: [] };
  expect(await client.queryPlanCanvasSummary(asPlanId('p/a'), scope, controller.signal)).toMatchObject({
    ok: false,
    error: { code: 'STALE_VIEW' },
  });
  client.dispose();
});
interface RecordedFetch {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

class FakeWebSocket {
  readyState = 0; // CONNECTING
  readonly sent: string[] = [];
  closeArgs: { readonly code?: number; readonly reason?: string } | null = null;
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(
    readonly url: string,
    readonly protocols?: string | string[],
  ) {}

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeArgs = {
      ...(code !== undefined ? { code } : {}),
      ...(reason !== undefined ? { reason } : {}),
    };
    this.readyState = 3; // CLOSED
    this.emit('close', {});
  }

  open(): void {
    this.readyState = 1; // OPEN
    this.emit('open', {});
  }

  serverSend(frame: WsServerFrame): void {
    this.emit('message', { data: JSON.stringify(frame) });
  }

  serverClose(): void {
    this.readyState = 3; // CLOSED
    this.emit('close', {});
  }

  parsedSent(): readonly WsClientFrame[] {
    return this.sent.map((raw) => JSON.parse(raw) as WsClientFrame);
  }

  private emit(type: string, ev: unknown): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of set) {
      fn(ev);
    }
  }
}

function makeResponse(status: number, body: unknown, statusText = ''): Response {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: async () => text,
    json: async () => (text ? JSON.parse(text) : undefined),
  } as unknown as Response;
}

function createFakeFetch(
  handler: (req: RecordedFetch, attemptIndex: number) => Promise<Response> | Response,
): { readonly fetchFn: typeof fetch; readonly calls: RecordedFetch[] } {
  const calls: RecordedFetch[] = [];
  const fetchFn: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const headers: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          headers[k] = v;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) {
          headers[k] = v;
        }
      } else {
        for (const [k, v] of Object.entries(init.headers)) {
          if (v !== undefined) headers[k] = v;
        }
      }
    }
    const rec: RecordedFetch = { url, method, headers, body: init?.body };
    calls.push(rec);
    return handler(rec, calls.length - 1);
  }) as typeof fetch;
  return { fetchFn, calls };
}

function makeEnvelope(streamId: StreamId, seq: number): AnyEnvelope {
  return {
    streamId,
    seq,
    eventId: asEventId(`evt_${seq}`),
    occurredAtMs: 1000 + seq,
    type: 'work.progressed',
    payload: { seq },
  };
}

function makeFrame(turnId: TurnId, offset: number): StreamFrame {
  return {
    turnId,
    offset,
    atMs: 2000 + offset,
    kind: 'text',
    data: `chunk-${offset}`,
  };
}

describe('RemoteStudioClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('dispatch sends Idempotency-Key and retries network errors up to 2 times with the same key', async () => {
    const ack: DispatchAck = {
      streamId: asStreamId('work:w_1'),
      fromSeq: 1,
      toSeq: 1,
    };
    const { fetchFn, calls } = createFakeFetch((_req, idx) => {
      if (idx < 2) {
        return Promise.reject(new TypeError('ECONNREFUSED'));
      }
      return makeResponse(200, { ack });
    });

    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220/',
      token: 'secret-token',
      fetchFn,
    });

    const res = await client.dispatch({
      type: 'work.start',
      workId: asWorkId('w_1'),
    });

    expect(res).toEqual({ ok: true, value: ack });
    expect(calls).toHaveLength(3);
    const key0 = calls[0]!.headers['Idempotency-Key'];
    expect(key0).toBeTruthy();
    expect(calls[1]!.headers['Idempotency-Key']).toBe(key0);
    expect(calls[2]!.headers['Idempotency-Key']).toBe(key0);
    expect(calls[0]!.headers['Authorization']).toBe('Bearer secret-token');
    expect(calls[0]!.url).toBe('http://127.0.0.1:47220/api/commands');
    expect(calls[0]!.method).toBe('POST');
  });

  it('dispatch does NOT retry 4xx/5xx HTTP errors and parses error payload', async () => {
    const { fetchFn, calls } = createFakeFetch(() =>
      makeResponse(409, {
        error: { code: 'STALE_VIEW', message: 'Attempt changed', details: { currentAttempt: 3 } },
      }),
    );

    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      fetchFn,
    });

    const res = await client.dispatch(
      {
        type: 'node.approve',
        workId: asWorkId('w_1'),
        nodeId: 'n_gate' as never,
        attempt: 2,
      },
      { idempotencyKey: 'fixed-key-123' },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers['Idempotency-Key']).toBe('fixed-key-123');
    expect(calls[0]!.headers['Authorization']).toBeUndefined();
    expect(res).toEqual({
      ok: false,
      error: {
        code: 'STALE_VIEW',
        message: 'Attempt changed',
        details: { currentAttempt: 3 },
      },
    });
  });

  it('dispatch returns STORE_UNAVAILABLE after exhausting 2 retries on network error', async () => {
    const { fetchFn, calls } = createFakeFetch(() => Promise.reject(new TypeError('socket hang up')));
    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      fetchFn,
    });

    const res = await client.dispatch({ type: 'work.cancel', workId: asWorkId('w_1') });
    expect(calls).toHaveLength(3);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('STORE_UNAVAILABLE');
    }
  });

  it('dispatches node.cowork_signoff and work.stage_append payloads over POST /api/commands', async () => {
    const { fetchFn, calls } = createFakeFetch(() =>
      makeResponse(200, { ack: { streamId: 'work:w_cw', fromSeq: 5, toSeq: 6 } }),
    );
    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      fetchFn,
    });

    const signoffRes = await client.dispatch({
      type: 'node.cowork_signoff',
      workId: asWorkId('w_cw'),
      nodeId: asNodeId('spec'),
      attempt: 1,
      seenSeq: 4,
      comment: '定稿',
    });
    expect(signoffRes.ok).toBe(true);

    const appendRes = await client.dispatch({
      type: 'work.stage_append',
      workId: asWorkId('w_cw'),
      name: '策划修订',
      mode: 'cowork',
      agentRef: asAgentRef('ns-product'),
      beforeNodeId: asNodeId('gate'),
    });
    expect(appendRes.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      command: {
        type: 'node.cowork_signoff',
        workId: 'w_cw',
        nodeId: 'spec',
        attempt: 1,
        seenSeq: 4,
        comment: '定稿',
      },
    });
    expect(JSON.parse(calls[1]!.body as string)).toEqual({
      command: {
        type: 'work.stage_append',
        workId: 'w_cw',
        name: '策划修订',
        mode: 'cowork',
        agentRef: 'ns-product',
        beforeNodeId: 'gate',
      },
    });
  });

  it('passes token via WS query fallback and subprotocol when token is provided', () => {
    const sockets: FakeWebSocket[] = [];
    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      token: 'tok_abc-123',
      wsFactory: (url, protocols) => {
        const s = new FakeWebSocket(url, protocols);
        sockets.push(s);
        return s as unknown as WebSocket;
      },
    });

    const unsub = client.subscribeInbox(() => {});
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('ws://127.0.0.1:47220/api/ws?token=tok_abc-123');
    expect(sockets[0]!.protocols).toEqual(['nan.v1', 'bearer.tok_abc-123']);

    unsub();
    client.dispose();
  });

  it('deduplicates WS sub frames when multiple listeners subscribe to the same topic and unsubs only when last leaves', () => {
    const sockets: FakeWebSocket[] = [];
    const client = new RemoteStudioClient({
      baseUrl: 'https://hub.internal',
      wsFactory: (url, protocols) => {
        const s = new FakeWebSocket(url, protocols);
        sockets.push(s);
        return s as unknown as WebSocket;
      },
    });

    const streamId = asStreamId('work:w_42');
    const seenA: number[] = [];
    const seenB: number[] = [];
    const worksSeenA: string[] = [];
    const worksSeenB: string[] = [];

    const unsubA = client.subscribe(streamId, { afterSeq: 10 }, (ev) => seenA.push(ev.seq));
    const unsubB = client.subscribe(streamId, { afterSeq: 10 }, (ev) => seenB.push(ev.seq));

    const unsubWorksA = client.subscribeWorks((c) => worksSeenA.push(c.kind));
    const unsubWorksB = client.subscribeList('works', (c) => worksSeenB.push(c.kind));

    expect(sockets).toHaveLength(1);
    const sock = sockets[0]!;
    expect(sock.url).toBe('wss://hub.internal/api/ws');
    expect(sock.protocols).toBe('nan.v1');

    sock.open();

    const sentSubs = sock.parsedSent().filter((f) => f.t === 'sub');
    expect(sentSubs).toHaveLength(2);
    expect(sentSubs[0]).toMatchObject({ t: 'sub', topic: 'stream:work:w_42', from: 10 });
    expect(sentSubs[1]).toMatchObject({ t: 'sub', topic: 'list:works' });

    const streamSubId = (sentSubs[0] as Extract<WsClientFrame, { t: 'sub' }>).id;
    const worksSubId = (sentSubs[1] as Extract<WsClientFrame, { t: 'sub' }>).id;

    sock.serverSend({
      t: 'events',
      sub: streamSubId,
      envelopes: [makeEnvelope(streamId, 11), makeEnvelope(streamId, 12)],
    });
    sock.serverSend({
      t: 'summary',
      sub: worksSubId,
      change: { kind: 'upsert', items: [] },
    });

    expect(seenA).toEqual([11, 12]);
    expect(seenB).toEqual([11, 12]);
    expect(worksSeenA).toEqual(['upsert']);
    expect(worksSeenB).toEqual(['upsert']);

    // Removing first listener must NOT send unsub
    unsubA();
    expect(sock.parsedSent().filter((f) => f.t === 'unsub')).toHaveLength(0);

    // Removing second (last) listener sends unsub once
    unsubB();
    const unsubs = sock.parsedSent().filter((f) => f.t === 'unsub');
    expect(unsubs).toEqual([{ t: 'unsub', id: streamSubId }]);

    unsubWorksA();
    expect(sock.parsedSent().filter((f) => f.t === 'unsub')).toHaveLength(1);
    unsubWorksB();
    expect(sock.parsedSent().filter((f) => f.t === 'unsub')).toHaveLength(2);

    client.dispose();
  });

  it('handles resync on stream and turn subscriptions from last seq/offset without gaps or duplicates', () => {
    const sockets: FakeWebSocket[] = [];
    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      wsFactory: (url, protocols) => {
        const s = new FakeWebSocket(url, protocols);
        sockets.push(s);
        return s as unknown as WebSocket;
      },
    });

    const streamId = asStreamId('work:w_resync');
    const turnId = asTurnId('t_resync');
    const seqs: number[] = [];
    const offsets: number[] = [];

    client.subscribe(streamId, { afterSeq: 0 }, (ev) => seqs.push(ev.seq));
    client.subscribeStream(turnId, { fromOffset: 0 }, (frames) => {
      for (const f of frames) offsets.push(f.offset);
    });

    const sock = sockets[0]!;
    sock.open();

    const sub1 = sock.parsedSent()[0] as Extract<WsClientFrame, { t: 'sub' }>;
    const sub2 = sock.parsedSent()[1] as Extract<WsClientFrame, { t: 'sub' }>;

    sock.serverSend({
      t: 'events',
      sub: sub1.id,
      envelopes: [makeEnvelope(streamId, 1), makeEnvelope(streamId, 2)],
    });
    sock.serverSend({
      t: 'frames',
      sub: sub2.id,
      frames: [makeFrame(turnId, 0), makeFrame(turnId, 1)],
    });

    // Server sends resync(slow) for stream and resync(gap) for turn
    sock.serverSend({ t: 'resync', sub: sub1.id, reason: 'slow' });
    sock.serverSend({ t: 'resync', sub: sub2.id, reason: 'gap' });

    const allSubs = sock.parsedSent().filter((f) => f.t === 'sub') as Extract<WsClientFrame, { t: 'sub' }>[];
    expect(allSubs).toHaveLength(4);
    expect(allSubs[2]).toMatchObject({ t: 'sub', topic: `stream:${streamId}`, from: 2 });
    expect(allSubs[3]).toMatchObject({ t: 'sub', topic: `turn:${turnId}`, from: 2 });

    // Even if server replays boundary seq=2 / offset=1, client deduplicates
    sock.serverSend({
      t: 'events',
      sub: allSubs[2]!.id,
      envelopes: [makeEnvelope(streamId, 2), makeEnvelope(streamId, 3), makeEnvelope(streamId, 4)],
    });
    sock.serverSend({
      t: 'frames',
      sub: allSubs[3]!.id,
      frames: [makeFrame(turnId, 1), makeFrame(turnId, 2)],
    });

    expect(seqs).toEqual([1, 2, 3, 4]);
    expect(offsets).toEqual([0, 1, 2]);

    // invalid_from resets cursor back to 0
    sock.serverSend({ t: 'resync', sub: allSubs[2]!.id, reason: 'invalid_from' });
    const subsAfterInvalid = sock.parsedSent().filter((f) => f.t === 'sub') as Extract<
      WsClientFrame,
      { t: 'sub' }
    >[];
    expect(subsAfterInvalid[4]).toMatchObject({ t: 'sub', topic: `stream:${streamId}`, from: 0 });

    client.dispose();
  });

  it('reconnects with exponential backoff, calls hello(), notifies onBuildIdChanged, and resubscribes from cursor', async () => {
    const sockets: FakeWebSocket[] = [];
    const buildChanges: Array<{ next: string; prev: string }> = [];
    let helloBuildId = 'build-1';
    const connections: boolean[] = [];

    const { fetchFn, calls } = createFakeFetch((req) => {
      if (req.url.endsWith('/api/hello')) {
        const hello: HelloResponse = {
          instanceId: 'inst-1',
          build: {
            channel: 'dev',
            version: '0.1.0',
            buildId: helloBuildId,
            protocol: { major: 1, minor: 0 },
          },
          busy: { runningNodes: [], runningRuns: [] },
          federationEnabled: false,
        };
        return makeResponse(200, hello);
      }
      return makeResponse(404, { error: { code: 'INTERNAL_ERROR', message: 'not found' } });
    });

    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      fetchFn,
      wsFactory: (url, protocols) => {
        const s = new FakeWebSocket(url, protocols);
        sockets.push(s);
        return s as unknown as WebSocket;
      },
      onConnectionChange: (connected) => connections.push(connected),
      onBuildIdChanged: (next, prev) => buildChanges.push({ next, prev }),
    });

    const helloRes = await client.hello();
    expect(helloRes.ok).toBe(true);

    const streamId = asStreamId('work:w_reconn');
    const receivedSeqs: number[] = [];
    const systemEvents: string[] = [];
    client.subscribe(streamId, { afterSeq: 0 }, (e) => receivedSeqs.push(e.seq));
    client.onSystem((kind) => systemEvents.push(kind));

    sockets[0]!.open();
    const initialSub = sockets[0]!.parsedSent()[0] as Extract<WsClientFrame, { t: 'sub' }>;
    sockets[0]!.serverSend({
      t: 'events',
      sub: initialSub.id,
      envelopes: [makeEnvelope(streamId, 1), makeEnvelope(streamId, 2)],
    });
    sockets[0]!.serverSend({ t: 'system', kind: 'server.restarting' });
    expect(systemEvents).toEqual(['server.restarting']);

    // Drop connection -> should schedule reconnect at 500ms
    sockets[0]!.serverClose();
    expect(sockets).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(499);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);

    // Fail second socket immediately -> next backoff is 1000ms
    sockets[1]!.serverClose();
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(3);

    // Server upgraded with new buildId before 3rd socket opens
    helloBuildId = 'build-2';
    sockets[2]!.open();
    await vi.advanceTimersByTimeAsync(0);

    expect(calls.filter((c) => c.url.endsWith('/api/hello'))).toHaveLength(2);
    expect(buildChanges).toEqual([{ next: 'build-2', prev: 'build-1' }]);

    const resub = sockets[2]!.parsedSent()[0] as Extract<WsClientFrame, { t: 'sub' }>;
    expect(resub).toMatchObject({ t: 'sub', topic: `stream:${streamId}`, from: 2 });

    // Deliver overlapping + new event -> no duplicates
    sockets[2]!.serverSend({
      t: 'events',
      sub: resub.id,
      envelopes: [makeEnvelope(streamId, 2), makeEnvelope(streamId, 3)],
    });
    expect(receivedSeqs).toEqual([1, 2, 3]);

    // Dispose closes WS cleanly and prevents further reconnects
    client.dispose();
    expect(sockets[2]!.closeArgs).toEqual({ code: 1000, reason: 'Client disposed' });
    expect(connections).toEqual([true, false, false, true]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sockets).toHaveLength(3);
  });

  it('getWorkDiffSummary vs getWorkDiffFile call distinct two-stage endpoints', async () => {
    const { fetchFn, calls } = createFakeFetch((req) => {
      if (req.url.includes('/diff/summary')) {
        return makeResponse(200, {
          relPath: '.',
          leftLabel: 'abc123',
          rightLabel: 'worktree',
          files: [
            {
              path: 'src/app.ts',
              status: 'modified',
              insertions: 5,
              deletions: 2,
              binary: false,
            },
          ],
        });
      }
      if (req.url.includes('/diff/file')) {
        return makeResponse(200, {
          relPath: '.',
          path: 'src/app.ts',
          patch: '@@ -1 +1 @@\n-old\n+new\n',
          byteSize: 24,
        });
      }
      return makeResponse(404, { error: { code: 'INTERNAL_ERROR', message: 'unexpected' } });
    });

    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      fetchFn,
    });

    const workId = asWorkId('w_diff');
    const summaryRes = await client.getWorkDiffSummary(workId, {
      nodeId: 'n_1',
      attempt: 2,
      leaseId: 'l_1',
      relPath: 'packages/client',
      vs: 'targetBranch',
    });
    const fileRes = await client.getWorkDiffFile(workId, 'src/app.ts', {
      nodeId: 'n_1',
      attempt: 2,
    });

    expect(summaryRes.ok).toBe(true);
    expect(fileRes.ok).toBe(true);
    expect(calls).toHaveLength(2);

    const summaryUrl = new URL(calls[0]!.url);
    expect(summaryUrl.pathname).toBe('/api/works/w_diff/diff/summary');
    expect(summaryUrl.searchParams.get('nodeId')).toBe('n_1');
    expect(summaryUrl.searchParams.get('attempt')).toBe('2');
    expect(summaryUrl.searchParams.get('leaseId')).toBe('l_1');
    expect(summaryUrl.searchParams.get('relPath')).toBe('packages/client');
    expect(summaryUrl.searchParams.get('vs')).toBe('targetBranch');
    expect(summaryUrl.searchParams.get('path')).toBeNull();

    const fileUrl = new URL(calls[1]!.url);
    expect(fileUrl.pathname).toBe('/api/works/w_diff/diff/file');
    expect(fileUrl.searchParams.get('path')).toBe('src/app.ts');
    expect(fileUrl.searchParams.get('nodeId')).toBe('n_1');
    expect(fileUrl.searchParams.get('attempt')).toBe('2');
  });

  it('routes all remaining ExtendedStudioClient HTTP endpoints accurately', async () => {
    const { fetchFn, calls } = createFakeFetch((req) => {
      if (req.method === 'DELETE') {
        return makeResponse(204, undefined);
      }
      if (req.url.endsWith('/api/blobs')) {
        const blob: BlobRef = { sha256: 'deadbeef', size: 3, mime: 'image/png' };
        return makeResponse(200, blob);
      }
      if (req.url.endsWith('/api/works/w_1/decision-chain')) {
        return makeResponse(200, { items: [{ at: 1, kind: 'approved', nodeId: 'n_1', attempt: 1 }] });
      }
      if (req.url.endsWith('/api/federation/commands')) {
        return makeResponse(200, { ack: { streamId: 'work:w_f', fromSeq: 1, toSeq: 1 } });
      }
      return makeResponse(200, {});
    });

    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      token: 'admin-tok',
      fetchFn,
    });

    const workId = asWorkId('w_1');
    const runId = 'r_1' as RunId;
    const leaseId = asLeaseId('l_1');
    const planId = 'p_1' as PlanId;
    const turnId = asTurnId('t_1');
    const streamId = asStreamId('work:w_1');
    const wsId = asWorkspaceId('ws_1');
    const nodeId: FederatedNodeId = asFederatedNodeId('node-a');

    await client.getWork(workId);
    await client.listWorks({ status: 'running', limit: 20, cursor: 'cur_1' });
    await client.getRun(runId);
    await client.listRuns();
    await client.getLease(leaseId);
    await client.listLeases();
    await client.getPlan(planId);
    await client.listPlans();
    await client.getTranscript(turnId);
    await client.getInbox();
    await client.getStreamEvents(streamId, 5);
    const blobRes = await client.uploadBlob(new Uint8Array([1, 2, 3]), 'image/png');
    expect(blobRes.ok).toBe(true);
    expect(client.getBlobUrl('deadbeef')).toBe('http://127.0.0.1:47220/api/blobs/deadbeef');

    await client.getLeaseDiffSummary(leaseId, { relPath: '.', vs: 'targetBranch' });
    await client.getLeaseDiffFile(leaseId, 'README.md', { vs: 'worktree' });
    const chainRes = await client.getDecisionChain(workId);
    expect(chainRes.ok && chainRes.value).toHaveLength(1);

    await client.getConfigSnapshot();
    await client.putConfig('flows' as ConfigKind, 'f_1', '{"nodes":[]}', 'etag_1');
    const delRes = await client.deleteConfig('flows' as ConfigKind, 'f_1', 'etag_2');
    expect(delRes).toEqual({ ok: true, value: undefined });
    await client.validateConfig('agents' as ConfigKind, '---\nid: a\n---');
    await client.reloadConfig();

    await client.listEngines(true);
    await client.getWorkspaceTopology(wsId);
    await client.getWorkspaceOrphans(wsId);
    await client.getWorkspaceOrphans();
    await client.gcWorkspaceOrphan('/tmp/orphan', 'snapshot');

    await client.getFederationStatus();
    await client.listFederatedMembers();
    await client.listFederatedWorkspaces();
    const fedCmd: FederatedCommand = {
      targetNodeId: nodeId,
      command: { type: 'work.start', workId },
      idempotencyKey: 'fed-key-1',
    };
    const fedDispatchRes = await client.dispatchFederated(fedCmd);
    expect(fedDispatchRes.ok).toBe(true);
    await client.getFederatedWork(nodeId, workId);
    await client.getFederatedDiffSummary(nodeId, workId, { attempt: 1 });
    await client.getFederatedDiffFile(nodeId, workId, 'a.ts', { relPath: '.' });
    await client.getEngineModels('agy', true);
    await client.getEngineAuth('cursor', true);
    await client.startEngineToolJob('codex', 'update');
    await client.startEngineLogin('codebuddy', 'iOA');
    await client.logoutEngine('agy');
    await client.setCodebuddyApiKey('cb-k', 'ioa');
    await client.clearCodebuddyApiKey();
    await client.getCliJob('job_1');
    await client.sendCliJobInput('job_1', 'https://cb');
    await client.cancelCliJob('job_1');

    await client.getUsageStats({
      workspaceId: wsId,
      engine: 'codex',
      originKind: 'chat',
      sinceMs: 100,
      untilMs: 200,
    });

    const endpoints = calls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`);
    expect(endpoints).toEqual([
      'GET /api/works/w_1',
      'GET /api/works?status=running&limit=20&cursor=cur_1',
      'GET /api/runs/r_1',
      'GET /api/runs',
      'GET /api/leases/l_1',
      'GET /api/leases',
      'GET /api/plans/p_1',
      'GET /api/plans',
      'GET /api/turns/t_1/transcript',
      'GET /api/inbox',
      'GET /api/streams/work%3Aw_1/events?afterSeq=5',
      'POST /api/blobs',
      'GET /api/leases/l_1/diff/summary?relPath=.&vs=targetBranch',
      'GET /api/leases/l_1/diff/file?path=README.md&vs=worktree',
      'GET /api/works/w_1/decision-chain',
      'GET /api/config/snapshot',
      'PUT /api/config/flows/f_1',
      'DELETE /api/config/flows/f_1',
      'POST /api/config/agents/validate',
      'POST /api/admin/config-reload',
      'GET /api/engines?probe=true',
      'GET /api/workspaces/ws_1/topology',
      'GET /api/workspaces/ws_1/orphans',
      'GET /api/workspaces/orphans',
      'POST /api/workspaces/orphans/gc',
      'GET /api/federation/status',
      'GET /api/federation/members',
      'GET /api/federation/workspaces',
      'POST /api/federation/commands',
      'GET /api/federation/nodes/node-a/works/w_1',
      'GET /api/federation/nodes/node-a/works/w_1/diff/summary?attempt=1',
      'GET /api/federation/nodes/node-a/works/w_1/diff/file?path=a.ts&relPath=.',
      'GET /api/engines/agy/models?refresh=true',
      'GET /api/engines/cursor/auth?refresh=true',
      'POST /api/engines/codex/tool',
      'POST /api/engines/codebuddy/auth/login',
      'POST /api/engines/agy/auth/logout',
      'PUT /api/engines/codebuddy/api-key',
      'DELETE /api/engines/codebuddy/api-key',
      'GET /api/cli-jobs/job_1',
      'POST /api/cli-jobs/job_1/input',
      'POST /api/cli-jobs/job_1/cancel',

      'GET /api/usage/stats?workspaceId=ws_1&engine=codex&originKind=chat&sinceMs=100&untilMs=200',
    ]);

    const putCall = calls.find((c) => c.method === 'PUT');
    expect(putCall?.headers['If-Match']).toBe('etag_1');
    const delCall = calls.find((c) => c.method === 'DELETE');
    expect(delCall?.headers['If-Match']).toBe('etag_2');
    const fedCall = calls.find((c) => c.url.endsWith('/api/federation/commands'));
    expect(fedCall?.headers['Idempotency-Key']).toBe('fed-key-1');

    calls.length = 0;
    await client.putConfig('prompt-trees', 'assistant', '{}', CONFIG_IF_MATCH_ABSENT, 'workspace');
    await client.deleteConfig('prompt-trees', 'assistant', CONFIG_IF_MATCH_ABSENT, 'workspace');
    expect(calls[0]?.headers['If-None-Match']).toBe('*');
    expect(calls[0]?.headers['If-Match']).toBeUndefined();
    expect(calls[1]?.headers['If-None-Match']).toBe('*');
    expect(calls[1]?.headers['If-Match']).toBeUndefined();
  });

  it('supports establishBrowserSession and authenticated fetchBlob for remote proxy image previews', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const { fetchFn, calls } = createFakeFetch((req) => {
      if (req.url.endsWith('/api/auth/session') && req.method === 'POST') {
        return makeResponse(200, { ok: true });
      }
      if (req.url.endsWith('/api/blobs/abc123') && req.method === 'GET') {
        return new Response(pngBytes, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return makeResponse(404, { error: { code: 'BLOB_NOT_FOUND', message: 'Not found' } });
    });

    const client = new RemoteStudioClient({
      baseUrl: 'https://proxy.example.com',
      token: 'remote-tok',
      fetchFn,
    });

    const sessRes = await client.establishBrowserSession();
    expect(sessRes).toEqual({ ok: true, value: undefined });

    const blobRes = await client.fetchBlob('abc123');
    expect(blobRes.ok).toBe(true);
    if (blobRes.ok) {
      expect(blobRes.value.mime).toBe('image/png');
      expect(Array.from(blobRes.value.bytes)).toEqual(Array.from(pngBytes));
    }

    const missingRes = await client.fetchBlob('missing');
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.error.code).toBe('BLOB_NOT_FOUND');
    }

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST https://proxy.example.com/api/auth/session',
      'GET https://proxy.example.com/api/blobs/abc123',
      'GET https://proxy.example.com/api/blobs/missing',
    ]);
    expect(calls[0]?.headers['Authorization']).toBe('Bearer remote-tok');
    expect(calls[1]?.headers['Authorization']).toBe('Bearer remote-tok');
  });

  it('createBrowserSession and logoutBrowserSession call auth endpoints and validate empty tokens', async () => {
    const { fetchFn, calls } = createFakeFetch((req) => {
      if (req.url.endsWith('/api/auth/session')) {
        return makeResponse(200, { ok: true, expiresAtMs: 1_900_000_000_000 });
      }
      if (req.url.endsWith('/api/auth/logout')) {
        return makeResponse(200, { ok: true });
      }
      return makeResponse(404, { error: { code: 'INTERNAL_ERROR', message: 'not found' } });
    });

    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      fetchFn,
    });

    const emptyRes = await client.createBrowserSession('   ');
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) {
      expect(emptyRes.error.code).toBe('UNAUTHENTICATED');
    }
    expect(calls).toHaveLength(0);

    const loginRes = await client.createBrowserSession('  tok-123  ');
    expect(loginRes).toEqual({ ok: true, value: { ok: true, expiresAtMs: 1_900_000_000_000 } });
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('http://127.0.0.1:47220/api/auth/session');
    expect(calls[0]?.headers['Authorization']).toBe('Bearer tok-123');

    const refreshSessionRes = await client.createBrowserSession();
    expect(refreshSessionRes.ok).toBe(true);
    expect(calls[1]?.headers['Authorization']).toBeUndefined();

    const logoutRes = await client.logoutBrowserSession();
    expect(logoutRes).toEqual({ ok: true, value: { ok: true } });
    expect(calls[2]?.method).toBe('POST');
    expect(calls[2]?.url).toBe('http://127.0.0.1:47220/api/auth/logout');
  });

  it('getPlanCanvasSidecar, savePlanCanvasSidecar, and extractPlanMaterial call endpoints and propagate errors', async () => {
    const sidecar: PlanCanvasSidecarState = {
      schemaVersion: 1,
      materials: [
        {
          id: 'mat-1',
          x: 100,
          y: 120,
          width: 280,
          height: 160,
          title: 'Pinned turn',
          createdAtMs: 1700000000000,
          source: {
            kind: 'turn',
            runId: 'run-1' as never,
            turnId: 'turn-1' as never,
            turnIndex: 0,
            snapshotHash: '0123456789abcdef0123456789abcdef',
          },
          snapshot: {
            kind: 'turn',
            userPrompt: 'Check persistence',
            assistantText: 'OK',
            partCount: 1,
            truncated: false,
          },
        },
      ],
      strokes: [
        {
          id: 'stroke-1',
          ownerType: 'global',
          ownerId: null,
          color: '#111827',
          points: [
            [0, 0],
            [12, 18],
          ],
        },
      ],
      workOverrides: {
        'work-1': { width: 280, height: 160, collapsed: true },
      },
    };

    const { fetchFn, calls } = createFakeFetch((req) => {
      if (req.method === 'GET' && req.url.endsWith('/api/plans/plan%2F1/canvas-sidecar')) {
        return makeResponse(200, sidecar);
      }
      if (req.method === 'PUT' && req.url.endsWith('/api/plans/plan%2F1/canvas-sidecar')) {
        return makeResponse(200, JSON.parse(String(req.body)));
      }
      if (req.url.endsWith('/api/plans/missing/canvas-sidecar')) {
        return makeResponse(404, {
          error: { code: 'PLAN_NOT_FOUND', message: 'Plan "missing" not found' },
        });
      }
      return makeResponse(400, { error: { code: 'INVALID_COMMAND_PAYLOAD', message: 'bad' } });
    });

    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      token: 'tok-sidecar',
      fetchFn,
    });

    const getRes = await client.getPlanCanvasSidecar(asPlanId('plan/1'));
    expect(getRes).toEqual({ ok: true, value: sidecar });

    const saveRes = await client.savePlanCanvasSidecar(asPlanId('plan/1'), sidecar);
    expect(saveRes).toEqual({ ok: true, value: sidecar });
    expect(calls[1]?.headers['Content-Type']).toBe('application/json');
    expect(calls[1]?.headers['Authorization']).toBe('Bearer tok-sidecar');

    const missingRes = await client.getPlanCanvasSidecar(asPlanId('missing'));
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.error.code).toBe('PLAN_NOT_FOUND');
    }
  });

  it('[PLAN-A07] getPlanCanvasSidecarSnapshot and savePlanCanvasSidecarSnapshot exchange X-Sidecar-Revision headers', async () => {
    const sidecar: PlanCanvasSidecarState = {
      schemaVersion: 1,
      materials: [],
      strokes: [],
      workOverrides: {},
    };
    const { fetchFn, calls } = createFakeFetch((req) => {
      if (req.method === 'GET' && req.url.endsWith('/api/plans/p1/canvas-sidecar')) {
        return new Response(JSON.stringify(sidecar), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Sidecar-Revision': '4' },
        });
      }
      if (req.method === 'PUT' && req.url.endsWith('/api/plans/p1/canvas-sidecar')) {
        if (
          (req.headers['X-Expected-Sidecar-Revision'] ?? req.headers['x-expected-sidecar-revision']) === '3'
        ) {
          return makeResponse(409, {
            error: { code: 'INVALID_STATE_TRANSITION', message: 'revision conflict' },
          });
        }
        return new Response(String(req.body), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Sidecar-Revision': '5' },
        });
      }
      return makeResponse(400, { error: { code: 'INVALID_COMMAND_PAYLOAD', message: 'bad' } });
    });

    const client = new RemoteStudioClient({
      baseUrl: 'http://127.0.0.1:47220',
      token: 'tok-rev',
      fetchFn,
    });

    const snapRes = await client.getPlanCanvasSidecarSnapshot(asPlanId('p1'));
    expect(snapRes).toEqual({ ok: true, value: { state: sidecar, revision: 4 } });

    const stalePut = await client.savePlanCanvasSidecarSnapshot(asPlanId('p1'), sidecar, {
      expectedRevision: 3,
    });
    expect(stalePut.ok).toBe(false);
    if (!stalePut.ok) expect(stalePut.error.code).toBe('INVALID_STATE_TRANSITION');

    const freshPut = await client.savePlanCanvasSidecarSnapshot(asPlanId('p1'), sidecar, {
      expectedRevision: 4,
    });
    expect(freshPut).toEqual({ ok: true, value: { state: sidecar, revision: 5 } });
    expect(calls[2]?.headers['X-Expected-Sidecar-Revision']).toBe('4');
  });
});

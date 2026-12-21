import type { StudioEngine } from '@nan-studio/engine';
import type {
  AnyEnvelope,
  FederationStatus,
  InboxItem,
  LockSnapshot,
  StreamFrame,
  StreamId,
  SystemPushKind,
  TurnId,
  Unsubscribe,
  WsClientFrame,
  WsServerFrame,
} from '@nan-studio/protocol';
import { asStreamId, asTurnId, makeError } from '@nan-studio/protocol';
import type { ConfigManager } from '@nan-studio/runtime';
import type { WebSocket } from 'ws';
import { WebSocketServer } from 'ws';
import type { AuthManager } from './auth.js';
import { wsClientFrameSchema } from './schema/index.js';

const MAX_SUBS_PER_CONN = 256;
const MAX_SOCKET_BACKPRESSURE_BYTES = 16 * 1024 * 1024;
const MAX_EVENT_SUB_BACKLOG = 2000;
const MAX_EVENT_SUB_BYTES = 4 * 1024 * 1024;

interface ConnState {
  readonly ws: WebSocket;
  readonly subs: Map<
    string,
    { readonly unsub: Unsubscribe; queuedEvents: number; queuedBytes: number; readonly topic: string }
  >;
  alive: boolean;
}

export class WsGateway {
  readonly wss: WebSocketServer;
  private readonly conns = new Set<ConnState>();
  private readonly pingTimer: ReturnType<typeof setInterval>;

  constructor(
    private readonly engine: StudioEngine,
    private readonly configManager: ConfigManager,
    private readonly auth: AuthManager,
    private readonly getFederationStatus?: () => FederationStatus,
    private readonly subscribeFederation?: (fn: (st: FederationStatus) => void) => Unsubscribe,
  ) {
    this.wss = new WebSocketServer({
      noServer: true,
      handleProtocols: (protocols) => (protocols.has('nan.v1') ? 'nan.v1' : false),
    });

    this.wss.on('connection', (ws) => {
      const conn: ConnState = { ws, subs: new Map(), alive: true };
      this.conns.add(conn);

      ws.on('pong', () => {
        conn.alive = true;
      });

      ws.on('message', (raw) => {
        this.handleMessage(conn, raw.toString('utf8'));
      });

      ws.on('close', () => {
        for (const s of conn.subs.values()) s.unsub();
        conn.subs.clear();
        this.conns.delete(conn);
      });
    });

    this.pingTimer = setInterval(() => {
      for (const conn of this.conns) {
        if (!conn.alive) {
          conn.ws.terminate();
          continue;
        }
        conn.alive = false;
        conn.ws.ping();
      }
    }, 20_000);
  }

  close(): void {
    clearInterval(this.pingTimer);
    for (const conn of this.conns) {
      for (const s of conn.subs.values()) s.unsub();
      conn.ws.close();
    }
    this.wss.close();
  }

  broadcastSystem(kind: SystemPushKind, data?: unknown): void {
    const frame: WsServerFrame = {
      t: 'system',
      kind,
      ...(data !== undefined ? { data: data as never } : {}),
    };
    const payload = JSON.stringify(frame);
    for (const conn of this.conns) {
      if (conn.ws.readyState === conn.ws.OPEN) {
        conn.ws.send(payload);
      }
    }
  }

  private sendFrame(conn: ConnState, subId: string | undefined, frame: WsServerFrame): void {
    if (conn.ws.readyState !== conn.ws.OPEN) return;
    if (conn.ws.bufferedAmount > MAX_SOCKET_BACKPRESSURE_BYTES) {
      conn.ws.close(1013, 'Slow consumer socket buffer exceeded 16MB');
      return;
    }
    const text = JSON.stringify(frame);
    if (subId && frame.t === 'events') {
      const sub = conn.subs.get(subId);
      if (sub) {
        sub.queuedEvents += frame.envelopes.length;
        sub.queuedBytes += text.length;
        if (
          conn.ws.bufferedAmount > 0 &&
          (sub.queuedEvents > MAX_EVENT_SUB_BACKLOG || sub.queuedBytes > MAX_EVENT_SUB_BYTES)
        ) {
          sub.unsub();
          conn.subs.delete(subId);
          conn.ws.send(JSON.stringify({ t: 'resync', sub: subId, reason: 'slow' } satisfies WsServerFrame));
          return;
        }
        if (conn.ws.bufferedAmount === 0) {
          sub.queuedEvents = 0;
          sub.queuedBytes = 0;
        }
      }
    }
    conn.ws.send(text);
  }

  private handleMessage(conn: ConnState, raw: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      this.sendFrame(conn, undefined, {
        t: 'error',
        error: makeError('INVALID_COMMAND_PAYLOAD', 'Invalid WS JSON'),
      });
      return;
    }
    const check = wsClientFrameSchema.safeParse(parsedJson);
    if (!check.success) {
      this.sendFrame(conn, undefined, {
        t: 'error',
        error: makeError('INVALID_COMMAND_PAYLOAD', 'Invalid WS frame', check.error.issues as never),
      });
      return;
    }
    const frame: WsClientFrame = check.data;

    if (frame.t === 'ping') {
      this.sendFrame(conn, undefined, { t: 'pong' });
      return;
    }
    if (frame.t === 'unsub') {
      const cur = conn.subs.get(frame.id);
      if (cur) {
        cur.unsub();
        conn.subs.delete(frame.id);
      }
      return;
    }

    // sub
    if (conn.subs.size >= MAX_SUBS_PER_CONN) {
      this.sendFrame(conn, frame.id, {
        t: 'error',
        sub: frame.id,
        error: makeError('FORBIDDEN', `Max ${MAX_SUBS_PER_CONN} subscriptions per connection`),
      });
      return;
    }

    conn.subs.get(frame.id)?.unsub();
    const topic = frame.topic;

    let unsub: Unsubscribe;
    if (topic.startsWith('stream:')) {
      const sid = asStreamId(topic.slice('stream:'.length));
      unsub = this.engine.client.subscribe(
        sid as StreamId,
        { afterSeq: frame.from ?? 0 },
        (env: AnyEnvelope) => {
          this.sendFrame(conn, frame.id, { t: 'events', sub: frame.id, envelopes: [env] });
        },
      );
    } else if (topic.startsWith('turn:')) {
      const tid = asTurnId(topic.slice('turn:'.length));
      unsub = this.engine.client.subscribeStream(
        tid as TurnId,
        { fromOffset: frame.from ?? 0 },
        (frames: readonly StreamFrame[]) => {
          this.sendFrame(conn, frame.id, { t: 'frames', sub: frame.id, frames });
        },
      );
    } else if (
      topic === 'list:works' ||
      topic === 'list:runs' ||
      topic === 'list:leases' ||
      topic === 'list:plans'
    ) {
      const kind = topic.slice(5) as 'works' | 'runs' | 'leases' | 'plans';
      unsub = this.engine.client.subscribeList(kind, (change) => {
        this.sendFrame(conn, frame.id, { t: 'summary', sub: frame.id, change });
      });
    } else if (topic === 'inbox') {
      unsub = this.engine.client.subscribeInbox((items: readonly InboxItem[]) => {
        this.sendFrame(conn, frame.id, { t: 'snapshot', sub: frame.id, data: items });
      });
    } else if (topic === 'locks') {
      unsub = this.engine.client.subscribeLocks((snap: LockSnapshot) => {
        this.sendFrame(conn, frame.id, { t: 'snapshot', sub: frame.id, data: snap });
      });
    } else if (topic === 'config') {
      unsub = this.configManager.subscribe((notif) => {
        this.sendFrame(conn, frame.id, { t: 'snapshot', sub: frame.id, data: notif });
      });
    } else if (topic === 'federation' && this.subscribeFederation && this.getFederationStatus) {
      this.sendFrame(conn, frame.id, { t: 'snapshot', sub: frame.id, data: this.getFederationStatus() });
      unsub = this.subscribeFederation((st) => {
        this.sendFrame(conn, frame.id, { t: 'snapshot', sub: frame.id, data: st });
      });
    } else {
      this.sendFrame(conn, frame.id, {
        t: 'error',
        sub: frame.id,
        error: makeError('INVALID_COMMAND_PAYLOAD', `Unknown WS topic "${topic}"`),
      });
      return;
    }

    conn.subs.set(frame.id, { unsub, queuedEvents: 0, queuedBytes: 0, topic });
  }

  handleUpgrade(
    req: import('node:http').IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
  ): void {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let urlToken = url.searchParams.get('token') ?? undefined;
    if (!urlToken) {
      const protoHeader = req.headers['sec-websocket-protocol'];
      if (typeof protoHeader === 'string') {
        for (const p of protoHeader.split(',')) {
          const trimmed = p.trim();
          if (trimmed.startsWith('bearer.')) {
            urlToken = trimmed.slice('bearer.'.length);
            break;
          }
        }
      }
    }
    const hostErr = this.auth.checkHostAndOrigin(req, urlToken);
    if (hostErr) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const sub = this.auth.authenticate(req, urlToken);
    if (!sub || sub.kind === 'agent') {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
  }
}

import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { dirname } from 'node:path';
import type { TurnCredentialIssuer, TurnCredentialRequest } from '@nan-studio/engine';
import type { AnyCommand, RuntimeChannel, StudioError, StudioScope } from '@nan-studio/protocol';
import { makeError } from '@nan-studio/protocol';
import { cookieNameFor } from '@nan-studio/runtime';

export interface AuthSubject {
  readonly kind: 'admin' | 'browser' | 'agent' | 'federated_member';
  readonly subjectId: string;
  readonly scopes: readonly StudioScope[];
  readonly turnId?: string;
  readonly runId?: string;
}

// Agent tokens reach model-controlled processes, so anything not listed here is refused.
// These commands only draft or rename: none of them runs work, touches Git or answers a gate.
const AGENT_COMMANDS = new Set<AnyCommand['type']>([
  'plan.create',
  'plan.branch_add',
  'plan.update_meta',
  'work.update_meta',
  'run.update_meta',
]);

type RouteRule = readonly [method: string, path: RegExp];
// Config writes are listed because each of those routes also checks the agent's own write scope.
const AGENT_ROUTES: readonly RouteRule[] = [
  [
    'GET',
    /^\/api\/(hello|works|runs|leases|plans|inbox|locks|usage|streams|turns|blobs|config|engines|workspaces)(\/|$)/,
  ],
  ['POST', /^\/api\/(commands|blobs|diff\/summary|config\/reload|engines\/model-preview)$/],
  ['POST', /^\/api\/config\/([^/]+\/)?validate$/],
  ['PUT', /^\/api\/config\/[^/]+\/.+$/],
  ['DELETE', /^\/api\/config\/[^/]+\/.+$/],
  ['POST', /^\/api\/locks\/(acquire|heartbeat|release)$/],
  ['POST', /^\/api\/workspaces(\/(mcp|active))?$/],
  ['DELETE', /^\/api\/workspaces\/[^/]+$/],
  ['POST', /^\/api\/assets\/cli\/(apply|import)$/],
];
// What a Hub calls on its nodes: see FederatedProxy and SummarySyncPoller.
const MEMBER_ROUTES: readonly RouteRule[] = [
  ['GET', /^\/api\/hello$/],
  ['GET', /^\/api\/works\/[^/]+(\/diff(\/(summary|file))?)?$/],
  ['GET', /^\/api\/turns\/[^/]+\/transcript$/],
  ['GET', /^\/api\/blobs\/[^/]+$/],
  ['GET', /^\/api\/federation\/summary(-events)?$/],
  ['POST', /^\/api\/commands$/],
];

export class InMemoryTurnCredentialIssuer implements TurnCredentialIssuer {
  private readonly tokens = new Map<
    string,
    { readonly turnId: string; readonly runId: string; readonly scopes: readonly StudioScope[] }
  >();
  private readonly turnToToken = new Map<string, string>();
  private baseUrl = '';
  private channel: RuntimeChannel = 'dev';

  configure(baseUrl: string, channel: RuntimeChannel): void {
    this.baseUrl = baseUrl;
    this.channel = channel;
  }

  issue(req: TurnCredentialRequest): Readonly<Record<string, string>> {
    const token = randomBytes(32).toString('base64url');
    this.tokens.set(token, { turnId: req.turnId, runId: req.runId, scopes: req.scopes });
    this.turnToToken.set(req.turnId, token);
    return {
      NAN_STUDIO_URL: this.baseUrl,
      NAN_STUDIO_TOKEN: token,
      NAN_TURN_ID: req.turnId,
      NAN_STUDIO_CRED_CHANNEL: this.channel,
    };
  }

  revoke(turnId: string): void {
    const token = this.turnToToken.get(turnId);
    if (token) {
      this.turnToToken.delete(turnId);
      this.tokens.delete(token);
    }
  }

  verifyAgentToken(token: string): AuthSubject | null {
    const rec = this.tokens.get(token);
    if (!rec) return null;
    return {
      kind: 'agent',
      subjectId: `turn:${rec.turnId}`,
      scopes: rec.scopes,
      turnId: rec.turnId,
      runId: rec.runId,
    };
  }
}

const BROWSER_TICKET_TTL_MS = 24 * 60 * 60 * 1000;
const BROWSER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PERSISTED_SESSIONS = 64;
const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROXY_HEADER =
  /^(?:forwarded|via$|x-forwarded|x-real-ip$|x-client-ip$|true-client-ip$|cf-|x-original-|x-proxy-|x-envoy-|x-tunnel-|proxy-)/;

interface SessionRecord {
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

interface PersistedSessionRecord extends SessionRecord {
  readonly idHash: string;
}

interface PersistedSessionsFile {
  readonly version: 1;
  readonly sessions: readonly PersistedSessionRecord[];
}

function hashSessionId(sid: string): string {
  return createHash('sha256').update(sid).digest('hex');
}

function firstForwardedValue(raw: string | string[] | undefined): string | undefined {
  const str = Array.isArray(raw) ? raw[0] : raw;
  if (!str) return undefined;
  const first = str.split(',')[0]?.trim();
  return first || undefined;
}

function stripDefaultPort(host: string, proto: string | undefined): string {
  if (proto === 'https' && host.endsWith(':443')) return host.slice(0, -4);
  if (proto === 'http' && host.endsWith(':80')) return host.slice(0, -3);
  return host;
}

function parseForwardedHeader(raw: string | string[] | undefined): {
  readonly host?: string;
  readonly proto?: string;
} {
  const str = firstForwardedValue(raw);
  if (!str) return {};
  let host: string | undefined;
  let proto: string | undefined;
  for (const part of str.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim().toLowerCase();
    const v = part
      .slice(eq + 1)
      .trim()
      .replace(/^"|"$/g, '');
    if (k === 'host' && v) host = v;
    if (k === 'proto' && v) proto = v.toLowerCase();
  }
  return { ...(host ? { host } : {}), ...(proto ? { proto } : {}) };
}

export class AuthManager {
  private readonly tickets = new Map<string, number>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly memberTokens = new Map<string, string>();
  private readonly sessionTtlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly opts: {
      readonly channel: RuntimeChannel;
      readonly port: number;
      readonly adminToken: string;
      readonly federatedBind?: string;
      readonly turnCredentials: InMemoryTurnCredentialIssuer;
      readonly sessionFilePath?: string;
      readonly sessionTtlMs?: number;
      readonly now?: () => number;
    },
  ) {
    this.sessionTtlMs = opts.sessionTtlMs ?? BROWSER_SESSION_TTL_MS;
    this.now = opts.now ?? (() => Date.now());
    this.loadPersistedSessions();
  }

  getCookieName(): string {
    return cookieNameFor(this.opts.channel, this.opts.port);
  }

  getSessionMaxAgeSeconds(): number {
    return Math.max(1, Math.floor(this.sessionTtlMs / 1000));
  }

  issueBrowserTicket(): string {
    const now = this.now();
    for (const [key, expires] of this.tickets) {
      if (expires <= now) this.tickets.delete(key);
    }
    const ticket = randomBytes(24).toString('base64url');
    this.tickets.set(ticket, now + BROWSER_TICKET_TTL_MS);
    return ticket;
  }

  createBrowserSession(): {
    readonly sid: string;
    readonly expiresAtMs: number;
    readonly maxAgeSeconds: number;
  } {
    const sid = randomBytes(24).toString('base64url');
    const nowMs = this.now();
    const expiresAtMs = nowMs + this.sessionTtlMs;
    this.sessions.set(hashSessionId(sid), { createdAtMs: nowMs, expiresAtMs });
    this.savePersistedSessions();
    return {
      sid,
      expiresAtMs,
      maxAgeSeconds: this.getSessionMaxAgeSeconds(),
    };
  }

  redeemBrowserTicket(ticket: string): string | null {
    const exp = this.tickets.get(ticket);
    if (exp === undefined) return null;
    if (exp <= this.now()) {
      this.tickets.delete(ticket);
      return null;
    }
    return this.createBrowserSession().sid;
  }

  revokeBrowserSession(sid: string): boolean {
    if (!sid) return false;
    const deleted = this.sessions.delete(hashSessionId(sid));
    if (deleted) {
      this.savePersistedSessions();
    }
    return deleted;
  }

  extractCookieSessionId(req: IncomingMessage): string | null {
    const cookies = req.headers.cookie;
    if (!cookies) return null;
    const cookieName = this.getCookieName();
    for (const part of cookies.split(';')) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (k === cookieName && v) {
        return v;
      }
    }
    return null;
  }

  hasCookieSessionToken(req: IncomingMessage): boolean {
    return this.extractCookieSessionId(req) !== null;
  }

  registerMemberToken(nodeId: string, token: string): void {
    this.memberTokens.set(token, nodeId);
  }

  private isLocalHost(host: string): boolean {
    const port = this.opts.port;
    return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
  }

  canStartLocalBrowserSession(req: IncomingMessage): boolean {
    const { headers } = req;
    const host = headers.host;
    // Only the Web shell's same-origin handshake can opt in. A loopback
    // socket alone could be a tunnel, even with a rewritten Host.
    return (
      !this.opts.federatedBind &&
      LOOPBACK_PEERS.has(req.socket.remoteAddress ?? '') &&
      !!host &&
      this.isLocalHost(host) &&
      headers.authorization === undefined &&
      !this.hasCookieSessionToken(req) &&
      !Object.keys(headers).some((name) => PROXY_HEADER.test(name)) &&
      headers['sec-fetch-site'] === 'same-origin' &&
      (headers.origin === undefined || headers.origin === `http://${host}`) &&
      headers.referer?.startsWith(`http://${host}/`) === true
    );
  }

  checkHostAndOrigin(req: IncomingMessage, urlToken?: string): StudioError | null {
    const host = req.headers.host;
    if (!host) {
      return makeError('FORBIDDEN', 'Missing Host header');
    }

    const fwd = parseForwardedHeader(req.headers['forwarded']);
    const fwdHost = firstForwardedValue(req.headers['x-forwarded-host']) ?? fwd.host;
    const rawProto = firstForwardedValue(req.headers['x-forwarded-proto']) ?? fwd.proto;
    const fwdProto = rawProto?.toLowerCase();
    const hasProxyProto = fwdProto === 'http' || fwdProto === 'https';

    const isLocalHost = this.isLocalHost(host);

    if (!this.opts.federatedBind && !isLocalHost) {
      const trustedForwardedHost = fwdHost !== undefined || hasProxyProto;
      if (!trustedForwardedHost) {
        return makeError('FORBIDDEN', `Host "${host}" is not allowed in local mode`);
      }
    }

    const origin = req.headers.origin;
    if (origin !== undefined && !this.opts.federatedBind) {
      const expectedLocal = new Set([
        `http://127.0.0.1:${this.opts.port}`,
        `http://localhost:${this.opts.port}`,
        `http://[::1]:${this.opts.port}`,
      ]);
      if (!expectedLocal.has(origin)) {
        const externalHost = fwdHost ?? (!isLocalHost ? host : undefined);
        const normalizedHost = externalHost ? stripDefaultPort(externalHost, fwdProto) : undefined;
        const matchesForwardedOrigin =
          Boolean(normalizedHost && hasProxyProto) &&
          (origin === `${fwdProto}://${externalHost}` || origin === `${fwdProto}://${normalizedHost}`);
        const hasValidBearer = this.authenticateBearer(req, urlToken) !== null;
        if (!matchesForwardedOrigin && !hasValidBearer) {
          return makeError('ORIGIN_REJECTED', `Origin "${origin}" rejected`);
        }
      }
    }

    return null;
  }

  private authenticateBearer(req: IncomingMessage, urlToken?: string): AuthSubject | null {
    const auth = req.headers.authorization;
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : urlToken;
    if (!bearer) return null;
    if (bearer === this.opts.adminToken) {
      return { kind: 'admin', subjectId: 'admin', scopes: ['read', 'config.validate'] };
    }
    const agent = this.opts.turnCredentials.verifyAgentToken(bearer);
    if (agent) return agent;
    const memberNode = this.memberTokens.get(bearer);
    if (memberNode) {
      return { kind: 'federated_member', subjectId: `node:${memberNode}`, scopes: ['read'] };
    }
    return null;
  }

  authenticate(req: IncomingMessage, urlToken?: string): AuthSubject | null {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ') || urlToken) {
      return this.authenticateBearer(req, urlToken);
    }

    const sid = this.extractCookieSessionId(req);
    if (sid) {
      const idHash = hashSessionId(sid);
      const rec = this.sessions.get(idHash);
      if (rec) {
        if (rec.expiresAtMs <= this.now()) {
          this.sessions.delete(idHash);
          this.savePersistedSessions();
          return null;
        }
        return {
          kind: 'browser',
          subjectId: `sid:${idHash.slice(0, 8)}`,
          scopes: ['read', 'config.validate'],
        };
      }
    }
    return null;
  }

  private pruneAndCapSessions(): boolean {
    const nowMs = this.now();
    let changed = false;
    for (const [idHash, rec] of this.sessions) {
      if (rec.expiresAtMs <= nowMs) {
        this.sessions.delete(idHash);
        changed = true;
      }
    }
    if (this.sessions.size > MAX_PERSISTED_SESSIONS) {
      const ordered = [...this.sessions.entries()].sort((a, b) => b[1].createdAtMs - a[1].createdAtMs);
      this.sessions.clear();
      for (const [idHash, rec] of ordered.slice(0, MAX_PERSISTED_SESSIONS)) {
        this.sessions.set(idHash, rec);
      }
      changed = true;
    }
    return changed;
  }

  private loadPersistedSessions(): void {
    const path = this.opts.sessionFilePath;
    if (!path || !existsSync(path)) return;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<PersistedSessionsFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.sessions)) return;
      const nowMs = this.now();
      let sawExpiredOrExtra = false;
      for (const item of parsed.sessions) {
        if (
          item &&
          typeof item.idHash === 'string' &&
          item.idHash.length > 0 &&
          typeof item.createdAtMs === 'number' &&
          Number.isFinite(item.createdAtMs) &&
          typeof item.expiresAtMs === 'number' &&
          Number.isFinite(item.expiresAtMs)
        ) {
          if (item.expiresAtMs > nowMs) {
            this.sessions.set(item.idHash, {
              createdAtMs: item.createdAtMs,
              expiresAtMs: item.expiresAtMs,
            });
          } else {
            sawExpiredOrExtra = true;
          }
        }
      }
      if (this.pruneAndCapSessions() || sawExpiredOrExtra) {
        this.savePersistedSessions();
      }
    } catch {
      // Corrupt or unreadable session store should not block server startup
    }
  }

  private savePersistedSessions(): void {
    const path = this.opts.sessionFilePath;
    if (!path) return;
    this.pruneAndCapSessions();
    const payload: PersistedSessionsFile = {
      version: 1,
      sessions: [...this.sessions.entries()].map(([idHash, rec]) => ({
        idHash,
        createdAtMs: rec.createdAtMs,
        expiresAtMs: rec.expiresAtMs,
      })),
    };
    try {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
      writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      renameSync(tmp, path);
      try {
        chmodSync(path, 0o600);
      } catch {
        // Windows best-effort
      }
    } catch {
      // Best-effort persistence
    }
  }

  canAccessRoute(subject: AuthSubject, method: string, path: string): boolean {
    if (subject.kind === 'admin' || subject.kind === 'browser') return true;
    const rules = subject.kind === 'agent' ? AGENT_ROUTES : MEMBER_ROUTES;
    return rules.some(([m, re]) => m === method && re.test(path));
  }

  canDispatchCommand(subject: AuthSubject, cmd: AnyCommand): boolean {
    if (subject.kind !== 'agent') return true;
    if (cmd.type === 'plan.branch_add' && cmd.draft !== true) return false;
    return AGENT_COMMANDS.has(cmd.type);
  }

  canWriteConfig(subject: AuthSubject, kind: string): boolean {
    if (subject.kind === 'admin' || subject.kind === 'browser') return true;
    if (subject.kind === 'agent') {
      return subject.scopes.includes(`config.write:${kind}` as StudioScope);
    }
    return false;
  }
}

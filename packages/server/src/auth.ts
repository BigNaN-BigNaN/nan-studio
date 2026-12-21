import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { TurnCredentialIssuer, TurnCredentialRequest } from '@nan-studio/engine';
import type { RuntimeChannel, StudioError, StudioScope } from '@nan-studio/protocol';
import { makeError } from '@nan-studio/protocol';
import { cookieNameFor } from '@nan-studio/runtime';

export interface AuthSubject {
  readonly kind: 'admin' | 'browser' | 'agent' | 'federated_member';
  readonly subjectId: string;
  readonly scopes: readonly StudioScope[];
  readonly turnId?: string;
  readonly runId?: string;
}

const AGENT_DENIED_COMMANDS = new Set([
  'node.approve',
  'node.reject',
  'node.retry',
  'node.rerun',
  'work.cancel',
  'lease.land',
  'lease.release',
  'lease.sync',
  'lease.set_target_branch',
  'lease.continue_landing',
  'lease.abort_landing',
  'lease.resolve_conflict',
  'permission.decide',
  'blackboard.patch',
  'plan.land_approve',
  'plan.land_confirm_manual',
]);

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

export class AuthManager {
  private readonly tickets = new Map<string, number>();
  private readonly sessions = new Set<string>();
  private readonly memberTokens = new Map<string, string>();

  constructor(
    private readonly opts: {
      readonly channel: RuntimeChannel;
      readonly port: number;
      readonly adminToken: string;
      readonly federatedBind?: string;
      readonly turnCredentials: InMemoryTurnCredentialIssuer;
    },
  ) {}

  getCookieName(): string {
    return cookieNameFor(this.opts.channel, this.opts.port);
  }

  issueBrowserTicket(): string {
    const ticket = randomBytes(24).toString('base64url');
    this.tickets.set(ticket, Date.now() + BROWSER_TICKET_TTL_MS);
    return ticket;
  }

  redeemBrowserTicket(ticket: string): string | null {
    const exp = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!exp || exp < Date.now()) return null;
    const sid = randomBytes(24).toString('base64url');
    this.sessions.add(sid);
    return sid;
  }

  registerMemberToken(nodeId: string, token: string): void {
    this.memberTokens.set(token, nodeId);
  }

  checkHostAndOrigin(req: IncomingMessage): StudioError | null {
    const host = req.headers.host;
    if (!host) {
      return makeError('FORBIDDEN', 'Missing Host header');
    }

    if (!this.opts.federatedBind) {
      const allowedHosts = new Set([`127.0.0.1:${this.opts.port}`, `localhost:${this.opts.port}`]);
      if (!allowedHosts.has(host)) {
        return makeError('FORBIDDEN', `Host "${host}" is not allowed in local mode`);
      }
    }

    const origin = req.headers.origin;
    if (origin !== undefined) {
      const expectedLocal = new Set([
        `http://127.0.0.1:${this.opts.port}`,
        `http://localhost:${this.opts.port}`,
      ]);
      if (!this.opts.federatedBind && !expectedLocal.has(origin)) {
        return makeError('ORIGIN_REJECTED', `Origin "${origin}" rejected`);
      }
    }

    return null;
  }

  authenticate(req: IncomingMessage, urlToken?: string): AuthSubject | null {
    const auth = req.headers.authorization;
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : urlToken;
    if (bearer) {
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

    const cookies = req.headers.cookie;
    if (cookies) {
      for (const part of cookies.split(';')) {
        const [k, v] = part.trim().split('=');
        if (k === this.getCookieName() && v && this.sessions.has(v)) {
          return { kind: 'browser', subjectId: `sid:${v.slice(0, 8)}`, scopes: ['read', 'config.validate'] };
        }
      }
    }
    return null;
  }

  canAgentDispatchCommand(subject: AuthSubject, commandType: string): boolean {
    if (subject.kind !== 'agent') return true;
    return !AGENT_DENIED_COMMANDS.has(commandType);
  }

  canWriteConfig(subject: AuthSubject, kind: string): boolean {
    if (subject.kind === 'admin' || subject.kind === 'browser') return true;
    if (subject.kind === 'agent') {
      return subject.scopes.includes(`config.write:${kind}` as StudioScope);
    }
    return false;
  }
}

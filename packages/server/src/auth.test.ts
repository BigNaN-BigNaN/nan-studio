import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asRunId, asTurnId, commandTypes } from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthManager, InMemoryTurnCredentialIssuer } from './auth.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeReq(headers: Record<string, string | undefined>, remoteAddress?: string): IncomingMessage {
  return { headers, socket: { remoteAddress } } as unknown as IncomingMessage;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('AuthManager persistent browser sessions', () => {
  it('[WEB-A02] requires a direct loopback peer and a matching local browser origin', () => {
    const options = {
      channel: 'test' as const,
      port: 49000,
      adminToken: 'admin',
      turnCredentials: new InMemoryTurnCredentialIssuer(),
    };
    const auth = new AuthManager(options);
    const request = (peer: string, host = '127.0.0.1:49000') =>
      makeFakeReq({ host, referer: `http://${host}/`, 'sec-fetch-site': 'same-origin' }, peer);
    expect(auth.canStartLocalBrowserSession(request('::1', '[::1]:49000'))).toBe(true);
    expect(auth.canStartLocalBrowserSession(request('::ffff:127.0.0.1', 'localhost:49000'))).toBe(true);
    expect(auth.canStartLocalBrowserSession(request('192.0.2.1'))).toBe(false);
    expect(auth.canStartLocalBrowserSession(request('127.0.0.1', 'localhost:49001'))).toBe(false);
    expect(auth.canStartLocalBrowserSession(request('127.0.0.1', 'tunnel.example'))).toBe(false);
    const federated = new AuthManager({ ...options, federatedBind: '0.0.0.0' });
    expect(federated.canStartLocalBrowserSession(request('127.0.0.1'))).toBe(false);
  });

  it('[WEB-A04] [WEB-A05] reuses a ticket until exactly 24 hours after issue, independently of sessions', () => {
    let now = 1000;
    const auth = new AuthManager({
      channel: 'test',
      port: 49000,
      adminToken: 'admin',
      turnCredentials: new InMemoryTurnCredentialIssuer(),
      now: () => now,
    });
    const ticket = auth.issueBrowserTicket();
    const first = auth.redeemBrowserTicket(ticket)!;
    expect(first).toBeTruthy();
    now += 24 * 60 * 60 * 1000 - 1;
    const second = auth.redeemBrowserTicket(ticket)!;
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    now++;
    expect(auth.redeemBrowserTicket(ticket)).toBeNull();
    const session = (sid: string) =>
      auth.authenticate(makeFakeReq({ cookie: `${auth.getCookieName()}=${sid}` }));
    expect(session(first)?.kind).toBe('browser');
    expect(auth.revokeBrowserSession(first)).toBe(true);
    expect(session(first)).toBeNull();
    expect(session(second)?.kind).toBe('browser');
    now++;
    expect(auth.redeemBrowserTicket(ticket)).toBeNull();
  });

  it('persists hashed browser sessions across AuthManager reloads and validates cookies', () => {
    const dir = makeTempDir('nan-auth-');
    const sessionFilePath = join(dir, 'runtime', 'browser-sessions.json');
    let nowMs = 1_700_000_000_000;

    const auth1 = new AuthManager({
      channel: 'dev',
      port: 47220,
      adminToken: 'admin-token-1',
      turnCredentials: new InMemoryTurnCredentialIssuer(),
      sessionFilePath,
      sessionTtlMs: 60_000,
      now: () => nowMs,
    });

    const created = auth1.createBrowserSession();
    expect(created.maxAgeSeconds).toBe(60);
    expect(created.expiresAtMs).toBe(nowMs + 60_000);
    expect(existsSync(sessionFilePath)).toBe(true);

    // Raw session ID must never be stored in plaintext on disk
    const rawFile = readFileSync(sessionFilePath, 'utf8');
    expect(rawFile).not.toContain(created.sid);

    // Simulate server restart with a new adminToken and a fresh AuthManager instance
    const auth2 = new AuthManager({
      channel: 'dev',
      port: 47220,
      adminToken: 'admin-token-2',
      turnCredentials: new InMemoryTurnCredentialIssuer(),
      sessionFilePath,
      sessionTtlMs: 60_000,
      now: () => nowMs + 10_000,
    });

    const cookieHeader = `other=1; ${auth2.getCookieName()}=${created.sid}`;
    const subject = auth2.authenticate(makeFakeReq({ cookie: cookieHeader }));
    expect(subject?.kind).toBe('browser');
    expect(subject?.scopes).toEqual(['read', 'config.validate']);

    // Expired session is rejected and pruned from persisted file
    nowMs += 60_001;
    expect(auth2.authenticate(makeFakeReq({ cookie: cookieHeader }))).toBeNull();
    const afterExpire = JSON.parse(readFileSync(sessionFilePath, 'utf8')) as { sessions: unknown[] };
    expect(afterExpire.sessions).toHaveLength(0);
  });

  it('revokes sessions on logout and tolerates corrupt session files', () => {
    const dir = makeTempDir('nan-auth-revoke-');
    const sessionFilePath = join(dir, 'browser-sessions.json');
    writeFileSync(sessionFilePath, '{not-valid-json', 'utf8');

    const auth = new AuthManager({
      channel: 'test',
      port: 49000,
      adminToken: 'admin-tok',
      turnCredentials: new InMemoryTurnCredentialIssuer(),
      sessionFilePath,
    });

    const ticket = auth.issueBrowserTicket();
    const sid = auth.redeemBrowserTicket(ticket);
    expect(sid).toBeTruthy();
    const cookieReq = makeFakeReq({ cookie: `${auth.getCookieName()}=${sid}` });
    expect(auth.hasCookieSessionToken(cookieReq)).toBe(true);
    expect(auth.authenticate(cookieReq)?.kind).toBe('browser');

    expect(auth.revokeBrowserSession(sid!)).toBe(true);
    expect(auth.authenticate(cookieReq)).toBeNull();

    // Reloading must still keep the session revoked
    const reloaded = new AuthManager({
      channel: 'test',
      port: 49000,
      adminToken: 'admin-tok-2',
      turnCredentials: new InMemoryTurnCredentialIssuer(),
      sessionFilePath,
    });
    expect(reloaded.authenticate(cookieReq)).toBeNull();
  });

  it('caps persisted sessions to avoid unbounded growth and enforces Bearer precedence over cookie', () => {
    const dir = makeTempDir('nan-auth-cap-');
    const sessionFilePath = join(dir, 'browser-sessions.json');
    let nowMs = 1_700_000_000_000;
    const creds = new InMemoryTurnCredentialIssuer();

    const auth = new AuthManager({
      channel: 'dev',
      port: 47220,
      adminToken: 'admin-tok',
      turnCredentials: creds,
      sessionFilePath,
      now: () => nowMs,
    });

    const sids: string[] = [];
    for (let i = 0; i < 70; i++) {
      nowMs += 100;
      sids.push(auth.createBrowserSession().sid);
    }

    const persisted = JSON.parse(readFileSync(sessionFilePath, 'utf8')) as { sessions: unknown[] };
    expect(persisted.sessions).toHaveLength(64);

    // Oldest sessions evicted; newest session still valid
    expect(auth.authenticate(makeFakeReq({ cookie: `${auth.getCookieName()}=${sids[0]}` }))).toBeNull();
    expect(auth.authenticate(makeFakeReq({ cookie: `${auth.getCookieName()}=${sids[69]}` }))?.kind).toBe(
      'browser',
    );

    // Invalid Bearer must NOT fall back to a valid cookie
    expect(
      auth.authenticate(
        makeFakeReq({
          authorization: 'Bearer wrong-token',
          cookie: `${auth.getCookieName()}=${sids[69]}`,
        }),
      ),
    ).toBeNull();

    // Agent credential retains agent kind (not browser)
    const issued = creds.issue({
      turnId: asTurnId('turn_1'),
      runId: asRunId('run_1'),
      origin: { kind: 'chat' },
      scopes: ['read'],
    });
    const agent = auth.authenticate(makeFakeReq({ authorization: `Bearer ${issued['NAN_STUDIO_TOKEN']}` }));
    expect(agent?.kind).toBe('agent');
    for (const type of commandTypes) {
      const safe = ['plan.create', 'plan.update_meta', 'work.update_meta', 'run.update_meta'].includes(type);
      expect(auth.canDispatchCommand(agent!, { type } as never), type).toBe(safe);
    }
    const add = { type: 'plan.branch_add', planId: 'p', kind: 'work', title: 't' };
    expect(auth.canDispatchCommand(agent!, { ...add, draft: true } as never)).toBe(true);
    expect(auth.canDispatchCommand(agent!, { ...add, draft: false } as never)).toBe(false);

    const denied: readonly (readonly [string, string])[] = [
      ['POST', '/api/admin/shutdown'],
      ['POST', '/api/admin/restart'],
      ['POST', '/api/admin/backup'],
      ['GET', '/api/admin/diagnostics'],
      ['POST', '/api/workspaces/orphans/gc'],
      ['POST', '/api/locks/force-release'],
      ['POST', '/api/federation/commands'],
      ['GET', '/api/federation/status'],
      ['DELETE', '/api/plans/p1'],
      ['POST', '/api/route-added-later'],
    ];
    for (const [method, path] of denied) {
      expect(auth.canAccessRoute(agent!, method, path), `${method} ${path}`).toBe(false);
    }
    // The built-in prompts tell agents to use these.
    expect(auth.canAccessRoute(agent!, 'PUT', '/api/config/flows/my-flow')).toBe(true);
    expect(auth.canAccessRoute(agent!, 'POST', '/api/config/reload')).toBe(true);
    expect(auth.canAccessRoute(agent!, 'GET', '/api/config/snapshot')).toBe(true);
  });
});

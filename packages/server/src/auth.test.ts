import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asRunId, asTurnId } from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthManager, InMemoryTurnCredentialIssuer } from './auth.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeReq(headers: Record<string, string | undefined>): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('AuthManager persistent browser sessions', () => {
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
    expect(auth.redeemBrowserTicket(ticket)).toBeNull();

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
    expect(
      auth.authenticate(makeFakeReq({ authorization: `Bearer ${issued['NAN_STUDIO_TOKEN']}` }))?.kind,
    ).toBe('agent');
  });
});

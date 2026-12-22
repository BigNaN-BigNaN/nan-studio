import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { WorkspaceMcpRequest } from '@nan-studio/protocol';
import { afterEach, expect, it } from 'vitest';
import { applyCodexStatus } from './mcp-codex.js';
import { diagnose } from './mcp-native.js';
import { workspaceMcp } from './workspace-mcp.js';

const dirs: string[] = [];
function fixture(engine: WorkspaceMcpRequest['engine']) {
  const home = mkdtempSync(join(tmpdir(), 'mcp-'));
  dirs.push(home);
  const ws = join(home, 'demo');
  mkdirSync(ws);
  const call = (options: Partial<WorkspaceMcpRequest> = {}) =>
    workspaceMcp(
      ws,
      { workspaceId: 'demo', engine, action: 'read', scope: 'workspace', name: 'demo', ...options },
      home,
    );
  return { home, ws, call };
}
function file(path: string, s: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, s);
}
afterEach(() => {
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true });
});
it('[WS-M01] Codex disables inherited services without copying credentials and restores inheritance', async () => {
  const { home, call } = fixture('codex');
  const path = join(home, '.codex', 'config.toml');
  const original =
    '[mcp_servers.demo]\nurl="https://example.invalid/token"\n[mcp_servers.demo.http_headers]\nAuthorization="secret"';
  file(path, original);
  const first = await call();
  expect(JSON.stringify(first)).not.toMatch(/secret|token/);
  const off = await call({ action: 'toggle', enabled: false, revision: first.revision });
  expect(off.rows[0]?.effective.enabled).toBe(false);
  expect(readFileSync(off.workspacePath!, 'utf8')).not.toContain('secret');
  expect(readFileSync(path, 'utf8')).toBe(original);
  await expect(call({ action: 'remove', revision: first.revision })).rejects.toThrow('已变化');
  const restored = await call({ action: 'remove', revision: off.revision });
  expect(restored.rows[0]?.workspace).toBeNull();
  expect(restored.rows[0]?.effective.enabled).toBe(true);
  diagnose('codex', restored.rows, '[{"name":"demo","enabled":true,"auth_status":"oauth"}]');
  expect(restored.rows[0]).toMatchObject({ connection: '未检测', auth: '已授权' });
});
it('Codex preserves unrelated tables across edits', async () => {
  const { ws, call } = fixture('codex');
  const path = join(ws, '.codex', 'config.toml');
  file(path, '# project\nmodel="keep"\n[mcp_servers.demo]\nurl="https://example.invalid"\n[other]\nkey=1\n');
  const saved = await call({ action: 'toggle', enabled: false, revision: (await call()).revision });
  expect(saved.rows[0]?.effective.enabled).toBe(false);
  expect(readFileSync(path, 'utf8')).toContain('[other]\nkey=1');
});
it('[WS-M01] CodeBuddy collapses matching names and keeps project switches independent', async () => {
  const { call } = fixture('codebuddy');
  const u = await call({
    action: 'save',
    scope: 'user',
    endpoint: 'https://a.invalid',
    revision: (await call()).revision,
  });
  const w = await call({ action: 'save', endpoint: 'https://b.invalid', revision: u.revision });
  expect(w.rows).toHaveLength(1);
  expect(w.rows[0]?.effective.target).toBe('https://b.invalid');
  const off = await call({ action: 'toggle', enabled: false, revision: w.revision });
  expect(off.rows[0]?.user?.enabled).toBe(true);
  expect(off.rows[0]?.effective.enabled).toBe(false);
  const removed = await call({ action: 'remove', revision: off.revision });
  expect(removed.rows[0]?.effective).toEqual(removed.rows[0]?.user);
});
it('AGY accepts only explicit user changes, preserving unrelated JSON', async () => {
  const { call } = fixture('agy');
  const data = await call();
  expect(data.workspacePath).toBeNull();
  file(data.userPath, '{"other":1,"mcpServers":{"demo":{"serverUrl":"https://example.invalid"}}}');
  const { revision } = await call();
  await expect(call({ action: 'toggle', enabled: false, revision })).rejects.toThrow();
  const next = await call({ action: 'toggle', scope: 'user', enabled: false, revision });
  expect(next.rows[0]?.effective.enabled).toBe(false);
  expect(JSON.parse(readFileSync(data.userPath, 'utf8')).other).toBe(1);
});
it('[WS-M01] Cursor isolates malformed workspace files, rejects malformed user files, and never returns secrets', async () => {
  const { call, home, ws } = fixture('cursor');
  const userPath = join(home, '.cursor', 'mcp.json');
  const wsPath = join(ws, '.cursor', 'mcp.json');
  file(userPath, '{"mcpServers":{"globalDemo":{"url":"https://global.invalid"}}}');
  file(wsPath, '{bad');
  const degraded = await call();
  expect(degraded.rows.map((r) => r.name)).toEqual(['globalDemo']);
  expect(degraded.warning).toContain('工作区配置读取失败');
  await expect(
    call({
      action: 'save',
      scope: 'workspace',
      endpoint: 'https://example.invalid',
      revision: degraded.revision,
    }),
  ).rejects.toThrow('配置解析失败');
  const userSaved = await call({
    action: 'save',
    scope: 'user',
    name: 'userAdded',
    endpoint: 'https://user-added.invalid',
    revision: degraded.revision,
  });
  expect(userSaved.rows.map((r) => r.name)).toEqual(['globalDemo', 'userAdded']);

  file(wsPath, '{"mcpServers":{"demo":{"command":"secret","env":{"KEY":"secret"}}}}');
  expect(JSON.stringify(await call())).not.toContain('secret');

  file(userPath, '{bad');
  await expect(call()).rejects.toThrow('配置解析失败');
});

it('[WS-M01] reads and writes MCP configs through Windows Junction / directory links and preserves user rows on broken workspace links', async () => {
  const { call, home, ws } = fixture('cursor');
  file(join(home, '.cursor', 'mcp.json'), '{"mcpServers":{"userDemo":{"url":"https://user.invalid"}}}');
  const shared = join(home, 'shared-cursor');
  file(join(shared, 'mcp.json'), '{"mcpServers":{"wsDemo":{"url":"https://ws.invalid"}}}');
  symlinkSync(shared, join(ws, '.cursor'), process.platform === 'win32' ? 'junction' : 'dir');

  const loaded = await call();
  expect(loaded.rows.map((r) => r.name)).toEqual(['userDemo', 'wsDemo']);

  const saved = await call({
    action: 'save',
    scope: 'workspace',
    name: 'wsAdded',
    endpoint: 'https://added.invalid',
    revision: loaded.revision,
  });
  expect(saved.rows.map((r) => r.name)).toEqual(['userDemo', 'wsDemo', 'wsAdded']);
  expect(JSON.parse(readFileSync(join(shared, 'mcp.json'), 'utf8')).mcpServers.wsAdded.url).toBe(
    'https://added.invalid/',
  );

  // Dangling junction on workspace config directory must not wipe out user-level rows
  rmSync(shared, { recursive: true, force: true });
  const dangling = await call();
  expect(dangling.rows.map((r) => r.name)).toEqual(['userDemo']);
  expect(dangling.warning).toContain('工作区配置读取失败');
});

it('[WS-M01] CodeBuddy supports ~/.codebuddy/mcp.json, legacy .mcp.json, and workspace .codebuddy/mcp.json', async () => {
  const synced = fixture('codebuddy');
  file(join(synced.home, '.codebuddy', 'mcp.json'), '{"mcpServers":{"u1":{"url":"https://u1.invalid"}}}');
  file(join(synced.ws, '.codebuddy', 'mcp.json'), '{"mcpServers":{"w1":{"url":"https://w1.invalid"}}}');
  const syncedRes = await synced.call();
  expect(syncedRes.userPath).toBe(join(synced.home, '.codebuddy', 'mcp.json'));
  expect(syncedRes.workspacePath).toBe(join(synced.ws, '.codebuddy', 'mcp.json'));
  expect(syncedRes.rows.map((r) => r.name)).toEqual(['u1', 'w1']);

  const legacy = fixture('codebuddy');
  file(join(legacy.home, '.codebuddy', '.mcp.json'), '{"mcpServers":{"u2":{"url":"https://u2.invalid"}}}');
  file(join(legacy.ws, '.mcp.json'), '{bad');
  const legacyRes = await legacy.call();
  expect(legacyRes.userPath).toBe(join(legacy.home, '.codebuddy', '.mcp.json'));
  expect(legacyRes.workspacePath).toBe(join(legacy.ws, '.mcp.json'));
  expect(legacyRes.rows.map((r) => r.name)).toEqual(['u2']);
  expect(legacyRes.warning).toContain('工作区配置读取失败');
});

it('parses native readiness, approval and health without exposing raw commands', async () => {
  const { call, ws } = fixture('cursor');
  file(join(ws, '.cursor', 'mcp.json'), '{"mcpServers":{"demo":{"command":"node"}}}');
  const { rows } = await call();
  diagnose('cursor', rows, 'demo: ready');
  expect(rows[0]?.connection).toBe('已连接');
  diagnose('codebuddy', rows, 'demo: Needs approval');
  expect(rows[0]?.connection).toBe('待批准');
  diagnose('codebuddy', rows, 'demo: https://example.invalid/secret - ✓ Connected');
  expect(rows[0]?.connection).toBe('已连接');
  expect(JSON.stringify(rows)).not.toContain('secret');
});

it('uses Codex handshake and only returns tool names', async () => {
  const { call, ws } = fixture('codex');
  file(join(ws, '.codex', 'config.toml'), '[mcp_servers.demo]\ncommand="node"');
  const { rows } = await call();
  applyCodexStatus(rows, [
    { name: 'demo', authStatus: 'oAuth', serverInfo: {}, tools: { read: { description: 'secret' } } },
  ]);
  expect(rows[0]).toMatchObject({ auth: '已授权', connection: '已连接', tools: ['read'] });
  expect(JSON.stringify(rows)).not.toContain('secret');
});

it('[WS-M04] treats a Codex authentication challenge as pending without exposing the raw error', async () => {
  const { call, ws } = fixture('codex');
  file(join(ws, '.codex', 'config.toml'), '[mcp_servers.demo]\nurl="https://example.invalid"');
  const { rows } = await call();
  applyCodexStatus(rows, [
    { name: 'demo', authStatus: 'unsupported', toolsError: 'HTTP 401 Unauthorized secret' },
  ]);
  expect(rows[0]).toMatchObject({ connection: '待认证', auth: '待认证' });
  expect(JSON.stringify(rows)).not.toContain('secret');
});
it('rejects login for local commands and disabled services', async () => {
  const { call, ws } = fixture('codex');
  file(join(ws, '.codex', 'config.toml'), '[mcp_servers.demo]\ncommand="node"');
  const { revision } = await call();
  await expect(call({ action: 'login', revision })).rejects.toThrow('不支持');
  file(join(ws, '.codex', 'config.toml'), '[mcp_servers.demo]\nurl="https://example.invalid"\nenabled=false');
  await expect(call({ action: 'login', revision: (await call()).revision })).rejects.toThrow('不支持');
});

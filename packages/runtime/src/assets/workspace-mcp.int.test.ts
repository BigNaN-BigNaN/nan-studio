import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
it('Cursor rejects malformed files and never returns secrets', async () => {
  const { call, ws } = fixture('cursor');
  const path = join(ws, '.cursor', 'mcp.json');
  file(path, '{bad');
  await expect(call()).rejects.toThrow();
  file(path, '{"mcpServers":{"demo":{"command":"secret","env":{"KEY":"secret"}}}}');
  expect(JSON.stringify(await call())).not.toContain('secret');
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

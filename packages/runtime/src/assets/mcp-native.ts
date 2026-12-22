import type { ExternalCliEngineId, WorkspaceMcpRow } from '@nan-studio/protocol';
import { spawn } from 'cross-spawn';
import { fail } from './mcp-files.js';

export function runMcp(bin: string, cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['mcp', ...args], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: args[0] === 'login' ? 120000 : 18000,
      env: { ...process.env, NO_COLOR: '1' },
    });
    let out = '';
    child.stdout.on('data', (chunk) => {
      if (args[0] === 'login') return;
      out += chunk;
      if (out.length > 1048576) child.kill();
    });
    child.on('error', () => reject(new Error()));
    child.on('close', (code) => (code === 0 && out.length <= 1048576 ? resolve(out) : reject(new Error())));
  });
}
export function diagnose(engine: ExternalCliEngineId, rows: WorkspaceMcpRow[], output: string) {
  if (engine === 'codex') {
    const servers = JSON.parse(output) as { name: string; enabled: boolean; auth_status: string }[];
    for (const row of rows) {
      const info = servers.find((item) => item.name === row.name);
      if (!info || info.enabled !== row.effective.enabled) {
        row.connection = '与 CLI 不一致';
        continue;
      }
      if (!info.enabled) continue;
      if (info.auth_status === 'oauth') row.auth = '已授权';
      if (info.auth_status === 'bearer_token') row.auth = '已配置令牌';
      if (info.auth_status === 'not_logged_in') row.auth = '待认证';
    }
    return;
  }
  for (const row of rows) {
    const line = output.split(/\r?\n/).find((x) => x.trim().split(/[:\s]/)[0] === row.name);
    if (!line) continue;
    const suffix = line.trim().slice(row.name.length).replace(/^:\s*/, '');
    const state =
      engine === 'agy' ? (suffix.trim().split(/\s+/)[1] ?? '') : (suffix.split(' - ').at(-1) ?? '');
    if (/needs approval/i.test(state)) {
      row.connection = '待批准';
      continue;
    }
    if (!row.effective.enabled && !/disabled/i.test(state)) {
      row.connection = '与 CLI 不一致';
      continue;
    }
    if (/disabled/i.test(state)) row.connection = '已关闭';
    else if (
      /needs? auth|auth(?:entication)? required|not authenticated|unauthenticated|requires? (?:login|auth)|not logged in/i.test(
        state,
      )
    ) {
      row.auth = '待认证';
      row.connection = '待认证';
    } else if (/failed|disconnected|error/i.test(state)) row.connection = '连接失败';
    else if (/\b(connected|ready)\b/i.test(state)) row.connection = '已连接';
    if (/\bauthenticated\b/i.test(state) && row.auth !== '待认证') row.auth = '已认证';
  }
}
export function serviceName(name: string) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(name) || Object.hasOwn(Object.prototype, name))
    fail('服务名仅支持字母、数字、点、下划线和短横线，首字符不能为点或短横线');
  return name;
}

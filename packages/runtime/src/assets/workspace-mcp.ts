import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { WorkspaceMcpRequest, WorkspaceMcpResult, WorkspaceMcpRow } from '@nan-studio/protocol';
import which from 'which';
import { applyCodexStatus, codexStatus } from './mcp-codex.js';
import { commit, type Dict, decode, dict, fail, get, patchJson, patchToml, raw } from './mcp-files.js';
import { diagnose, runMcp, serviceName } from './mcp-native.js';

function hasEntry(path: string): boolean {
  return existsSync(path) || !!lstatSync(path, { throwIfNoEntry: false });
}
function pickPath(candidates: readonly [string, ...string[]]): string {
  return candidates.find(hasEntry) ?? candidates[0];
}
function errorMessage(err: unknown): string {
  return err instanceof Error && err.name === 'McpError' ? err.message : '配置解析失败，请检查原文件';
}

function names(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) fail('禁用列表格式异常');
  return value;
}
function summary(entry: Dict, off: boolean) {
  const address = entry['url'] ?? entry['serverUrl'];
  let target = entry['command'] ? '本地进程' : '继承设置';
  if (typeof address === 'string') {
    try {
      target = new URL(address).origin;
    } catch {
      target = '远程服务';
    }
  }
  return { target, enabled: !off && entry['enabled'] !== false && entry['disabled'] !== true };
}
export async function workspaceMcp(
  ws: string,
  q: WorkspaceMcpRequest,
  home = homedir(),
): Promise<WorkspaceMcpResult> {
  const { engine, scope, action, name } = q;
  const codex = engine === 'codex',
    cursor = engine === 'cursor',
    buddy = engine === 'codebuddy',
    agy = engine === 'agy';
  const userPath = codex
    ? join((home === homedir() && process.env['CODEX_HOME']) || join(home, '.codex'), 'config.toml')
    : buddy
      ? pickPath([join(home, '.codebuddy', 'mcp.json'), join(home, '.codebuddy', '.mcp.json')])
      : cursor
        ? join(home, '.cursor', 'mcp.json')
        : join(home, '.gemini', 'config', 'mcp_config.json');
  const workspacePath = agy
    ? null
    : codex
      ? join(ws, '.codex', 'config.toml')
      : buddy
        ? pickPath([
            join(ws, '.mcp.json'),
            join(ws, '.codebuddy', 'mcp.json'),
            join(ws, '.codebuddy', '.mcp.json'),
          ])
        : join(ws, '.cursor', 'mcp.json');
  const u = raw(userPath);
  const user = decode(u, codex);
  const key = codex ? 'mcp_servers' : 'mcpServers';
  const users = dict(user[key]);
  const userOff = names(user['disabledMcpServers']);

  let w = '';
  let projects: Dict = {};
  let projectOff: string[] = [];
  let workspaceConfigError = '';
  if (workspacePath) {
    try {
      w = raw(workspacePath);
      const project = decode(w, codex);
      projects = dict(project[key]);
      projectOff = names(project['disabledMcpServers']);
    } catch (err) {
      w = '';
      projects = {};
      projectOff = [];
      workspaceConfigError = errorMessage(err);
    }
  }

  let extra = '';
  let cursorOff: string[] = [];
  let privateMap: Dict = {};
  let localOff: string[] = [];
  let extraError = '';
  if (cursor || buddy) {
    try {
      extra = cursor
        ? raw(
            join(
              home,
              '.cursor',
              'projects',
              resolve(ws).replace(/[:]/g, '').replace(/[\\/]/g, '-'),
              'mcp-disabled.json',
            ),
          )
        : raw(join(home, '.codebuddy.json'));
      cursorOff = cursor && extra.trim() ? names(JSON.parse(extra)) : [];
      const locals = buddy ? dict(decode(extra)['projects']) : {};
      const localKey = Object.keys(locals).find((k) =>
        process.platform === 'win32' ? k.toLowerCase() === resolve(ws).toLowerCase() : k === resolve(ws),
      );
      const local = localKey ? dict(locals[localKey]) : {};
      privateMap = dict(local['mcpServers']);
      localOff = names(local['disabledMcpServers']);
    } catch (err) {
      extra = '';
      cursorOff = [];
      privateMap = {};
      localOff = [];
      extraError = errorMessage(err);
    }
  }
  const revision = createHash('sha256')
    .update(JSON.stringify([ws, engine, u, w, extra, workspaceConfigError, extraError]))
    .digest('hex');
  const bin = which.sync(cursor ? 'cursor-agent' : engine, { nothrow: true });
  const rows: WorkspaceMcpRow[] = [];
  for (const id of new Set([...Object.keys(users), ...Object.keys(projects), ...Object.keys(privateMap)])) {
    const a = get(users, id),
      b = get(projects, id),
      c = get(privateMap, id);
    const inherited = summary(dict(a), userOff.includes(id));
    const own = summary(dict(b), projectOff.includes(id));
    const effective = c
      ? summary(dict(c), localOff.includes(id))
      : b
        ? codex
          ? summary({ ...dict(a), ...dict(b) }, false)
          : own
        : { ...inherited };
    if (cursorOff.includes(id) || projectOff.includes(id) || localOff.includes(id)) effective.enabled = false;
    rows.push({
      name: id,
      user: a ? inherited : null,
      workspace: b ? own : null,
      effective,
      connection: effective.enabled ? '未检测' : '已关闭',
      auth: '未知',
      tools: [],
      local: !!c,
      blocked: cursorOff.includes(id) || localOff.includes(id) || projectOff.includes(id),
    });
  }
  const baseWarning = codex
    ? '仅受信任项目加载工作区配置。检测时由 Codex 查询授权与服务工具。'
    : agy
      ? '仅管理用户配置，修改会影响所有工作区。'
      : buddy
        ? '项目私有配置优先。开关对应配置中的禁用列表，CLI 健康检查可能仍连接禁用项。'
        : '项目授权和禁用由 Cursor 管理，启用会同时批准服务。';
  const readErrors = [workspaceConfigError, extraError].filter(Boolean);
  let warning = readErrors.length
    ? `工作区配置读取失败（${readErrors.join('；')}），已保留用户级配置。${baseWarning}`
    : baseWarning;
  const result = () => ({ rows, userPath, workspacePath, installed: !!bin, revision, warning });
  if (action === 'read') return result();
  if (q.revision !== revision) fail('配置已变化，请刷新后重试');
  if (action === 'login') {
    const row = rows.find((item) => item.name === name);
    if (!bin || (!codex && !cursor) || !row?.effective.enabled || row.effective.target === '本地进程')
      fail('该服务不支持原生浏览器认证');
    try {
      await runMcp(bin, ws, ['login', serviceName(name)]);
    } catch {
      fail('认证未完成或超时。可在服务详情复制登录命令，在工作区终端重试。');
    }
    const current = await workspaceMcp(ws, { ...q, action: 'read' }, home);
    return workspaceMcp(ws, { ...q, action: 'check', revision: current.revision }, home);
  }
  if (action === 'check' || action === 'tools') {
    if (!bin) fail('未找到 CLI 可执行文件');
    try {
      if (action === 'check' && name) {
        const row = rows.find((r) => r.name === name);
        if (!row?.effective.enabled || (!codex && !cursor)) fail('无法单独检测该服务');
        const id = serviceName(name);
        if (codex) {
          applyCodexStatus([row], await codexStatus(bin, ws, id));
        } else {
          const out = await runMcp(bin, ws, ['list-tools', id]);
          row.tools = cursorToolNames(out);
          if (row.tools.length || out.includes('Tools for ' + id + ' (0)')) row.connection = '已连接';
        }
      } else if (action === 'check' && codex) {
        try {
          applyCodexStatus(rows, await codexStatus(bin, ws));
        } catch {
          diagnose(engine, rows, await runMcp(bin, ws, ['list', '--json']));
          warning = '原生连接检测不可用，当前仅显示 CLI 授权记录。';
        }
      } else if (action === 'check') diagnose(engine, rows, await runMcp(bin, ws, ['list']));
      else {
        const row = rows.find((x) => x.name === name);
        if (!cursor || !row?.effective.enabled) fail('无法查询工具');
        const out = await runMcp(bin, ws, ['list-tools', serviceName(name)]);
        row.tools = cursorToolNames(out);
        if (row.tools.length) row.connection = '已连接';
        else warning = 'CLI 未返回可识别的工具列表';
      }
    } catch {
      fail('CLI 检测失败或超时，请在该目录中检查 CLI 登录与项目信任状态');
    }
    return result();
  }
  serviceName(name);
  const global = scope === 'user';
  const path = global ? userPath : workspacePath;
  if (!path || (!global && resolve(path).toLowerCase() === resolve(userPath).toLowerCase()))
    fail('当前目录无法独立写入工作区配置');
  if (!global && workspaceConfigError) fail(workspaceConfigError);
  const source = global ? u : w;
  const map = global ? users : projects;
  const existing = get(map, name);
  const row = rows.find((x) => x.name === name);
  if (!global && row?.local) fail('请在 CodeBuddy 中管理项目私有配置');
  let entry: Dict | undefined = { ...dict(existing) };
  let next: string;
  if (action === 'toggle') {
    if (!row || q.enabled === undefined || (!existing && (global || buddy))) fail('此作用域不支持独立启停');
    if (cursor) {
      if (global || !bin) fail('请使用已安装的 Cursor 在工作区中切换');
      await runMcp(bin, ws, [q.enabled ? 'enable' : 'disable', name]);
      return workspaceMcp(ws, { ...q, action: 'read' }, home);
    }
    if (buddy) {
      const list = new Set(global ? userOff : projectOff);
      if (q.enabled) list.delete(name);
      else list.add(name);
      next = patchJson(source, ['disabledMcpServers'], [...list]);
    } else {
      if (codex) entry['enabled'] = q.enabled;
      else entry['disabled'] = !q.enabled;
      next = codex ? patchToml(source, name, entry) : patchJson(source, [key, name, 'disabled'], !q.enabled);
    }
  } else {
    if (action === 'remove') {
      if (!existing) fail('该层没有可删除的服务');
      entry = undefined;
    } else {
      const url = new URL(q.endpoint ?? '');
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        fail('仅支持不含凭据、查询参数及片段的 HTTP 地址');
      if (entry['command'] || (!global && codex && dict(get(users, name))['command']))
        fail('本地进程请在原配置中编辑');
      if (
        (existing &&
          Object.keys(entry).some(
            (k) => !['enabled', 'disabled', 'type', 'url', 'serverUrl', 'print'].includes(k),
          )) ||
        (!global &&
          codex &&
          get(users, name) &&
          Object.keys(dict(get(users, name))).some((k) => !['enabled', 'url'].includes(k)))
      )
        fail('含自定义参数或凭据的服务请在原配置中修改，避免跨地址复用认证信息');
      entry[agy ? 'serverUrl' : 'url'] = url.href;
      if (buddy) entry['type'] = 'http';
    }
    next = codex ? patchToml(source, name, entry) : patchJson(source, [key, name], entry);
    if (buddy && !entry && (global ? userOff : projectOff).includes(name))
      next = patchJson(
        next,
        ['disabledMcpServers'],
        (global ? userOff : projectOff).filter((x) => x !== name),
      );
  }
  decode(next, codex);
  commit(path, source, next);
  return workspaceMcp(ws, { ...q, action: 'read' }, home);
}

function cursorToolNames(out: string) {
  return out.split(/\r?\n/).flatMap((line) => line.match(/^\s*(?:[-•]\s*)?([\w.-]+)\s*\(/)?.[1] ?? []);
}

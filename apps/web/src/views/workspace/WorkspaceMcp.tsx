import type {
  ExternalCliEngineId,
  WorkspaceMcpRequest,
  WorkspaceMcpResult,
  WorkspaceMcpRow,
} from '@nan-studio/protocol';
import { useEffect, useRef, useState } from 'react';
import { ModelBadge } from '../../components/engines/ModelBadge.js';
import { useInteraction } from '../../interaction/InteractionContext.js';
import { useStudio } from '../../studio/StudioContext.js';

const loginTasks = new Map<
  string,
  { name: string; promise: ReturnType<import('@nan-studio/client').RemoteStudioClient['workspaceMcp']> }
>();
const refreshAfterMs = 5 * 60 * 1000;
const engines = { codex: 'Codex', cursor: 'Cursor', codebuddy: 'CodeBuddy', agy: 'AGY' };
const layers = { effective: '生效配置', workspace: '工作区配置', user: '用户配置' };
type Props = {
  workspaceId: string;
  onSummary: (text: string, problems: number, engine: ExternalCliEngineId) => void;
};
export function WorkspaceMcp(props: Props) {
  const key = `ns.workspace.mcp.${props.workspaceId}`;
  const [switched, setSwitched] = useState(false);
  const [engine, select] = useState<ExternalCliEngineId>(() => {
    const saved = localStorage.getItem(key);
    return saved && Object.hasOwn(engines, saved) ? (saved as ExternalCliEngineId) : 'codex';
  });
  return (
    <div className="col ws-mcp">
      <div className="ws-segment">
        {(Object.keys(engines) as ExternalCliEngineId[]).map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={engine === id}
            onClick={() => {
              localStorage.setItem(key, id);
              if (id !== engine) setSwitched(true);
              select(id);
            }}
          >
            <ModelBadge engine={id} compact />
          </button>
        ))}
      </div>
      <EnginePanel switched={switched} key={engine} {...props} engine={engine} />
    </div>
  );
}
function needsLogin(r: WorkspaceMcpRow) {
  return r.effective.enabled && (r.auth === '待认证' || r.connection === '待认证');
}
type Snapshot = {
  revision: string;
  time: number;
  rows: Pick<WorkspaceMcpRow, 'name' | 'connection' | 'auth' | 'tools'>[];
};
function saveSnapshot(key: string, next: WorkspaceMcpResult, time: number) {
  try {
    const snapshot: Snapshot = {
      revision: next.revision,
      time,
      rows: next.rows.map(({ name, connection, auth, tools }) => ({ name, connection, auth, tools })),
    };
    localStorage.setItem(key, JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
}
function restore(key: string, next: WorkspaceMcpResult, skip?: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Snapshot | null;
    if (!saved || saved.revision !== next.revision || !Number.isFinite(saved.time)) return;
    const statuses = new Map(saved.rows.map((row) => [row.name, row]));
    next.rows = next.rows.map((row) => {
      if (row.name === skip) return row;
      const last = statuses.get(row.name);
      return last &&
        row.effective.enabled &&
        typeof last.connection === 'string' &&
        typeof last.auth === 'string' &&
        Array.isArray(last.tools) &&
        last.tools.every((t) => typeof t === 'string')
        ? { ...row, auth: last.auth, connection: last.connection, tools: last.tools }
        : row;
    });
    return saved.time;
  } catch {
    return;
  }
}
function source(r: WorkspaceMcpRow) {
  if (r.local) return '项目私有';
  if (r.blocked && !r.workspace) return '项目禁用';
  if (!r.workspace) return '用户继承';
  return r.user ? (r.effective.enabled ? '工作区覆盖' : '工作区禁用') : '工作区';
}
function EnginePanel({
  workspaceId,
  engine,
  onSummary,
  switched,
}: Props & { engine: ExternalCliEngineId; switched: boolean }) {
  const { client } = useStudio();
  const { copyToClipboard } = useInteraction();
  const [data, setData] = useState<WorkspaceMcpResult>();
  const [layer, setLayer] = useState<keyof typeof layers>('effective');
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState('');
  const [draft, setDraft] = useState<{ name: string; endpoint: string; edit: boolean }>();
  const [pending, setPending] = useState<WorkspaceMcpRequest['action']>();
  const busy = !!pending && pending !== 'check';
  const [loginName, setLoginName] = useState('');
  const key = JSON.stringify(['ns.workspace.mcp.status', workspaceId, engine]);
  const [notice, setNotice] = useState('');
  const [checked, setChecked] = useState('');
  const sequence = useRef(0);
  const scope = layer === 'user' ? 'user' : 'workspace';
  const user = scope === 'user';
  async function run(
    action: WorkspaceMcpRequest['action'],
    name = '',
    enabled?: boolean,
    revision = data?.revision,
    auto = false,
  ) {
    const ticket = ++sequence.current;
    setPending(action);
    if (action === 'login') setLoginName(name);
    setNotice('');
    const request = () =>
      client.workspaceMcp({
        workspaceId,
        engine,
        action,
        scope,
        name,
        enabled,
        revision,
        endpoint: draft?.endpoint,
      });
    let task = action === 'login' ? loginTasks.get(key) : undefined;
    if (action === 'login' && !task) {
      const promise = request()
        .then((result) => {
          if (result.ok) {
            const next = result.value;
            const time = restore(key, next, name);
            if (time) saveSnapshot(key, next, time);
          }
          return result;
        })
        .finally(() => loginTasks.delete(key));
      task = { name, promise };
      loginTasks.set(key, task);
    }
    const result = await (task?.promise ?? request());
    if (ticket !== sequence.current) return;
    setPending(undefined);
    setLoginName('');
    if (!result.ok) {
      if (action === 'read') setData(undefined);
      setNotice(result.error.message);
      return;
    }
    const next = result.value;
    if (action === 'tools' && data)
      next.rows = next.rows.map((row) =>
        row.name === name ? row : (data.rows.find((prev) => prev.name === row.name) ?? row),
      );

    let time: number | undefined;
    if (action === 'check') {
      time = Date.now();
      if (!saveSnapshot(key, next, time)) setNotice('当前浏览器无法保存检测结果。');
    } else if (action === 'login') {
      time = restore(key, next, name);
      if (data?.revision === next.revision)
        next.rows = next.rows.map((row) =>
          row.name === name ? row : (data.rows.find((prev) => prev.name === row.name) ?? row),
        );
    } else if (action !== 'tools') time = restore(key, next);
    if (action !== 'tools')
      setChecked(
        time
          ? '上次检测 ' +
              new Date(time).toLocaleString('zh-CN', {
                month: 'numeric',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              })
          : '',
      );
    setData(next);
    const active = next.rows.filter((row) => row.effective.enabled).length;
    const count = next.rows.filter(
      (row) => needsLogin(row) || ['与 CLI 不一致', '连接失败', '待批准'].includes(row.connection),
    ).length;
    onSummary(`${active} 个启用${count ? ` · ${count} 个需处理` : ''}`, count, engine);
    const inFlight = loginTasks.get(key);
    if (auto && inFlight) void run('login', inFlight.name, undefined, next.revision);
    else if (auto && next.installed && active && (switched || !time || Date.now() - time >= refreshAfterMs))
      void run('check', '', undefined, next.revision);
    if (['toggle', 'save', 'remove'].includes(action)) {
      setDraft(undefined);
      setDetail('');
      setNotice('配置已更新，已有会话可能需要重启。');
    }
  }
  // The panel remounts when either workspace or CLI changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per keyed panel
  useEffect(() => {
    void run('read', '', undefined, undefined, true);
    return () => {
      sequence.current++;
    };
  }, []);
  const rows = data?.rows ?? [];
  const selected = rows.find((r) => r.name === detail);
  const path = user ? data?.userPath : data?.workspacePath;
  function confirmChange(label: string) {
    return window.confirm(`${label}？\n${path}${user ? '\n将影响所有继承此配置的工作区。' : ''}`);
  }
  return (
    <>
      <div className="ws-between">
        <div className="ws-tabs">
          {(Object.keys(layers) as (keyof typeof layers)[]).map((k) => (
            <button
              type="button"
              key={k}
              disabled={k === 'workspace' && data?.workspacePath === null}
              aria-pressed={k === layer}
              onClick={() => {
                setLayer(k);
                setSearch('');
                setNotice('');
              }}
            >
              {layers[k]} · {rows.filter((r) => r[k]).length}
            </button>
          ))}
        </div>
        <button type="button" disabled={busy} onClick={() => void run('read')}>
          刷新配置
        </button>
      </div>
      {loginName && <span role="status">请在本机浏览器完成 {loginName} 的授权，完成后仅复检该服务。</span>}
      {notice && (
        <div role="status" className="notice-banner">
          {notice}
        </div>
      )}
      {data && (
        <>
          <div className="muted">
            {!data.installed && '未找到 CLI，无法检测。'}
            {user ? '修改将影响所有继承此配置的工作区。' : data.warning}
          </div>
          {layer !== 'effective' && <small className="mono muted">{path}</small>}
          <div className="ws-between">
            <input
              type="search"
              placeholder="搜索 MCP 服务"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="row">
              {layer === 'effective' && (
                <>
                  <small className="muted" aria-live="polite">
                    {checked}
                    {pending === 'check' ? ' · 检测中…' : ''}
                  </small>
                  <button
                    type="button"
                    disabled={!!pending || !data.installed}
                    onClick={() => void run('check')}
                  >
                    重新检测
                  </button>
                </>
              )}
              {!path && (
                <button type="button" onClick={() => setLayer('user')}>
                  前往用户配置
                </button>
              )}
              {path && (
                <button
                  type="button"
                  disabled={busy}
                  className="primary"
                  onClick={() => setDraft({ name: '', endpoint: '', edit: false })}
                >
                  ＋ 添加 MCP
                </button>
              )}
            </div>
          </div>
          <div className="ws-table">
            <div className="ws-line muted">
              <span>服务名称</span>
              <span>生效来源</span>
              <span>状态</span>
              <span>启用</span>
            </div>
            {rows
              .filter((r) => r[layer] && r.name.toLowerCase().includes(search.toLowerCase()))
              .map((r) => {
                const item = r[layer] ?? r.effective;
                const canToggle =
                  !!path &&
                  !(!user && r.local) &&
                  !(engine === 'cursor' && (user || !data.installed)) &&
                  !(engine === 'codebuddy' && !r[scope]);
                return (
                  <div className="ws-line" key={r.name}>
                    <button type="button" className="ws-name" onClick={() => setDetail(r.name)}>
                      <strong>
                        <i
                          aria-hidden="true"
                          className="ws-dot"
                          data-state={
                            layer !== 'effective'
                              ? 'idle'
                              : needsLogin(r)
                                ? 'auth'
                                : r.connection === '已连接'
                                  ? 'ok'
                                  : 'idle'
                          }
                        />
                        {r.name} ›
                      </strong>
                      <small className="muted">{item.target}</small>
                    </button>
                    <span>{source(r)}</span>

                    {layer === 'effective' && needsLogin(r) ? (
                      <button
                        type="button"
                        className="ws-login"
                        disabled={busy || !data.installed}
                        onClick={() => {
                          if (engine === 'codex' || engine === 'cursor') void run('login', r.name);
                          else setDetail(r.name);
                        }}
                      >
                        {loginName === r.name ? '认证中…' : '去认证'}
                      </button>
                    ) : (
                      <span title={layer === 'effective' ? r.auth : undefined}>
                        {layer !== 'effective'
                          ? item.enabled
                            ? '已启用'
                            : '已关闭'
                          : r.connection === '未检测' && r.auth !== '未知'
                            ? r.auth
                            : r.connection}
                      </span>
                    )}
                    <button
                      type="button"
                      role="switch"
                      aria-label={r.name}
                      aria-checked={item.enabled}
                      className="ws-switch"
                      title={canToggle ? '切换启用状态' : '当前层不能独立启停，请在原配置层或 CLI 中管理'}
                      disabled={busy || !canToggle}
                      onClick={() => {
                        if (
                          (!user && engine !== 'cursor') ||
                          confirmChange((item.enabled ? '关闭 ' : '启用 ') + r.name)
                        )
                          void run('toggle', r.name, !item.enabled);
                      }}
                    />
                  </div>
                );
              })}
          </div>
          {!rows.some((r) => r[layer] && r.name.toLowerCase().includes(search.toLowerCase())) && (
            <div className="empty-state-box">没有匹配的 MCP 服务</div>
          )}
          {layer !== 'effective' && <small className="muted">连接和认证结果请在「生效配置」查看。</small>}
          {selected && (
            <div className="modal-backdrop ws-drawer">
              <button
                type="button"
                aria-label="关闭详情"
                className="modal-scrim-btn"
                onClick={() => setDetail('')}
              />
              <section className="card col" role="dialog" aria-label="服务详情">
                <div className="ws-between">
                  <strong>{selected.name}</strong>
                  <button type="button" onClick={() => setDetail('')}>
                    关闭
                  </button>
                </div>
                <span>
                  {source(selected)} · {selected.connection} ·{' '}
                  {selected.auth === '未知' ? '认证未知' : selected.auth}
                </span>
                {(['workspace', 'user'] as const).map((k) => (
                  <div key={k} className="card-subtle col">
                    <strong>{layers[k]}</strong>
                    <small className="mono muted">{k === 'user' ? data.userPath : data.workspacePath}</small>
                    {selected[k] ? (
                      <span>
                        {selected[k].target} · {selected[k].enabled ? '启用' : '禁用'}
                      </span>
                    ) : (
                      '未配置'
                    )}
                  </div>
                ))}
                {selected.effective.target !== '本地进程' &&
                  ['cursor', 'codex'].includes(engine) &&
                  /^[\w][\w.-]*$/.test(selected.name) && (
                    <div className="col">
                      在工作区终端授权或重新认证
                      <code>
                        {engine === 'cursor' ? 'cursor-agent' : 'codex'} mcp login {selected.name}
                      </code>
                      <button
                        type="button"
                        onClick={() =>
                          void copyToClipboard(
                            `${engine === 'cursor' ? 'cursor-agent' : 'codex'} mcp login ${selected.name}`,
                            '已复制认证命令',
                          )
                        }
                      >
                        复制认证命令
                      </button>
                    </div>
                  )}
                {needsLogin(selected) && engine !== 'codex' && engine !== 'cursor' && (
                  <p>
                    请在 <ModelBadge engine={engine} compact /> 的 MCP 管理中为 {selected.name}{' '}
                    完成认证，再点击「重新检测」。
                  </p>
                )}
                {engine === 'codex' && selected.connection === '已连接' && (
                  <div className="col">
                    <strong>可用工具 · {selected.tools.length}</strong>
                    {selected.tools.map((tool) => (
                      <code key={tool}>{tool}</code>
                    ))}
                  </div>
                )}
                {engine === 'cursor' && (
                  <>
                    <button
                      type="button"
                      disabled={busy || !data.installed || !selected.effective.enabled}
                      onClick={() => {
                        if (window.confirm('使用 Cursor 连接此服务并读取工具？仅在信任此服务时继续。'))
                          void run('tools', selected.name);
                      }}
                    >
                      查看可用工具
                    </button>
                    {selected.tools.map((t) => (
                      <code key={t}>{t}</code>
                    ))}
                  </>
                )}
                {path && (!selected.local || user) && (
                  <>
                    {selected.effective.target !== '本地进程' && (
                      <button
                        type="button"
                        onClick={() => {
                          setDraft({ name: selected.name, endpoint: '', edit: true });
                          setDetail('');
                        }}
                      >
                        {selected[scope] ? '修改服务地址' : '创建工作区覆盖'}
                      </button>
                    )}
                    {selected[scope] && (
                      <button
                        type="button"
                        disabled={busy}
                        className="danger"
                        onClick={() => {
                          if (confirmChange(`移除 ${selected.name} 的${layers[scope]}`))
                            void run('remove', selected.name);
                        }}
                      >
                        {!user && selected.user ? '恢复继承' : '删除此层配置'}
                      </button>
                    )}
                  </>
                )}
                {notice && <span role="status">{notice}</span>}
              </section>
            </div>
          )}
          {draft && (
            <div className="modal-backdrop">
              <section role="dialog" aria-label="配置远程服务" className="card col ws-add">
                <strong>
                  {draft.edit ? '修改' : '添加'}远程 MCP · {layers[scope]}
                </strong>
                <input
                  placeholder="服务名称"
                  disabled={draft.edit}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
                <input
                  placeholder="https://example.com/mcp"
                  value={draft.endpoint}
                  onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
                />
                <small className="muted">
                  仅支持不含凭据的 HTTP 地址。本地命令及带凭据服务请在 CLI 中配置。
                </small>
                <span>
                  写入预览 · {draft.name} →{' '}
                  {draft.endpoint.includes('@') ? '请移除凭据' : draft.endpoint.split(/[?#]/)[0]}
                </span>
                <small className="mono muted">{path}</small>
                {notice && <span role="status">{notice}</span>}
                <div className="row">
                  <button type="button" onClick={() => setDraft(undefined)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !draft.name || !draft.endpoint}
                    onClick={() => {
                      if (!draft.edit && rows.some((r) => r.name === draft.name && r[scope])) {
                        setNotice('同名配置已存在，请从详情修改');
                        return;
                      }
                      if (confirmChange(`保存 ${draft.name}`)) void run('save', draft.name);
                    }}
                  >
                    确认写入
                  </button>
                </div>
              </section>
            </div>
          )}
        </>
      )}
      {busy && <span role="status">正在处理…</span>}
    </>
  );
}

import { asPlanId, CONFIG_IF_MATCH_ABSENT } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { useInteraction } from './interaction/InteractionContext.js';
import { useStudio } from './studio/StudioContext.js';

interface Preview {
  tasks?: { id: string; title: string; kind: string }[];
  title: string;
  mode: 'share' | 'feedback';
  version: number;
  build: string;
  issue: string;
  focus: string;
  nodes: { id: string; title: string; status: string }[];
  history: { title: string; text: string; images?: { blob: { sha256: string }; name?: string }[] }[];
  configs: { id: string; kind: 'agents' | 'flows' | 'prompts'; content: string }[];
  events: { at: number; node: string; type: string; status?: string }[];
  files?: Record<string, string>;
}
interface Archive {
  data: string;
  digest: string;
}
async function call<R>(body: unknown): Promise<R> {
  const r = await fetch('/api/portable', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error?.message ?? '请求失败');
  return data;
}
export function openTransfer(id: string, read = false) {
  window.dispatchEvent(new CustomEvent('plan-transfer', { detail: { id, read } }));
}
export function PlanTransfer() {
  const { config, activeWorkspaceId, client, plans } = useStudio();
  const { showToast, copyToClipboard } = useInteraction();
  const [mode, setMode] = useState<'export' | 'preview' | 'read' | 'done'>();
  const [id, setId] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [feedback, setFeedback] = useState(false),
    [files, setFiles] = useState(true),
    [history, setHistory] = useState(true),
    [configs, setConfigs] = useState(true);
  const [issue, setIssue] = useState(''),
    [focus, setFocus] = useState('');
  const [archive, setArchive] = useState<Archive>(),
    [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false),
    [drag, setDrag] = useState(false),
    [error, setError] = useState('');
  const [pos, setPos] = useState(1),
    [filename, setFilename] = useState('');
  const [task, setTask] = useState('');
  const [choices, setChoices] = useState<Preview['nodes']>([]);
  useEffect(() => {
    if (mode !== 'export') return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.stopPropagation();
      if (!busy) setMode(undefined);
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => window.removeEventListener('keydown', handleEscape, true);
  }, [mode, busy]);
  useEffect(() => {
    const open = async (e: Event) => {
      const detail = (e as CustomEvent<{ id: string; read: boolean }>).detail;
      setId(detail.id);
      setTask('');
      setError('');
      setPreview(undefined);
      setIssue('');
      setFocus('');
      setFeedback(false);
      setFiles(true);
      setHistory(true);
      setConfigs(true);
      setChoices([]);
      setWorkspace(activeWorkspaceId ?? '');
      setMode(detail.read ? 'read' : 'export');
      try {
        if (detail.read) {
          const data = await call<Preview>({ action: 'read', id: detail.id });
          setPreview(data);
          setPos(data.events.length);
        } else {
          const r = await client.getPlan(asPlanId(detail.id));
          if (!r.ok) throw new Error(r.error.message);
          setChoices(r.value.nodes.map(({ id, title, status }) => ({ id, title, status })));
        }
      } catch {
        setError('无法读取规划');
      }
    };
    const isFile = (f: File) => /\.nsnapshot$/i.test(f.name);
    const over = (e: DragEvent) => {
      if (!e.dataTransfer) return;
      if (
        Array.from(e.dataTransfer.items).some(
          (i) => i.kind === 'file' && i.type === 'application/x-nan-studio',
        ) ||
        Array.from(e.dataTransfer.files).some(isFile)
      )
        setDrag(true);
      if (e.dataTransfer.types.includes('Files')) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDrag(false);
    };
    const drop = async (e: DragEvent) => {
      setDrag(false);
      const file = Array.from(e.dataTransfer?.files ?? []).find(isFile);
      if (!file) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      try {
        if (file.size > 128 * 1024 * 1024) throw Error('文件超过 128 MB');
        const a: Archive = JSON.parse(await file.text());
        if (typeof a.data !== 'string') throw Error('文件格式无效');
        const sum = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(a.data))),
          (v) => v.toString(16).padStart(2, '0'),
        ).join('');
        if (a.digest !== sum) throw Error('文件校验失败，请重新导出');
        const p: Preview = JSON.parse(a.data);
        if (
          p.version !== 1 ||
          !['share', 'feedback'].includes(p.mode) ||
          typeof p.title !== 'string' ||
          typeof p.build !== 'string' ||
          typeof p.issue !== 'string' ||
          ![p.nodes, p.history, p.events, p.configs].every(Array.isArray)
        )
          throw Error('无法识别或版本不兼容');
        setArchive(a);
        setWorkspace(activeWorkspaceId ?? '');
        setFilename(file.name);
        setPreview(p);
        setMode('preview');
        setError('');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '导入失败');
      }
    };
    window.addEventListener('plan-transfer', open);
    // Let the composer and the canvas claim their own drops before the window fallback.
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave, true);
    window.addEventListener('drop', drop, true);
    return () => {
      window.removeEventListener('plan-transfer', open);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave, true);
      window.removeEventListener('drop', drop, true);
    };
  }, [activeWorkspaceId, client, showToast]);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }
  const openPlan = async (action: 'import' | 'derive') => {
    const result = await call<{ id: string }>({
      action,
      id,
      workspace,
      ...(action === 'import' ? archive : {}),
    });
    location.assign('/?plan=' + encodeURIComponent(result.id));
  };
  async function download() {
    const a = await call<Archive>({
      action: 'export',
      id,
      mode: feedback ? 'feedback' : 'share',
      files,
      history,
      configs,
      focus,
      issue,
    });
    const p: Preview = JSON.parse(a.data);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(a)], { type: 'application/x-nan-studio' }));
    link.download =
      (p.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 70) || '规划') + '-' + Date.now() + '.nsnapshot';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    setFilename(link.download);
    setPreview(p);
    setMode('done');
  }
  if (!mode)
    return drag ? (
      <div
        style={{
          position: 'fixed',
          inset: 24,
          zIndex: 12000,
          pointerEvents: 'none',
          background: '#223477cd',
          color: 'white',
          display: 'grid',
          placeItems: 'center',
          fontSize: 24,
        }}
      >
        松开以导入独立规划
      </div>
    ) : null;
  const title = plans.find((p) => p.id === id)?.title;
  const event = preview?.events[pos - 1];
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 12000,
        display: 'grid',
        placeItems: 'center',
        background: '#10193666',
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="规划文件"
        className="col"
        style={{
          width: 'min(530px,94vw)',
          maxHeight: '88vh',
          overflow: 'auto',
          background: 'var(--panel, Canvas)',
          color: 'var(--text, CanvasText)',
          gap: 14,
          padding: 24,
          borderRadius: 16,
          boxShadow: '0 20px 70px #10193633',
        }}
      >
        <strong style={{ fontSize: 19 }}>
          {
            {
              export: '导出规划',
              preview: '导入规划',
              read: preview?.mode === 'feedback' ? '现场快照 · 只读' : '分享记录',
              done: '规划文件已生成',
            }[mode]
          }
        </strong>
        <strong>{preview?.title ?? title}</strong>
        {mode === 'export' && (
          <>
            <div className="row">
              {['分享规划', '问题反馈'].map((label, i) => (
                <button
                  type="button"
                  key={label}
                  aria-pressed={feedback === !!i}
                  className={feedback === !!i ? 'primary' : ''}
                  onClick={() => {
                    setFeedback(!!i);
                    setFiles(!i);
                    setHistory(!i);
                    setConfigs(!i);
                  }}
                >
                  {feedback === !!i ? '✓ ' : ''}
                  {label}
                </button>
              ))}
            </div>
            <div className="muted">
              {choices.length} 个节点 ·{' '}
              {feedback
                ? '保留状态与事件时间轴，隐藏节点正文和对话。请核对描述及附件中的私人信息。'
                : '对方可以在独立规划中继续工作。请先检查对话和文件是否适合分享。'}
            </div>
            {feedback ? (
              <>
                <textarea
                  placeholder="问题描述（选填）"
                  value={issue}
                  onChange={(e) => setIssue(e.target.value)}
                />
                <select aria-label="关注节点" value={focus} onChange={(e) => setFocus(e.target.value)}>
                  <option value="">选择关注节点（可选）</option>
                  {choices.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <label>
                  <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />{' '}
                  对话记录
                </label>
                <label>
                  <input type="checkbox" checked={configs} onChange={(e) => setConfigs(e.target.checked)} />{' '}
                  智能体及流程配置
                </label>
              </>
            )}
            <label>
              <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} />{' '}
              素材及交付文件（原文件）
            </label>
          </>
        )}
        {preview && (
          <>
            <div className="muted">
              {preview.mode === 'feedback' ? '问题反馈' : '分享规划'} · {preview.build} ·{' '}
              {preview.nodes.length} 个节点 · {preview.history.length} 条对话 · {preview.events.length} 条事件{' '}
              {preview.files && ' · ' + Object.keys(preview.files).length + ' 个文件'}
            </div>
            {preview.issue && <p>{preview.issue}</p>}
            {mode === 'preview' && (
              <>
                <div>{filename}</div>
                <label>
                  导入到工作区{' '}
                  <select value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
                    <option value="">全局</option>
                    {config?.workspaces.map((w) => (
                      <option value={w.id} key={w.id}>
                        {w.title}
                      </option>
                    ))}
                  </select>
                </label>
                <small>
                  每次导入都创建独立副本，不会自动执行任务或覆盖本地配置。
                  {preview.mode === 'feedback'
                    ? '现场只读，可回放事件。'
                    : '保留已完成、失败和已取消状态，其余未完成工作转为草稿。'}
                </small>
              </>
            )}
            {mode === 'done' && (
              <>
                <div>{filename}</div>
                <small>请将下载的文件发送给对方，拖入任意页面即可打开。</small>
                {feedback && (
                  <button
                    type="button"
                    onClick={() => void copyToClipboard([preview.build, preview.issue, filename].join('\n'))}
                  >
                    复制问题摘要
                  </button>
                )}
              </>
            )}
            {mode === 'read' && (
              <>
                {preview.focus && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode(undefined);
                      window.dispatchEvent(
                        new CustomEvent('transfer-focus', { detail: { id, node: preview.focus } }),
                      );
                    }}
                  >
                    定位关注节点 · {preview.nodes.find((n) => n.id === preview.focus)?.title}
                  </button>
                )}
                {event && (
                  <>
                    <input
                      aria-label="回放位置"
                      type="range"
                      min="1"
                      max={preview.events.length}
                      value={pos}
                      onChange={(e) => setPos(Number(e.target.value))}
                    />
                    <small>
                      {pos} / {preview.events.length} · {new Date(event.at).toLocaleString()} · {event.type}{' '}
                      {preview.nodes.find((n) => n.id === event.node)?.title}
                    </small>
                    <div className="row">
                      {[pos, preview.events.length].map((position, i) => (
                        <button
                          key={i ? 'reset' : 'seek'}
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await call({ action: 'seek', id, position });
                              location.reload();
                            })
                          }
                        >
                          {i ? '重置现场' : '回放至此'}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const index = preview.events.findIndex((e, i) => i >= pos && e.status === 'failed');
                        if (index < 0) showToast('后面没有失败事件');
                        else setPos(index + 1);
                      }}
                    >
                      下一个失败事件
                    </button>
                    <button type="button" onClick={() => void run(() => openPlan('derive'))}>
                      派生独立规划，交给助理分析
                    </button>
                  </>
                )}
                {preview.history.map((h, index) => (
                  <details key={h.title + h.text.slice(0, 80)}>
                    <summary>{h.title}</summary>
                    {h.images?.map((img) => (
                      <a
                        key={img.blob.sha256}
                        download={img.name ?? '图片'}
                        href={client.getBlobUrl(img.blob.sha256)}
                      >
                        {img.name ?? '下载对话图片'}
                      </a>
                    ))}
                    <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{h.text}</pre>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await call({ action: 'discuss', id, item: index });
                          location.reload();
                        })
                      }
                    >
                      以此轮为上下文新建讨论草稿
                    </button>
                  </details>
                ))}
                {preview.configs.length > 0 && !!preview.tasks?.length && (
                  <label>
                    应用到本规划的草稿{' '}
                    <select value={task} onChange={(e) => setTask(e.target.value)}>
                      <option value="">选择草稿</option>
                      {preview.tasks.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {preview.configs.map((c, index) => (
                  <details key={c.kind + c.id}>
                    <summary>
                      {c.kind === 'flows' ? '规划模板' : c.kind === 'prompts' ? '接力提示词' : '智能体'} ·{' '}
                      {c.id}
                    </summary>
                    <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.content}</pre>
                    {task &&
                      c.kind !== 'prompts' &&
                      (c.kind === 'agents' || preview.tasks?.find((n) => n.id === task)?.kind === 'work') && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await call({ action: 'apply', id, item: index, task });
                              location.reload();
                            })
                          }
                        >
                          {c.kind === 'flows' ? '应用为草稿规划模板' : '将角色说明加入草稿，沿用本机权限'}
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() =>
                        void run(async () => {
                          const r = await client.putConfig(
                            c.kind === 'prompts' ? 'assets' : c.kind,
                            c.kind === 'prompts' ? 'prompts/' + c.id : c.id,
                            c.content,
                            CONFIG_IF_MATCH_ABSENT,
                            'global',
                          );
                          if (!r.ok) throw Error(r.error.message);
                          showToast('已保存到个人资产');
                        })
                      }
                    >
                      保存为个人资产
                    </button>
                  </details>
                ))}
                {!preview.history.length && <small>文件未包含对话正文</small>}
              </>
            )}
          </>
        )}
        {error && (
          <div role="alert" style={{ color: '#c34636' }}>
            {error}
          </div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode(undefined);
              setArchive(undefined);
              setPreview(undefined);
            }}
          >
            {mode === 'read' || mode === 'done' ? '关闭' : '取消'}
          </button>
          {mode === 'export' && (
            <button type="button" className="primary" disabled={busy} onClick={() => void run(download)}>
              导出文件
            </button>
          )}
          {mode === 'preview' && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void run(() => openPlan('import'))}
            >
              导入并打开
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

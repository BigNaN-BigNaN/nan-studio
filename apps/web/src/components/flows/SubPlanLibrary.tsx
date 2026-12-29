import { flowRelays, type PlanState } from '@nan-studio/protocol';
import { FlowPreview } from './FlowPreview.js';
import './flowPreview.css';
import type { ConfigLayer, FlowCatalogEntry, FlowDocument } from '@nan-studio/protocol';

import { useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { parseFlowDocumentSafe, summarizeFlowDocument } from './flowGraphLayout.js';
import { SubPlanConfirmation } from './SubPlanConfirmation.js';
import { SubPlanWorkspace } from './SubPlanWorkspace.js';

export interface SubPlanLibraryProps {
  readonly scopeMode: 'effective' | ConfigLayer;
  readonly query: string;
  readonly onQueryChange: (q: string) => void;
  readonly onFlashToast: (msg: string) => void;
}

const LAYER_BADGE: Readonly<Record<ConfigLayer, { readonly label: string; readonly cls: string }>> = {
  workspace: { label: '工作区', cls: 'accent' },
  global: { label: '全局', cls: 'ask' },
  builtin: { label: '内置', cls: '' },
};

export function SubPlanLibrary({ scopeMode, query, onQueryChange, onFlashToast }: SubPlanLibraryProps) {
  const { client, config, works, openInCanvas, refresh, plans, activeWorkspaceId, tasksLoading } =
    useStudio();

  const [editorState, setEditorState] = useState<{
    readonly open: boolean;
    readonly ask?: boolean;
    readonly entry?: FlowCatalogEntry | null;
    readonly draftDoc?: FlowDocument | null;
  }>({ open: false });

  const [runState, setRunState] = useState<{
    readonly open: boolean;
    readonly flowId: string | null;
    readonly doc: FlowDocument | null;
  }>({ open: false, flowId: null, doc: null });

  const [selected, setSelected] = useState('');
  const [history, setHistory] = useState<FlowCatalogEntry | null>(null);

  const mergedFlows = config?.flows ?? [];
  const scopedFlows = useMemo(() => {
    const base =
      scopeMode === 'effective'
        ? mergedFlows
        : (config?.flowLayers?.[scopeMode] ?? mergedFlows.filter((f) => f.layer === scopeMode));
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter((f) =>
      [f.id, f.name ?? '', f.description ?? '', f.profile ?? ''].join(' ').toLowerCase().includes(q),
    );
  }, [scopeMode, mergedFlows, config?.flowLayers, query]);

  const [preview, setPreview] = useState<FlowCatalogEntry>();
  const [target, setTarget] = useState<PlanState>();
  const [adding, setAdding] = useState(false);
  const [parentId, setParent] = useState('');
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);
  const previewDoc = preview && parseFlowDocumentSafe(preview.rawJson);
  const effective = mergedFlows.find((f) => f.id === preview?.id);
  const available = plans.filter(
    (p) => p.workspaceId === activeWorkspaceId && p.status === 'active' && p.importedMode !== 'feedback',
  );
  const problem = (entry: FlowCatalogEntry, doc: FlowDocument | null | undefined) => {
    if (!doc || entry.status !== 'valid')
      return entry.diagnostics[0]?.message ?? '模板无效，请检查版本与节点';
    const active = mergedFlows.find((f) => f.id === entry.id);
    if (active?.layer !== entry.layer || active.etag !== entry.etag) return '当前版本未生效，请查看生效版本';
    const missing = flowRelays(doc).findIndex(
      (r) =>
        r.asset &&
        !config?.assets.some(
          (a) => a.kind === 'prompts' && a.id === r.prompt && a.status !== 'invalid' && a.content.trim(),
        ),
    );
    return missing >= 0 ? '第 ' + (missing + 1) + ' 棒指令不可用，请编辑后重选' : '';
  };
  const request = useRef(0);
  const reset = () => {
    ++request.current;
    setLoading(false);
    setTarget(undefined);
    setParent('');
    setAdding(false);
    setLoadError('');
  };
  const show = (entry?: FlowCatalogEntry) => {
    reset();
    setSelected(entry?.id ?? '');
    setPreview(entry);
    if (entry)
      requestAnimationFrame(() =>
        document.querySelector<HTMLButtonElement>('.flow-preview button')?.focus({ preventScroll: true }),
      );
  };
  const choose = async (id: string) => {
    const current = ++request.current;
    setLoading(false);
    setTarget(undefined);
    setParent('');
    setLoadError('');
    if (!id) return;
    setLoading(true);
    try {
      const p = await client.getPlan(available.find((a) => a.id === id)!.id);
      if (current !== request.current) return;
      if (p.ok) setTarget(p.value);
      else setLoadError(p.error.message);
    } catch {
      if (current === request.current) setLoadError('读取失败，请重新选择');
    } finally {
      if (current === request.current) setLoading(false);
    }
  };
  const parent = target?.nodes.find((n) => n.id === parentId);
  const handleDelete = async (entry: FlowCatalogEntry) => {
    if (entry.layer === 'builtin') return;
    const affected = mergedFlows
      .filter((f) => parseFlowDocumentSafe(f.rawJson)?.subPlan?.some((n) => n.flowId === entry.id))
      .map((f) => f.name ?? f.id);
    if (
      !window.confirm(
        `确定删除${LAYER_BADGE[entry.layer].label}规划模板「${entry.name ?? entry.id}」吗？此操作无法撤销，可先导出，之后重新导入并核对引用。\n直接引用的生效规划模板：${affected.join('、') || '无'}。已有实例保留，提示词里的间接引用需同步检查。`,
      )
    )
      return;
    const targetLayer = entry.layer === 'workspace' ? 'workspace' : 'global';
    const workspaceId = targetLayer === 'workspace' ? config?.activeWorkspaceId : undefined;
    const r = await client.deleteConfig('flows', entry.id, entry.etag, targetLayer, workspaceId);
    if (!r.ok) {
      onFlashToast(`删除失败：${r.error.message}`);
      return;
    }
    if (entry.canvasJson) {
      await client.deleteConfig(
        'flows',
        `${entry.id}.canvas`,
        entry.canvasEtag ?? '*',
        targetLayer,
        workspaceId,
      );
    }
    onFlashToast(`已删除规划模板 ${entry.id}`);
    await refresh();
  };

  const handleDuplicate = (entry: FlowCatalogEntry) => {
    const parsed = parseFlowDocumentSafe(entry.rawJson);
    if (!parsed) return;
    const copyId = `${parsed.id}-copy-${Date.now().toString(36).slice(-3)}`;
    setEditorState({
      open: true,
      entry: null,
      draftDoc: { ...parsed, id: copyId, name: `${parsed.name} (副本)` },
    });
  };

  const handleAskOrchestrator = () => setEditorState({ open: true, entry: null, draftDoc: null, ask: true });

  return (
    <div className="col" style={{ gap: 12 }} data-testid="lite-flow-list-panel">
      {!editorState.open && (
        <>
          {history && (
            <section className="card col" aria-label="规划模板历史">
              <header className="row">
                <strong>{history.name} · 运行历史</strong>
                <button type="button" onClick={() => setHistory(null)}>
                  返回
                </button>
              </header>
              <small>
                当前版本 · {history.etag.slice(0, 12)} · {LAYER_BADGE[history.layer].label}
              </small>
              {works.filter((w) => w.flowId === history.id).length === 0 && <span>暂无运行历史</span>}
              {works
                .filter((w) => w.flowId === history.id)
                .map((w) => (
                  <button type="button" key={w.id} onClick={() => openInCanvas({ workId: w.id })}>
                    {w.title} · {w.status}
                  </button>
                ))}
            </section>
          )}
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div className="row">
              <input
                style={{ width: 260 }}
                data-testid="lf-search-input"
                placeholder="搜索规划模板名称或描述…"
                value={query}
                onChange={(e) => onQueryChange(e.target.value)}
              />
              <label className="btn">
                导入预览
                <input
                  type="file"
                  hidden
                  accept=".json"
                  onChange={async (event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (!file) return;
                    try {
                      const draft = parseFlowDocumentSafe(await file.text());
                      if (!draft) throw Error();
                      setEditorState({
                        open: true,
                        draftDoc: {
                          ...draft,
                          id: mergedFlows.some((f) => f.id === draft.id)
                            ? draft.id + '-import-' + Date.now().toString(36)
                            : draft.id,
                        },
                      });
                    } catch {
                      onFlashToast('无法导入，请检查文件版本与节点结构，原件未改动');
                    }
                  }}
                />
              </label>
              <span className="muted">共 {scopedFlows.length} 个规划模板</span>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                data-testid="lf-ai-orchestrate-btn"
                onClick={() => void handleAskOrchestrator()}
              >
                AI 编排规划模板
              </button>
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="lf-create-btn"
                onClick={() => setEditorState({ open: true, entry: null, draftDoc: null })}
              >
                + 新建规划模板
              </button>
            </div>
          </div>

          <div className={preview ? 'flow-preview-layout' : 'flow-preview-only'}>
            <div className="card nan-table-card">
              {scopedFlows.length === 0 ? (
                <div className="empty-state-box" data-testid="lf-empty-state">
                  <strong>
                    {tasksLoading
                      ? '正在加载…'
                      : query
                        ? '没有匹配「' + query + '」的规划模板'
                        : '当前暂无规划模板'}
                  </strong>
                  {query && (
                    <button type="button" onClick={() => onQueryChange('')}>
                      清除筛选
                    </button>
                  )}
                  <p className="muted" style={{ margin: '6px 0 12px' }}>
                    通过可视化画布编排多智能体串并行任务、上下文传递与人工审批
                    验收，或让流程编排师直接为你起草。
                  </p>
                  <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
                    <button
                      type="button"
                      className="btn-amber-solid"
                      onClick={() => setEditorState({ open: true, entry: null, draftDoc: null })}
                    >
                      + 新建第一个规划模板
                    </button>
                    <button type="button" onClick={() => void handleAskOrchestrator()}>
                      AI 编排起草
                    </button>
                  </div>
                </div>
              ) : (
                <table className="nan-data-table">
                  <thead>
                    <tr>
                      <th>规划模板与来源</th>
                      <th>拓扑摘要</th>
                      <th>状态与诊断</th>
                      <th>历史运行</th>
                      <th style={{ textAlign: 'right' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scopedFlows.map((entry) => {
                      const parsed = parseFlowDocumentSafe(entry.rawJson);
                      const summary = parsed?.subPlan
                        ? parsed.subPlan.length + ' 个规划节点'
                        : parsed
                          ? summarizeFlowDocument(parsed)
                          : `${entry.nodeCount ?? 0} 节点`;
                      const layerMeta = LAYER_BADGE[entry.layer];
                      const runCount = works.filter((w) => w.flowId === entry.id).length;
                      return (
                        <tr
                          key={`${entry.layer}:${entry.id}`}
                          data-testid={`lf-row-${entry.id}`}
                          className={
                            entry.status === 'invalid'
                              ? 'row-invalid'
                              : selected === entry.id
                                ? 'subplan-selected'
                                : ''
                          }
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest('button')) return;
                            show(entry);
                          }}
                        >
                          <td>
                            <div className="col" style={{ gap: 3 }}>
                              <div className="row" style={{ gap: 6 }}>
                                <button type="button" className="flow-name" onClick={() => show(entry)}>
                                  {entry.name ?? entry.id}
                                </button>
                                <span className={`pill ${layerMeta.cls}`}>{layerMeta.label}</span>
                                {entry.overridesLayers && entry.overridesLayers.length > 0 && (
                                  <span className="pill green">覆盖上级</span>
                                )}
                              </div>
                              {entry.description && <span className="muted">{entry.description}</span>}
                            </div>
                          </td>
                          <td>
                            <span className="muted" style={{ fontSize: 12 }}>
                              {summary} · {parsed ? flowRelays(parsed).length : 0} 棒接力
                            </span>
                          </td>
                          <td>
                            {entry.status === 'valid' ? (
                              <span className="pill green">可编译</span>
                            ) : (
                              <span
                                className="pill red"
                                title={entry.diagnostics.map((d) => `[${d.code}] ${d.message}`).join('\n')}
                              >
                                无效 ({entry.diagnostics.filter((d) => d.severity === 'error').length} 错误)
                              </span>
                            )}
                          </td>
                          <td>
                            <span className="mono muted">{runCount}</span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                              <button
                                type="button"
                                className="btn-amber-outline"
                                data-testid={`lf-run-btn-${entry.id}`}
                                disabled={!!problem(entry, parsed)}
                                title={problem(entry, parsed)}
                                onClick={() =>
                                  parsed &&
                                  (reset(), setRunState({ open: true, flowId: entry.id, doc: parsed }))
                                }
                              >
                                独立运行
                              </button>
                              <button
                                type="button"
                                data-testid={`lf-edit-btn-${entry.id}`}
                                disabled={!parsed}
                                onClick={() => {
                                  setSelected(entry.id);
                                  setEditorState({ open: true, entry, draftDoc: null });
                                }}
                              >
                                编辑
                              </button>
                              <button type="button" onClick={() => handleDuplicate(entry)}>
                                复制
                              </button>
                              <button type="button" onClick={() => setHistory(entry)}>
                                历史
                              </button>
                              {entry.layer === 'builtin' && parsed && (
                                <button
                                  type="button"
                                  onClick={() => setEditorState({ open: true, draftDoc: parsed })}
                                >
                                  创建覆盖
                                </button>
                              )}
                              {entry.layer !== 'builtin' && (
                                <button
                                  type="button"
                                  className="danger"
                                  data-testid={`lf-delete-btn-${entry.id}`}
                                  onClick={() => void handleDelete(entry)}
                                >
                                  删除
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
            {preview && (
              <aside
                className="card col flow-preview"
                aria-label="规划模板预览"
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !runState.open) {
                    show();
                    document.querySelector<HTMLElement>('.subplan-selected .flow-name')?.focus();
                  }
                }}
              >
                <div className="row">
                  <strong style={{ flex: 1 }}>
                    {preview.name} · {LAYER_BADGE[preview.layer].label}
                  </strong>
                  <button
                    type="button"
                    onClick={() => {
                      show();
                      document.querySelector<HTMLElement>('.subplan-selected .flow-name')?.focus();
                    }}
                  >
                    关闭
                  </button>
                </div>
                {previewDoc && <FlowPreview doc={previewDoc} />}
                {problem(preview, previewDoc) && (
                  <div role="alert">
                    {problem(preview, previewDoc)}
                    {effective && effective.etag !== preview.etag && (
                      <button type="button" onClick={() => show(effective)}>
                        查看生效版本
                      </button>
                    )}
                  </div>
                )}
                {adding && (
                  <>
                    <label>
                      目标规划
                      <select
                        disabled={loading}
                        value={target?.id ?? ''}
                        onChange={(e) => void choose(e.target.value)}
                      >
                        <option value="">请选择同工作区规划</option>
                        {available.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!available.length && <small>暂无可用规划，请先新建规划再加入。</small>}
                    {loading && '核对中…'}
                    {loadError}
                    {target && (
                      <label>
                        位置
                        <select value={parentId} onChange={(e) => setParent(e.target.value)}>
                          <option value="">独立放置</option>
                          {target.nodes
                            .filter(
                              (n) => n.kind !== 'root' && !['archived', 'superseded'].includes(n.status),
                            )
                            .map((n) => (
                              <option key={n.id} value={n.id}>
                                接在「{n.title}」之后
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                  </>
                )}
                <div className="row flow-preview-actions">
                  <button type="button" onClick={() => handleDuplicate(preview)}>
                    复制
                  </button>
                  <button
                    type="button"
                    disabled={!!problem(preview, previewDoc)}
                    onClick={() => {
                      reset();
                      if (previewDoc) setRunState({ open: true, flowId: preview.id, doc: previewDoc });
                    }}
                  >
                    独立运行
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={!!problem(preview, previewDoc) || (adding && !target)}
                    onClick={() => {
                      if (!adding) setAdding(true);
                      else if (previewDoc) setRunState({ open: true, flowId: preview.id, doc: previewDoc });
                    }}
                  >
                    {adding ? '核对草稿' : '加入规划'}
                  </button>
                </div>
              </aside>
            )}
          </div>
        </>
      )}
      <SubPlanWorkspace
        open={editorState.open}
        entry={editorState.entry ?? null}
        initialDraftDoc={editorState.draftDoc ?? null}
        onClose={() => setEditorState({ open: false })}
        onSaved={() => onFlashToast('规划模板已保存')}
        onRunFlow={(fid, doc) => setRunState({ open: true, flowId: fid, doc })}
        allowProposal
        initialAsk={!!editorState.ask}
      />

      <SubPlanConfirmation
        insert={
          adding && target && preview
            ? {
                planId: target.id,
                planTitle: target.brief.title,
                expectedSeq: target.lastSeq,
                layer: LAYER_BADGE[preview.layer].label,
                workspaceId: activeWorkspaceId ?? undefined,
                ...(parent ? { parent: { id: parent.id, title: parent.title } } : {}),
              }
            : undefined
        }
        open={runState.open}
        flowId={runState.flowId}
        doc={runState.doc}
        onClose={() => setRunState({ open: false, flowId: null, doc: null })}
      />
    </div>
  );
}

import type { ConfigLayer, FlowCatalogEntry, FlowDocument } from '@nan-studio/protocol';

import { useMemo, useState } from 'react';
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
  const { client, config, works, openInCanvas, refresh } = useStudio();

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

  const handleDelete = async (entry: FlowCatalogEntry) => {
    if (entry.layer === 'builtin') return;
    const affected = mergedFlows
      .filter((f) => parseFlowDocumentSafe(f.rawJson)?.subPlan?.some((n) => n.flowId === entry.id))
      .map((f) => f.name ?? f.id);
    if (
      !window.confirm(
        `确定删除规划模板「${entry.name ?? entry.id}」(${entry.id}) 吗？\n直接引用的生效规划模板：${affected.join('、') || '无'}。已有实例保留，提示词里的间接引用需同步检查。`,
      )
    )
      return;
    const targetLayer = entry.layer === 'workspace' ? 'workspace' : 'global';
    const r = await client.deleteConfig('flows', entry.id, entry.etag, targetLayer);
    if (!r.ok) {
      onFlashToast(`删除失败：${r.error.message}`);
      return;
    }
    if (entry.canvasJson) {
      await client.deleteConfig('flows', `${entry.id}.canvas`, entry.canvasEtag ?? '*', targetLayer);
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
                placeholder="搜索规划模板名称、ID 或描述…"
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

          <div className="card nan-table-card">
            {scopedFlows.length === 0 ? (
              <div className="empty-state-box" data-testid="lf-empty-state">
                <strong>当前暂无规划模板</strong>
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
                    <th>名称 & ID / 作用域</th>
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
                          if (!parsed) {
                            onFlashToast('无法等价转换，请检查文件版本和节点：' + entry.id);
                            return;
                          }
                          setSelected(entry.id);
                          setEditorState({ open: true, entry, draftDoc: null });
                        }}
                      >
                        <td>
                          <div className="col" style={{ gap: 3 }}>
                            <div className="row" style={{ gap: 6 }}>
                              <strong>{entry.name ?? entry.id}</strong>
                              <span className="pill mono">{entry.id}</span>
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
                            {summary}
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
                              disabled={
                                entry.status !== 'valid' ||
                                !parsed ||
                                mergedFlows.find((f) => f.id === entry.id)?.layer !== entry.layer
                              }
                              onClick={() =>
                                parsed && setRunState({ open: true, flowId: entry.id, doc: parsed })
                              }
                            >
                              运行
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
        </>
      )}
      <SubPlanWorkspace
        open={editorState.open}
        entry={editorState.entry ?? null}
        initialDraftDoc={editorState.draftDoc ?? null}
        onClose={() => setEditorState({ open: false })}
        onSaved={(fid) => onFlashToast(`规划模板 ${fid} 已保存`)}
        onRunFlow={(fid, doc) => setRunState({ open: true, flowId: fid, doc })}
        allowProposal
        initialAsk={!!editorState.ask}
      />

      <SubPlanConfirmation
        open={runState.open}
        flowId={runState.flowId}
        doc={runState.doc}
        onClose={() => setRunState({ open: false, flowId: null, doc: null })}
      />
    </div>
  );
}

import { type ConfigLayer, type FlowCatalogEntry, type FlowDocument, flowRelays } from '@nan-studio/protocol';
import { useMemo, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { WORK_STATUS_LABELS } from '../../studio/taskSidebarModel.js';
import { FlowMenu } from './FlowMenu.js';
import './templates.css';
import { parseFlowDocumentSafe } from './flowGraphLayout.js';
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
  const { client, config, works, openInCanvas, refresh, tasksLoading } = useStudio();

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
                  <button
                    type="button"
                    key={w.id}
                    onClick={() => openInCanvas(w.planId ? { planId: w.planId } : { workId: w.id })}
                  >
                    {w.title} · {WORK_STATUS_LABELS[w.status]}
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
                导入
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

          <div className="card template-list">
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
              scopedFlows.map((entry) => {
                const parsed = parseFlowDocumentSafe(entry.rawJson);
                const error = problem(entry, parsed);
                const edit = () => setEditorState({ open: true, entry });
                const layer = LAYER_BADGE[entry.layer];
                return (
                  <div
                    key={entry.layer + ':' + entry.id}
                    className="template-row"
                    data-testid={'lf-row-' + entry.id}
                  >
                    <button
                      type="button"
                      className="template-name"
                      data-testid={'lf-edit-btn-' + entry.id}
                      title={entry.description || entry.name || entry.id}
                      onClick={edit}
                    >
                      <strong>{entry.name ?? entry.id}</strong>
                      <span className={'pill ' + layer.cls}>{layer.label}</span>
                      {error && (
                        <small className="template-issue" title={error}>
                          {error}
                        </small>
                      )}
                    </button>
                    <button
                      type="button"
                      className="btn-amber-outline"
                      data-testid={'lf-run-btn-' + entry.id}
                      disabled={!!error || runState.open}
                      title={error || '使用这份模板创建规划草稿'}
                      onClick={() => parsed && setRunState({ open: true, flowId: entry.id, doc: parsed })}
                    >
                      运行
                    </button>
                    <FlowMenu label={'更多操作 · ' + (entry.name ?? entry.id)}>
                      <button type="button" onClick={edit}>
                        编辑
                      </button>
                      <button type="button" disabled={!parsed} onClick={() => handleDuplicate(entry)}>
                        复制
                      </button>
                      <button type="button" onClick={() => setHistory(entry)}>
                        历史
                      </button>
                      <button
                        type="button"
                        className="danger"
                        disabled={entry.layer === 'builtin'}
                        title={entry.layer === 'builtin' ? '内置模板不可删除' : undefined}
                        data-testid={'lf-delete-btn-' + entry.id}
                        onClick={() => void handleDelete(entry)}
                      >
                        删除
                      </button>
                    </FlowMenu>
                  </div>
                );
              })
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
        open={runState.open}
        flowId={runState.flowId}
        doc={runState.doc}
        onClose={() => setRunState({ open: false, flowId: null, doc: null })}
      />
    </div>
  );
}

import type { ConfigLayer, FlowCatalogEntry, FlowDocument } from '@nan-studio/protocol';
import { asPlanId } from '@nan-studio/protocol';
import { useMemo, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { parseFlowDocumentSafe, summarizeFlowDocument } from './flowGraphLayout.js';
import { LiteFlowEditorModal } from './LiteFlowEditorModal.js';
import { LiteFlowRunModal } from './LiteFlowRunModal.js';

export interface LiteFlowListPanelProps {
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

export function LiteFlowListPanel({ scopeMode, query, onQueryChange, onFlashToast }: LiteFlowListPanelProps) {
  const { client, config, works, plans, activeWorkspaceId, dispatchResult, openInCanvas, refresh } =
    useStudio();

  const [editorState, setEditorState] = useState<{
    readonly open: boolean;
    readonly entry?: FlowCatalogEntry | null;
    readonly draftDoc?: FlowDocument | null;
  }>({ open: false });

  const [runState, setRunState] = useState<{
    readonly open: boolean;
    readonly flowId: string | null;
    readonly doc: FlowDocument | null;
  }>({ open: false, flowId: null, doc: null });

  const [busyAi, setBusyAi] = useState(false);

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
    if (!window.confirm(`确定删除子规划「${entry.name ?? entry.id}」(${entry.id}) 吗？`)) return;
    const targetLayer = entry.layer === 'workspace' ? 'workspace' : 'global';
    const r = await client.deleteConfig('flows', entry.id, entry.etag, targetLayer);
    if (!r.ok) {
      onFlashToast(`删除失败：${r.error.message}`);
      return;
    }
    if (entry.canvasJson) {
      await client.deleteConfig('flows', `${entry.id}.canvas`, entry.canvasEtag ?? '*', targetLayer);
    }
    onFlashToast(`已删除子规划 ${entry.id}`);
    await refresh();
  };

  const editCanvas = async (doc: FlowDocument) => {
    const planId = asPlanId('plan-edit-' + Date.now().toString(36));
    const result = await dispatchResult({
      type: 'plan.create',
      planId,
      title: '编辑子规划 · ' + doc.name,
      goal: '在画布中调整草稿，再右键另存为子规划',
      scope: activeWorkspaceId ? { kind: 'workspace', workspaceId: activeWorkspaceId } : { kind: 'global' },
    });
    if (!result.ok) return onFlashToast(result.error.message);
    const attach = await dispatchResult({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      flowId: doc.id,
      title: doc.name,
      goal: '{{work.goal}}',
      previewSubPlan: true,
      draft: false,
    });
    if (!attach.ok) return onFlashToast(attach.error.message);
    await refresh();
    openInCanvas({ planId });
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

  const handleAskOrchestrator = async (opts?: { readonly flow?: FlowDocument }) => {
    setBusyAi(true);
    try {
      const existingPlan = plans[0];
      let targetPlanId = existingPlan?.id;
      if (!targetPlanId) {
        const cid = asPlanId(`plan-flow-${Date.now().toString(36)}`);
        const res = await dispatchResult({
          type: 'plan.create',
          planId: cid,
          scope: activeWorkspaceId
            ? { kind: 'workspace', workspaceId: activeWorkspaceId }
            : { kind: 'global' },
          ...(activeWorkspaceId ? { defaultWorkspaceId: activeWorkspaceId } : {}),
          title: opts?.flow ? `编排修改：${opts.flow.name}` : '子规划 AI 编排会话',
          goal: opts?.flow
            ? `协助优化子规划 ${opts.flow.id} (${opts.flow.name}) 并输出 draft_lite_flow 草稿供确认。`
            : '根据需求设计一条可编译的子规划 (draft_lite_flow)，含合理步骤、上下文传递与人工 Gate。',
        });
        if (!res.ok) {
          onFlashToast(`无法打开 AI 编排：${res.error.message}`);
          return;
        }
        targetPlanId = cid;
        await refresh();
      }
      if (opts?.flow) {
        await dispatchResult({
          type: 'assistant.chat',
          planId: targetPlanId,
          text: `请基于当前子规划 \`${opts.flow.id}\`（${opts.flow.name}）给出改进版 draft_lite_flow 草稿，原定义如下：\n\`\`\`json\n${JSON.stringify(opts.flow, null, 2)}\n\`\`\``,
        });
      }
      openInCanvas({ planId: targetPlanId });
    } finally {
      setBusyAi(false);
    }
  };

  return (
    <div className="col" style={{ gap: 12 }} data-testid="lite-flow-list-panel">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div className="row">
          <input
            style={{ width: 260 }}
            data-testid="lf-search-input"
            placeholder="搜索子规划名称、ID 或描述…"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
          <span className="muted">共 {scopedFlows.length} 条子规划</span>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            data-testid="lf-ai-orchestrate-btn"
            disabled={busyAi}
            onClick={() => void handleAskOrchestrator()}
          >
            {busyAi ? '正在拉起助理...' : 'AI 编排子规划'}
          </button>
          <button
            type="button"
            className="btn-amber-solid"
            data-testid="lf-create-btn"
            onClick={() => setEditorState({ open: true, entry: null, draftDoc: null })}
          >
            + 新建子规划
          </button>
        </div>
      </div>

      <div className="card nan-table-card">
        {scopedFlows.length === 0 ? (
          <div className="empty-state-box" data-testid="lf-empty-state">
            <strong>当前暂无子规划</strong>
            <p className="muted" style={{ margin: '6px 0 12px' }}>
              通过可视化画布编排多智能体串并行任务、上下文传递与人工 Gate 验收，或让流程编排师直接为你起草。
            </p>
            <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
              <button
                type="button"
                className="btn-amber-solid"
                onClick={() => setEditorState({ open: true, entry: null, draftDoc: null })}
              >
                + 新建第一条子规划
              </button>
              <button type="button" disabled={busyAi} onClick={() => void handleAskOrchestrator()}>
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
                const runCount = works.filter((w) => w.title.includes(entry.name ?? entry.id)).length;
                return (
                  <tr
                    key={`${entry.layer}:${entry.id}`}
                    data-testid={`lf-row-${entry.id}`}
                    className={entry.status === 'invalid' ? 'row-invalid' : ''}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('button')) return;
                      if (parsed?.subPlan) void editCanvas(parsed);
                      else setEditorState({ open: true, entry, draftDoc: null });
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
                          {entry.profile && <span className="pill mono">{entry.profile}</span>}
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
                          disabled={entry.status !== 'valid' || !parsed}
                          onClick={() => parsed && setRunState({ open: true, flowId: entry.id, doc: parsed })}
                        >
                          运行
                        </button>
                        <button
                          type="button"
                          data-testid={`lf-edit-btn-${entry.id}`}
                          onClick={() =>
                            parsed?.subPlan
                              ? void editCanvas(parsed)
                              : setEditorState({ open: true, entry, draftDoc: null })
                          }
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => (parsed?.subPlan ? void editCanvas(parsed) : handleDuplicate(entry))}
                        >
                          复制
                        </button>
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

      <LiteFlowEditorModal
        open={editorState.open}
        entry={editorState.entry ?? null}
        initialDraftDoc={editorState.draftDoc ?? null}
        onClose={() => setEditorState({ open: false })}
        onSaved={(fid) => onFlashToast(`子规划 ${fid} 已保存`)}
        onRunFlow={(fid, doc) => setRunState({ open: true, flowId: fid, doc })}
        onAskOrchestrator={(opts) => void handleAskOrchestrator(opts)}
      />

      <LiteFlowRunModal
        open={runState.open}
        flowId={runState.flowId}
        doc={runState.doc}
        onClose={() => setRunState({ open: false, flowId: null, doc: null })}
      />
    </div>
  );
}

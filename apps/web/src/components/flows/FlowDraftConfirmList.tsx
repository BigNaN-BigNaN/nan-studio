import type { CaseId, ConfigDiagnostic, FlowDocument, PendingFlowDraft } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { parseFlowDocumentSafe, summarizeFlowDocument } from './flowGraphLayout.js';
import { LiteFlowEditorModal } from './LiteFlowEditorModal.js';

export interface FlowDraftConfirmListProps {
  readonly caseId: CaseId;
  readonly drafts: readonly PendingFlowDraft[];
}

export function FlowDraftConfirmList({ caseId, drafts }: FlowDraftConfirmListProps) {
  const { client, config, dispatchResult, refresh } = useStudio();
  const [diagMap, setDiagMap] = useState<Record<string, readonly ConfigDiagnostic[]>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errMap, setErrMap] = useState<Record<string, string>>({});
  const [editingDraft, setEditingDraft] = useState<{
    readonly draft: PendingFlowDraft;
    readonly doc: FlowDocument;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    for (const d of drafts) {
      const jsonStr = JSON.stringify(d.flowJson, null, 2);
      void client.validateConfig('flows', jsonStr).then((res) => {
        if (!cancelled && res.ok) {
          setDiagMap((prev) => ({ ...prev, [d.draftId]: res.value }));
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [client, drafts]);

  if (drafts.length === 0) return null;

  const handleConfirmSave = async (draft: PendingFlowDraft) => {
    setBusyId(draft.draftId);
    setErrMap((p) => {
      const next = { ...p };
      delete next[draft.draftId];
      return next;
    });
    try {
      const content = JSON.stringify(draft.flowJson, null, 2);
      const existing = config?.flows.find((f) => f.id === draft.flowId && f.layer === draft.layer);
      const putRes = await client.putConfig(
        'flows',
        draft.flowId,
        content,
        existing?.etag ?? '*',
        draft.layer,
      );
      if (!putRes.ok) {
        const details = putRes.error.details as
          | { readonly diagnostics?: readonly ConfigDiagnostic[] }
          | undefined;
        if (details?.diagnostics) {
          setDiagMap((prev) => ({ ...prev, [draft.draftId]: details.diagnostics! }));
        }
        setErrMap((p) => ({ ...p, [draft.draftId]: putRes.error.message }));
        return;
      }
      await dispatchResult({
        type: 'case.flow_draft_resolve',
        caseId,
        draftId: draft.draftId,
        action: 'accept',
      });
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (draftId: string) => {
    setBusyId(draftId);
    try {
      await dispatchResult({
        type: 'case.flow_draft_resolve',
        caseId,
        draftId,
        action: 'dismiss',
      });
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="col" style={{ gap: 8 }} data-testid="flow-draft-confirm-list">
      {drafts.map((draft) => {
        const jsonStr = JSON.stringify(draft.flowJson, null, 2);
        const doc = parseFlowDocumentSafe(jsonStr);
        const diags = diagMap[draft.draftId] ?? [];
        const errors = diags.filter((d) => d.severity === 'error');
        const warnings = diags.filter((d) => d.severity === 'warning');
        const isBusy = busyId === draft.draftId;
        return (
          <div
            key={draft.draftId}
            className="card-subtle col"
            data-testid={`flow-draft-card-${draft.flowId}`}
            style={{
              gap: 6,
              borderColor: errors.length > 0 ? 'var(--red)' : 'var(--accent)',
              padding: '8px 10px',
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <div className="row" style={{ gap: 6 }}>
                <span className="pill accent">轻度流草稿待确认</span>
                <strong>{doc?.name ?? draft.flowId}</strong>
                <span className="pill mono">{draft.flowId}</span>
                <span className="pill">{draft.layer === 'workspace' ? '工作区' : '全局'}</span>
              </div>
              {doc && (
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {summarizeFlowDocument(doc)}
                </span>
              )}
            </div>

            {errors.length > 0 && (
              <div className="col" style={{ gap: 2 }} data-testid={`flow-draft-errors-${draft.flowId}`}>
                <span className="pill red" style={{ alignSelf: 'flex-start' }}>
                  编译校验未通过 ({errors.length} 错误) — 不可直接落盘
                </span>
                {errors.map((e) => (
                  <span
                    key={`${e.code}-${e.message}`}
                    className="mono"
                    style={{ fontSize: 11, color: 'var(--red)' }}
                  >
                    [{e.code}] {e.message}
                  </span>
                ))}
              </div>
            )}

            {errors.length === 0 && warnings.length > 0 && (
              <div className="col" style={{ gap: 2 }}>
                {warnings.map((w) => (
                  <span key={`${w.code}-${w.message}`} className="mono muted" style={{ fontSize: 11 }}>
                    [warning:{w.code}] {w.message}
                  </span>
                ))}
              </div>
            )}

            {errMap[draft.draftId] && <span className="pill red">{errMap[draft.draftId]}</span>}

            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn-amber-solid"
                data-testid={`flow-draft-accept-${draft.flowId}`}
                disabled={isBusy || errors.length > 0}
                onClick={() => void handleConfirmSave(draft)}
              >
                {isBusy ? '保存中...' : '确认保存到 flows/'}
              </button>
              {doc && (
                <button
                  type="button"
                  data-testid={`flow-draft-edit-${draft.flowId}`}
                  disabled={isBusy}
                  onClick={() => setEditingDraft({ draft, doc })}
                >
                  可视化微调
                </button>
              )}
              <button
                type="button"
                className="danger"
                data-testid={`flow-draft-dismiss-${draft.flowId}`}
                disabled={isBusy}
                onClick={() => void handleDismiss(draft.draftId)}
              >
                忽略
              </button>
            </div>
          </div>
        );
      })}

      <LiteFlowEditorModal
        open={Boolean(editingDraft)}
        initialDraftDoc={editingDraft?.doc ?? null}
        initialLayer={editingDraft?.draft.layer ?? 'workspace'}
        onClose={() => setEditingDraft(null)}
        onSaved={async () => {
          if (editingDraft) {
            await dispatchResult({
              type: 'case.flow_draft_resolve',
              caseId,
              draftId: editingDraft.draft.draftId,
              action: 'accept',
            });
            await refresh();
          }
          setEditingDraft(null);
        }}
      />
    </div>
  );
}

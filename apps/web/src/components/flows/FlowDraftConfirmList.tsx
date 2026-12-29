import type { ConfigDiagnostic, FlowDocument, PendingFlowDraft, PlanId } from '@nan-studio/protocol';
import { CONFIG_IF_MATCH_ABSENT, type ConfigSnapshotPublic } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { parseFlowDocumentSafe, summarizeFlowDocument } from './flowGraphLayout.js';
import { SubPlanWorkspace } from './SubPlanWorkspace.js';

export interface FlowDraftConfirmListProps {
  readonly planId: PlanId;
  readonly drafts: readonly PendingFlowDraft[];
}

export function FlowDraftConfirmList({ planId, drafts }: FlowDraftConfirmListProps) {
  const { client, config, activePlan, dispatchResult, refresh } = useStudio();
  const workspaceId =
    activePlan?.id === planId && activePlan.scope.kind === 'workspace'
      ? activePlan.scope.workspaceId
      : config?.activeWorkspaceId;
  const [other, setOther] = useState<ConfigSnapshotPublic>();
  const scoped =
    workspaceId === config?.activeWorkspaceId
      ? config
      : other?.activeWorkspaceId === workspaceId
        ? other
        : undefined;
  useEffect(() => {
    if (!drafts.length || !workspaceId || workspaceId === config?.activeWorkspaceId || !config?.generation)
      return;
    let cancelled = false;
    void client.getConfigSnapshot(workspaceId).then((r) => {
      if (!cancelled && r.ok) setOther(r.value);
    });
    return () => {
      cancelled = true;
    };
  }, [client, workspaceId, config?.activeWorkspaceId, config?.generation, drafts.length]);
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
      if (!scoped || (draft.layer === 'workspace' && !workspaceId)) throw Error('请先选择对应工作区');
      const existing = (scoped.flowLayers?.[draft.layer] ?? scoped.flows).find(
        (f) => f.id === draft.flowId && f.layer === draft.layer,
      );
      const putRes =
        existing?.rawJson === content
          ? { ok: true as const }
          : await client.putConfig(
              'flows',
              draft.flowId,
              content,
              existing?.etag ?? CONFIG_IF_MATCH_ABSENT,
              draft.layer,
              draft.layer === 'workspace' ? workspaceId : undefined,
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
      const accepted = await dispatchResult({
        type: 'plan.flow_draft_resolve',
        planId,
        draftId: draft.draftId,
        action: 'accept',
      });
      await refresh();
      if (!accepted.ok) throw Error('模板已保存，确认失败。' + accepted.error.message);
    } catch (cause) {
      setErrMap((p) => ({ ...p, [draft.draftId]: cause instanceof Error ? cause.message : '保存失败' }));
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (draftId: string) => {
    setBusyId(draftId);
    try {
      await dispatchResult({
        type: 'plan.flow_draft_resolve',
        planId,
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
                <span className="pill accent">规划模板草稿待确认</span>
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
                  disabled={isBusy || !scoped}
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

      <SubPlanWorkspace
        {...(scoped ? { scopedConfig: scoped } : {})}
        open={Boolean(editingDraft && scoped)}
        initialDraftDoc={editingDraft?.doc ?? null}
        initialLayer={editingDraft?.draft.layer ?? 'workspace'}
        onClose={() => setEditingDraft(null)}
        onSaved={async () => {
          if (editingDraft) {
            await dispatchResult({
              type: 'plan.flow_draft_resolve',
              planId,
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

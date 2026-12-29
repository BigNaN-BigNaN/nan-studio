import type {
  CommandResult,
  MaterialBatchId,
  MaterialDraftId,
  PendingMaterialBatch,
  PlanNodeId,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MarkdownView } from '../../conversation/MarkdownView.js';
import './material.css';

export interface ConfirmMaterialDraftSelection {
  readonly draftId: MaterialDraftId;
  readonly title: string;
}

export type MaterialDraftActionKind = 'confirm' | 'dismiss';

export function computeMaterialDraftSelection(
  drafts: readonly { readonly draftId: MaterialDraftId; readonly title: string }[],
  checkedIds: ReadonlySet<string>,
  titleEdits: Readonly<Record<string, string>>,
): {
  readonly selectedItems: readonly ConfirmMaterialDraftSelection[];
  readonly hasEmptyTitle: boolean;
} {
  const selectedItems = drafts
    .filter((d) => checkedIds.has(d.draftId))
    .map((d) => ({
      draftId: d.draftId,
      title: (titleEdits[d.draftId] ?? d.title).trim(),
    }));
  return {
    selectedItems,
    hasEmptyTitle: selectedItems.some((item) => item.title.length === 0),
  };
}

export function canTriggerMaterialDraftRetry(opts: {
  readonly failedAction: MaterialDraftActionKind;
  readonly submitting: MaterialDraftActionKind | null;
  readonly selectedCount: number;
  readonly hasEmptyTitle: boolean;
}): boolean {
  if (opts.submitting !== null) return false;
  if (opts.failedAction === 'dismiss') return true;
  return opts.selectedCount > 0 && !opts.hasEmptyTitle;
}

export interface MaterialDraftConfirmListProps {
  readonly batch: PendingMaterialBatch | null;
  readonly anchorNodeId?: PlanNodeId | undefined;
  readonly sourceSummary?: string | undefined;
  readonly confirmedNoticeCount?: number | null | undefined;
  readonly onConfirmBatch: (input: {
    readonly batchId: MaterialBatchId;
    readonly anchorNodeId?: PlanNodeId;
    readonly items: readonly ConfirmMaterialDraftSelection[];
  }) => Promise<CommandResult<unknown>>;
  readonly onDismissBatch: (
    batchId: MaterialBatchId,
    anchorNodeId?: PlanNodeId,
  ) => Promise<CommandResult<unknown>>;
}

function summarizeDraftMarkdown(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^[#>*\-\s]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain || text.trim();
}

export function MaterialDraftConfirmList({
  batch,
  anchorNodeId,
  sourceSummary,
  confirmedNoticeCount,
  onConfirmBatch,
  onDismissBatch,
}: MaterialDraftConfirmListProps) {
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(
    () => new Set(batch ? batch.drafts.map((d) => d.draftId) : []),
  );
  const [titleEdits, setTitleEdits] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    if (batch) {
      for (const d of batch.drafts) {
        init[d.draftId] = d.title;
      }
    }
    return init;
  });
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [submitting, setSubmitting] = useState<'confirm' | 'dismiss' | null>(null);
  const [failedState, setFailedState] = useState<{
    readonly action: 'confirm' | 'dismiss';
    readonly message: string;
  } | null>(null);
  const activeBatchIdRef = useRef<string | null>(batch?.batchId ?? null);

  useEffect(() => {
    const nextId = batch?.batchId ?? null;
    if (activeBatchIdRef.current === nextId) return;
    activeBatchIdRef.current = nextId;
    if (!batch) {
      setCheckedIds(new Set());
      setTitleEdits({});
      setExpandedIds(new Set());
      setFailedState(null);
      setSubmitting(null);
      return;
    }
    setCheckedIds(new Set(batch.drafts.map((d) => d.draftId)));
    const nextTitles: Record<string, string> = {};
    for (const d of batch.drafts) {
      nextTitles[d.draftId] = d.title;
    }
    setTitleEdits(nextTitles);
    setExpandedIds(new Set());
    setFailedState(null);
    setSubmitting(null);
  }, [batch]);

  const { selectedItems, hasEmptyTitle } = useMemo(() => {
    if (!batch) return { selectedItems: [], hasEmptyTitle: false };
    return computeMaterialDraftSelection(batch.drafts, checkedIds, titleEdits);
  }, [batch, checkedIds, titleEdits]);

  if (!batch) {
    if (typeof confirmedNoticeCount === 'number' && confirmedNoticeCount > 0) {
      return (
        <div
          role="status"
          className="material-draft-confirmed-banner"
          data-testid="material-draft-confirmed-banner"
        >
          <span className="pill green">已落盘</span>
          <span>已创建 {confirmedNoticeCount} 份素材到画布</span>
        </div>
      );
    }
    return null;
  }

  const toggleChecked = (draftId: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(draftId)) next.delete(draftId);
      else next.add(draftId);
      return next;
    });
  };

  const toggleExpanded = (draftId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(draftId)) next.delete(draftId);
      else next.add(draftId);
      return next;
    });
  };

  const handleConfirm = async () => {
    if (submitting || selectedItems.length === 0 || hasEmptyTitle) return;
    const reqBatchId = batch.batchId;
    setSubmitting('confirm');
    setFailedState(null);
    try {
      const res = await onConfirmBatch({
        batchId: reqBatchId,
        ...(anchorNodeId ? { anchorNodeId } : {}),
        items: selectedItems,
      });
      if (activeBatchIdRef.current !== reqBatchId) return;
      if (!res.ok) {
        setFailedState({
          action: 'confirm',
          message: res.error.message || '批量创建素材失败，请重试',
        });
      }
    } catch (e) {
      if (activeBatchIdRef.current !== reqBatchId) return;
      setFailedState({
        action: 'confirm',
        message: e instanceof Error ? e.message : '批量创建素材失败，请重试',
      });
    } finally {
      if (activeBatchIdRef.current === reqBatchId) {
        setSubmitting(null);
      }
    }
  };

  const handleDismiss = async () => {
    if (submitting) return;
    const reqBatchId = batch.batchId;
    setSubmitting('dismiss');
    setFailedState(null);
    try {
      const res = await onDismissBatch(reqBatchId, anchorNodeId);
      if (activeBatchIdRef.current !== reqBatchId) return;
      if (!res.ok) {
        setFailedState({
          action: 'dismiss',
          message: res.error.message || '忽略草稿失败，请重试',
        });
      }
    } catch (e) {
      if (activeBatchIdRef.current !== reqBatchId) return;
      setFailedState({
        action: 'dismiss',
        message: e instanceof Error ? e.message : '忽略草稿失败，请重试',
      });
    } finally {
      if (activeBatchIdRef.current === reqBatchId) {
        setSubmitting(null);
      }
    }
  };

  const confirmLabel =
    submitting === 'confirm'
      ? '创建中…'
      : selectedItems.length === 0
        ? '至少保留 1 份素材'
        : hasEmptyTitle
          ? '请填写素材标题'
          : `批量放到画布 (${selectedItems.length} 份)`;

  return (
    <section
      className="material-draft-confirm-box"
      data-testid="material-draft-confirm-list"
      aria-label="待确认素材草稿"
    >
      <div className="material-draft-header">
        <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="pill accent">待确认素材草稿 · {batch.drafts.length} 份</span>
        </div>
        {sourceSummary && (
          <div className="material-draft-source muted" data-testid="material-draft-source-summary">
            源自：{sourceSummary}
          </div>
        )}
      </div>

      <div className="material-draft-scroll">
        {batch.drafts.map((draft, idx) => {
          const isChecked = checkedIds.has(draft.draftId);
          const isExpanded = expandedIds.has(draft.draftId);
          const editedTitle = titleEdits[draft.draftId] ?? draft.title;
          const previewText = summarizeDraftMarkdown(draft.text);

          return (
            <div
              key={draft.draftId}
              className={`material-draft-item ${isChecked ? 'is-checked' : 'is-unchecked'}`}
              data-testid={`material-draft-item-${draft.draftId}`}
            >
              <div className="material-draft-item-top">
                <label className="material-draft-check-wrap">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={submitting !== null}
                    aria-label={`选择草稿 ${editedTitle || idx + 1}`}
                    data-testid={`material-draft-checkbox-${draft.draftId}`}
                    onChange={() => toggleChecked(draft.draftId)}
                  />
                </label>
                <input
                  type="text"
                  className="material-draft-title-input"
                  value={editedTitle}
                  disabled={submitting !== null}
                  placeholder="请输入素材标题"
                  aria-label={`草稿标题 ${idx + 1}`}
                  data-testid={`material-draft-title-${draft.draftId}`}
                  onKeyDown={(e) => e.stopPropagation()}
                  onChange={(e) =>
                    setTitleEdits((prev) => ({
                      ...prev,
                      [draft.draftId]: e.target.value,
                    }))
                  }
                />
                <button
                  type="button"
                  className="material-draft-toggle-btn"
                  data-testid={`material-draft-toggle-${draft.draftId}`}
                  onClick={() => toggleExpanded(draft.draftId)}
                >
                  {isExpanded ? '收起' : '展开正文'}
                </button>
              </div>

              {isExpanded ? (
                <div
                  className="material-draft-body-expanded"
                  data-testid={`material-draft-expanded-${draft.draftId}`}
                >
                  <MarkdownView text={draft.text} />
                </div>
              ) : (
                <div
                  className="material-draft-body-preview"
                  data-testid={`material-draft-preview-${draft.draftId}`}
                >
                  {previewText}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {failedState && (
        <div role="alert" className="material-draft-error" data-testid="material-draft-error">
          <span>{failedState.message}</span>
          <button
            type="button"
            className="ns-composer-img-btn"
            data-testid="material-draft-retry-btn"
            disabled={
              !canTriggerMaterialDraftRetry({
                failedAction: failedState.action,
                submitting,
                selectedCount: selectedItems.length,
                hasEmptyTitle,
              })
            }
            onClick={() => void (failedState.action === 'dismiss' ? handleDismiss() : handleConfirm())}
          >
            {failedState.action === 'dismiss' ? '重试忽略' : '重试创建'}
          </button>
        </div>
      )}

      <div className="material-draft-actions">
        <button
          type="button"
          className="btn-amber-solid material-draft-confirm-btn"
          data-testid="material-draft-confirm-btn"
          disabled={submitting !== null || selectedItems.length === 0 || hasEmptyTitle}
          onClick={() => void handleConfirm()}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className="material-draft-dismiss-btn"
          data-testid="material-draft-dismiss-btn"
          disabled={submitting !== null}
          onClick={() => void handleDismiss()}
        >
          {submitting === 'dismiss' ? '忽略中…' : '忽略草稿'}
        </button>
      </div>
    </section>
  );
}

import type { PlanEdge, PlanNodeId, PlanState, RedraftPreview } from '@nan-studio/protocol';
import { createContext, useContext } from 'react';
import type { CanvasNode, CanvasPlan } from './canvasDisplayTypes.js';
import './nodeRecovery.css';

export interface RecoveryActions {
  readonly retry: (node: CanvasNode) => void;
  readonly plan: (id: PlanNodeId) => void;
  readonly details: (node: CanvasNode) => void;
  readonly busy: ReadonlySet<PlanNodeId>;
  readonly preview: RedraftPreview | null;
  readonly branches?: ReadonlyMap<string, string>;
}
export const RecoveryContext = createContext<RecoveryActions | null>(null);

export function failureReason(node: CanvasNode) {
  return (
    ('mergeErrorMessage' in node && node.mergeErrorMessage) ||
    ('errorMessage' in node && node.errorMessage) ||
    node.mergeErrorSummary ||
    ('preflight' in node && node.preflight?.blockerMessage) ||
    node.deliverySummary ||
    '请查看执行记录'
  );
}
export function isLanding(node: CanvasNode): boolean {
  return node.kind === 'branch_merge' || node.kind === 'land';
}
export function landingLabel(node: CanvasNode) {
  if (node.draft) return '草稿';
  if (node.status === 'failed') return '合入失败';
  if (node.status === 'cancelled') return '已取消';
  if (node.status === 'completed') return '已合入';
  if (node.mergeStatus === 'queued') return '排队合入';
  if (node.mergeStatus === 'merging') return '合入中';
  return '待执行';
}

export function FailureActions({
  node,
  detail = false,
}: {
  readonly node: CanvasNode;
  readonly detail?: boolean;
}) {
  const actions = useContext(RecoveryContext);
  if (!actions || node.status !== 'failed') return null;
  const busy = actions.busy.has(node.id);
  const reason = failureReason(node);
  const files = node.mergeConflictFiles?.length
    ? node.mergeConflictFiles
    : 'preflight' in node
      ? node.preflight?.conflictFiles
      : undefined;
  return (
    <div className="failure-actions nodrag nopan">
      <strong style={{ color: 'var(--danger)' }}>
        {isLanding(node) ? '合入失败' : '失败'}
        {Boolean(files?.length) && ` · 冲突 ${files?.length} 个文件`}
      </strong>
      {detail ? (
        <>
          <span>{reason}</span>
          {node.deliverySummary && reason !== node.deliverySummary && (
            <details>
              <summary>执行摘要</summary>
              {node.deliverySummary}
            </details>
          )}
          {files?.map((file) => (
            <code key={file}>{file}</code>
          ))}
          {node.failedAttempts?.map((attempt) => (
            <details key={attempt.attemptId}>
              <summary>历史记录 · {new Date(attempt.failedAtMs).toLocaleString()}</summary>
              {attempt.message}
            </details>
          ))}
        </>
      ) : (
        <button
          type="button"
          className="failure-summary"
          title={reason}
          onClick={(event) => {
            event.stopPropagation();
            actions.details(node);
          }}
        >
          {reason}
        </button>
      )}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            actions.retry(node);
          }}
        >
          {busy ? '重试中…' : node.kind === 'branch_fork' && detail ? '重试 · 重新检查并拉出' : '重试'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            actions.plan(node.id);
          }}
        >
          继续规划
        </button>
      </div>
    </div>
  );
}

export function RedraftDialog({
  plan,
  preview,
  confirm,
  cancel,
  busy,
}: {
  readonly plan: CanvasPlan;
  readonly preview: RedraftPreview;
  readonly confirm: () => void;
  readonly cancel: () => void;
  readonly busy: boolean;
}) {
  return (
    <dialog
      className="redraft-dialog"
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={(event) => {
        if (busy) event.preventDefault();
        else cancel();
      }}
      aria-label="确认将此节点及下游转为草稿"
    >
      <strong>确认将此节点及下游转为草稿</strong>
      <p>共影响 {preview.nodeIds.length} 个节点，涉及多路汇合：</p>
      <ul>
        {preview.junctionNodeIds.map((id) => (
          <li key={id}>{plan.nodes.find((n) => n.id === id)?.title}</li>
        ))}
      </ul>
      <p>其他已完成或执行中的上游分支不会被改动。退回后将暂停这些节点的自动调度，重新确认草稿后恢复执行。</p>
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" disabled={busy} onClick={cancel}>
          取消
        </button>
        <button type="button" className="btn-amber-solid" disabled={busy} onClick={confirm}>
          确认转为草稿
        </button>
      </div>
    </dialog>
  );
}

export function previewRepairEdges(
  edges: readonly PlanEdge[],
  repairs: PlanState['repairs'],
): readonly PlanEdge[] {
  if (!repairs?.length) return edges;
  const links = repairs.flatMap((p) => p.reconnect);
  if (!links.length) return edges;
  const replaced = new Set(links.map((link) => link.originalEdgeId));
  return [
    ...edges.filter((edge) => !replaced.has(edge.id)),
    ...links.map((link) => ({
      id: link.originalEdgeId,
      kind: 'repair' as const,
      from: link.repairTailNodeId,
      to: link.downstreamNodeId,
      draft: true,
    })),
  ];
}

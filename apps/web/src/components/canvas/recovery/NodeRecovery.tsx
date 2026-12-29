import type {
  LockOwner,
  LockSnapshot,
  PlanCommand,
  PlanEdge,
  PlanNodeId,
  PlanRecovery,
  PlanState,
  RedraftPreview,
} from '@nan-studio/protocol';
import { createContext, useContext } from 'react';
import type { CanvasNode, CanvasPlan } from '../display/canvasDisplayTypes.js';
import './nodeRecovery.css';

export type RecoveryControl = Extract<PlanCommand, { readonly recoveryId: PlanRecovery['id'] }>['type'];

export interface RecoveryActions {
  readonly records?: readonly PlanRecovery[];
  readonly locks?: LockSnapshot | null;
  readonly active?: (CanvasPlan & { readonly repairs?: PlanState['repairs'] }) | null;
  readonly control?: (record: PlanRecovery, action: RecoveryControl) => Promise<boolean>;
  readonly confirm?: (ids: readonly PlanNodeId[]) => Promise<boolean>;
  readonly pending?: boolean;
  readonly retry: (node: CanvasNode) => void;
  readonly plan: (id: PlanNodeId) => void;
  readonly details: (node: CanvasNode) => void;
  readonly busy: ReadonlySet<PlanNodeId>;
  readonly preview: RedraftPreview | null;
  readonly branches?: ReadonlyMap<string, string>;
}
export const RecoveryContext = createContext<RecoveryActions | null>(null);

export function hasFailure(node: CanvasNode) {
  return node.status === 'failed' || (node.status === 'completed' && node.mergeStatus === 'conflict');
}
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
  summary,
  detail = false,
  actionsOnly = false,
}: {
  readonly actionsOnly?: boolean;
  readonly node: CanvasNode;
  readonly summary?: string | undefined;
  readonly detail?: boolean;
}) {
  const actions = useContext(RecoveryContext);
  if (!actions) return null;
  const record = recoveryFor(actions.records, node.id);
  if (!hasFailure(node)) return record ? <RecoveryStatus record={record} detail={detail} /> : null;
  const busy = actions.busy.has(node.id);
  const disabled =
    busy ||
    actions.pending ||
    Boolean(
      record &&
        ['planning', 'awaiting_confirmation', 'waiting_lock', 'running', 'succeeded'].includes(
          record.phase.status,
        ),
    );
  const reason = summary || failureReason(node);
  const files = node.mergeConflictFiles?.length
    ? node.mergeConflictFiles
    : 'preflight' in node
      ? node.preflight?.conflictFiles
      : undefined;
  return (
    <div className="failure-actions nodrag nopan">
      {record && <RecoveryStatus record={record} detail={detail} />}
      {!actionsOnly && (
        <>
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
        </>
      )}
      {detail && (node.relay || node.relayOwner) && (
        <small>重试将重新执行当前任务，可能增加用量。已有交付和历史记录会保留。</small>
      )}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation();
            actions.retry(node);
          }}
        >
          {busy ? '重试中…' : node.kind === 'branch_fork' && detail ? '重试 · 重新检查并拉出' : '重试'}
        </button>
        <button
          type="button"
          disabled={disabled}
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

export function recoveryFor(records: readonly PlanRecovery[] | undefined, id: PlanNodeId) {
  if (!records) return undefined;
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (
      r &&
      r.phase.status !== 'superseded' &&
      (r.target.nodeId === id || r.failures.some((f) => f.nodeId === id))
    )
      return r;
  }
  return undefined;
}

const pauseLabels = {
  limit_reached: '自动恢复已达上限',
  planning_failed: '自动修复规划失败',
  source_unavailable: '原失败现场不可用',
  dismissed: '已放弃修复草稿',
  interrupted: '修复已中断',
  approval_required: '需要人工授权',
};
export function recoveryLabel(record: PlanRecovery, locks?: LockSnapshot | null, planId?: PlanState['id']) {
  const phase = record.phase;
  const count = `${record.attemptsUsed}/${record.policy.maxAttempts}`;
  switch (phase.status) {
    case 'waiting_upstreams': {
      const waiting = record.waitingNodeIds?.length;
      const pending = waiting === undefined ? '' : ` · ${waiting} 项待结束`;
      return `等待其余上游结束 · ${record.failures.length} 项失败${pending} · ${count}`;
    }
    case 'planning':
      return `自动规划修复中 · ${count}`;
    case 'awaiting_confirmation':
      return `待确认修复 · ${count}`;
    case 'waiting_lock':
    case 'running': {
      const bucket = Object.values(locks?.buckets ?? {}).find(
        (b) => b.resource?.scope === 'global' && b.resource.id === 'auto-recovery',
      );
      const matches = ({ owner }: { owner: LockOwner }) =>
        owner.kind === 'plan_node' && owner.planId === planId && phase.nodeIds.includes(owner.planNodeId);
      if (phase.status === 'waiting_lock') {
        const pos = bucket?.waiters.findIndex(matches) ?? -1;
        return `等待全局修复锁${pos >= 0 ? `（排队第 ${pos + 1} 位）` : ''} · ${count}`;
      }
      return `自动修复中 · ${count}${bucket?.holders.some(matches) ? ' · 持有全局修复锁' : ''}`;
    }
    case 'paused':
      return `${pauseLabels[phase.reason]}（${count}），已暂停等待人工介入`;
    case 'cancelled':
      return '已取消恢复';
    case 'succeeded':
      return `修复成功 · ${count}`;
    case 'superseded':
      return '';
  }
}

export function RecoveryStatus({
  record,
  detail = false,
  drawer = false,
}: {
  readonly record: PlanRecovery;
  readonly detail?: boolean;
  readonly drawer?: boolean;
}) {
  const actions = useContext(RecoveryContext);
  if (!actions) return null;
  const { phase } = record;
  const plan = actions.active;
  const label = recoveryLabel(record, actions.locks, plan?.id);
  const name = (id: PlanNodeId) => plan?.nodes.find((n) => n.id === id)?.title ?? '节点详情暂不可用';
  const anchor = record.failures[0]?.nodeId ?? record.target.nodeId;

  if (!detail)
    return (
      <div className="failure-actions nodrag nopan">
        <button
          type="button"
          className="failure-summary"
          title={label}
          onClick={(e) => {
            e.stopPropagation();
            actions.plan(anchor);
          }}
        >
          {label}
        </button>
      </div>
    );
  const proposal = plan?.repairs?.find((p) => p.recoveryId === record.id);
  return (
    <section className="failure-actions recovery-detail" aria-live="polite">
      <strong>{label}</strong>
      {phase.status === 'paused' && phase.message && <span>{phase.message}</span>}
      {!!record.waitingNodeIds?.length && (
        <span>仍在等待 · {record.waitingNodeIds.map(name).join('、')}</span>
      )}
      {!!record.successfulNodeIds.length && (
        <span>复用成果 · {record.successfulNodeIds.map(name).join('、')}</span>
      )}
      {record.failures.map((f) => {
        const node = plan?.nodes.find((n) => n.id === f.nodeId);
        return (
          <details key={f.nodeId}>
            <summary>{name(f.nodeId)}</summary>
            {node && failureReason(node)}
            {node?.mergeConflictFiles?.map((file) => (
              <div key={file}>{file}</div>
            ))}
          </details>
        );
      })}
      {!drawer && proposal && (
        <span>
          接回下游 · {proposal.reconnect.map((edge) => name(edge.downstreamNodeId)).join('、') || '无'}
        </span>
      )}
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        {phase.status === 'awaiting_confirmation' && (
          <>
            {!drawer && (
              <button
                type="button"
                disabled={actions.pending}
                onClick={() => void actions.confirm?.(phase.nodeIds)}
              >
                确认执行
              </button>
            )}
            <button
              type="button"
              disabled={actions.pending}
              onClick={() => void actions.control?.(record, 'plan.recovery_dismiss')}
            >
              放弃草稿
            </button>
          </>
        )}
        {phase.status === 'paused' || phase.status === 'cancelled' ? (
          <button
            type="button"
            disabled={actions.pending}
            onClick={() => void actions.control?.(record, 'plan.recovery_reset')}
          >
            重置次数并恢复
          </button>
        ) : (
          phase.status !== 'succeeded' &&
          phase.status !== 'superseded' &&
          phase.status !== 'awaiting_confirmation' && (
            <button
              type="button"
              disabled={actions.pending}
              onClick={() => void actions.control?.(record, 'plan.recovery_cancel')}
            >
              取消恢复
            </button>
          )
        )}
      </div>
    </section>
  );
}

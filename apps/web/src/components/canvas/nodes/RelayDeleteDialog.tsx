import type { PlanNodeId, PlanState } from '@nan-studio/protocol';
import { useState } from 'react';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';

export type RelayDeletion = { nodeId: PlanNodeId; expectedSeq: number; stopping: boolean };

// The canvas index carries status only. The core checks the actual question and dependencies.
export function relayDeletion(node: CanvasNode | undefined, seq: number): RelayDeletion | null {
  if (!node?.relay || (node.status !== 'pending' && node.status !== 'awaiting_approval')) return null;
  return { nodeId: node.id, expectedSeq: seq, stopping: node.status === 'awaiting_approval' };
}

export function RelayDeleteDialog({
  plan,
  request,
  loadFailed,
  retry,
  cancel,
  confirm,
}: {
  plan: PlanState | undefined;
  request: RelayDeletion;
  loadFailed: boolean;
  retry: () => void;
  cancel: () => void;
  confirm: () => Promise<string | undefined>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const { nodeId, expectedSeq, stopping } = request;
  const target = plan?.nodes.find((n) => n.id === nodeId);
  const current = plan && relayDeletion(target, plan.lastSeq);
  const changed = current?.expectedSeq !== expectedSeq || current.stopping !== stopping;
  const question =
    target?.kind === 'planner' && target.plannerProgress?.kind === 'clarifying'
      ? target.plannerProgress.question.title
      : target?.deliverySummary;
  const source = plan?.nodes.find((n) => n.id === target?.relay?.source);
  // Read the full plan on demand so folded groups don't hide affected connections.
  const downstream = new Set(plan?.edges.filter((e) => e.from === nodeId).map((e) => e.to));
  const successors = plan?.nodes.filter((n) => downstream.has(n.id)) ?? [];

  async function submit() {
    if (busy || changed || loadFailed) return;
    setBusy(true);
    setError(undefined);
    try {
      setError(await confirm());
    } catch {
      setError('提交失败，请检查连接后重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      className="redraft-dialog completed-delete-dialog"
      aria-label="确认删除接力？"
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={(event) => {
        if (busy) event.preventDefault();
        else cancel();
      }}
    >
      <strong>确认删除接力？</strong>
      {loadFailed ? (
        <p role="alert">无法读取接力连线，请重试。</p>
      ) : !plan ? (
        <p role="status">正在检查接力连线…</p>
      ) : changed ? (
        <p role="alert">规划或接力状态已变化，请返回画布重新确认。</p>
      ) : (
        <>
          <p>
            {source ? <>将关闭「{source.title}」的接力。</> : '来源节点已删除。'}
            {stopping
              ? '助理将不再等待你的回复。只删除这张接力卡，无法撤销。'
              : '只删除这张待触发的接力卡，无法撤销。'}
          </p>
          {stopping && question && <p>待确认内容：{question}</p>}
          {successors.length > 0 && (
            <>
              <p>
                {stopping
                  ? '请先处理以下下游依赖，再删除接力。'
                  : source
                    ? '将恢复以下连线，保留下游及其其他依赖。'
                    : '以下下游已失去来源，无法自动恢复连线。'}
              </p>
              <ul>
                {successors.map((n) => (
                  <li key={n.id}>
                    {!stopping && source && <>{source.title} → </>}
                    {n.title}
                  </li>
                ))}
              </ul>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
      <div className="row">
        <button type="button" disabled={busy} onClick={cancel}>
          取消
        </button>
        {loadFailed ? (
          <button type="button" onClick={retry}>
            重试
          </button>
        ) : (
          !changed && (
            <button type="button" className="danger" disabled={busy} onClick={submit}>
              {busy ? '删除中…' : stopping ? '停止并删除' : '确认删除'}
            </button>
          )
        )}
      </div>
    </dialog>
  );
}

import type { PlanNodeId, PlanState } from '@nan-studio/protocol';
import { useState } from 'react';

export function RelayDeleteDialog({
  plan,
  nodeId,
  loadFailed,
  retry,
  cancel,
  confirm,
}: {
  plan: PlanState | undefined;
  nodeId: PlanNodeId;
  loadFailed: boolean;
  retry: () => void;
  cancel: () => void;
  confirm: () => Promise<string | undefined>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const target = plan?.nodes.find((n) => n.id === nodeId);
  const source = plan?.nodes.find((n) => n.id === target?.relay?.source);
  // Read the full plan on demand so folded groups don't hide affected connections.
  const downstream = new Set(plan?.edges.filter((e) => e.from === nodeId).map((e) => e.to));
  const successors = plan?.nodes.filter((n) => downstream.has(n.id)) ?? [];

  async function submit() {
    if (busy) return;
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
      ) : !target?.relay || target.status !== 'pending' ? (
        <p role="alert">接力已变化，请返回画布查看。</p>
      ) : (
        <>
          <p>
            {source ? <>将关闭「{source.title}」的接力。</> : '来源节点已删除。'}
            只删除这张待触发的接力卡，无法撤销。
          </p>
          {successors.length > 0 && (
            <>
              <p>
                {source ? '将恢复以下连线，保留下游及其其他依赖。' : '以下下游已失去来源，无法自动恢复连线。'}
              </p>
              <ul>
                {successors.map((n) => (
                  <li key={n.id}>
                    {source && <>{source.title} → </>}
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
          target?.relay &&
          target.status === 'pending' && (
            <button type="button" className="danger" disabled={busy} onClick={submit}>
              {busy ? '删除中…' : '确认删除'}
            </button>
          )
        )}
      </div>
    </dialog>
  );
}

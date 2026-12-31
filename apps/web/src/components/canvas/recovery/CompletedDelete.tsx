import type { RemoteStudioClient } from '@nan-studio/client';
import type { AnyCommand, CompletedNodeDeletePreview, PlanId } from '@nan-studio/protocol';
import { useState } from 'react';
import type { ContextMenuItem } from '../../../interaction/contextMenuModel.js';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import { plannerPrompt } from '../layout/canvasViewModel.js';

export type DeleteTarget = { readonly title: string } & (
  | { readonly planner?: never; readonly preview: CompletedNodeDeletePreview }
  | {
      readonly planner: true;
      readonly preview: Pick<CompletedNodeDeletePreview, 'planId' | 'planNodeId' | 'expectedSeq'>;
    }
);

export function plannerDeleteTarget(
  planId: PlanId,
  expectedSeq: number,
  node: CanvasNode,
): DeleteTarget | undefined {
  if (
    node.kind !== 'planner' ||
    node.draft ||
    node.relay ||
    node.subPlan ||
    !['running', 'cancelled', 'failed', 'pending', 'awaiting_approval'].includes(node.status)
  )
    return;
  return {
    title: plannerPrompt(node.goal?.trim() ?? '').slice(0, 120) || node.title,
    planner: true,
    preview: { planId, planNodeId: node.id, expectedSeq },
  };
}

type MenuAction = Extract<ContextMenuItem, { kind: 'item' }>;

export function completedDeleteItem(
  client: Pick<RemoteStudioClient, 'previewCompletedNodeDelete'>,
  planId: PlanId,
  node: CanvasNode,
  open: (target: DeleteTarget) => void,
): MenuAction | undefined {
  const wishPhase = node.well?.phase ?? node.wishPreview?.phase;
  const deletableWish =
    (Boolean(node.wish) || Boolean(node.wishPreview)) &&
    !node.draft &&
    (wishPhase === 'paused' || wishPhase === 'stopped');
  const wishRoot = node.wishCard?.role === 'wish';
  if (node.wishCard && !wishRoot) return;
  if (node.kind === 'root' || node.draft || (node.status !== 'completed' && !deletableWish && !wishRoot))
    return;
  const action = {
    kind: 'item',
    id: 'plan-node-delete-completed',
    label: wishRoot ? '删除整棵许愿树' : '删除节点',
    danger: true,
  } as const;
  const blocked = (reason: string): MenuAction => ({
    ...action,
    disabled: true,
    disabledReason: reason,
    onSelect: () => {},
  });
  return {
    ...blocked('正在检查删除范围…'),
    resolveItem: async () => {
      const result = await client.previewCompletedNodeDelete(planId, node.id);
      if (!result.ok) return blocked(result.error.message);
      const preview = result.value;
      if (preview.planId !== planId || preview.planNodeId !== node.id)
        return blocked('节点已变化，请重新打开菜单');
      if (preview.status !== 'allowed') return blocked(preview.message);
      return { ...action, onSelect: () => open({ preview, title: node.title }) };
    },
  };
}

export function CompletedDeleteDialog({
  target,
  cancel,
  confirm,
}: {
  readonly target: DeleteTarget;
  readonly cancel: () => void;
  readonly confirm: (
    command: Extract<AnyCommand, { type: 'plan.completed_node_delete' | 'plan.branch_remove' }>,
  ) => Promise<string | undefined>;
}) {
  const [state, setState] = useState<'ready' | 'pending' | { error: string }>('ready');
  const { planId, planNodeId, expectedSeq } = target.preview;
  const downstreamCount = target.planner ? 0 : target.preview.downstreamCount;
  const heading = target.planner ? '确认删除规划任务？' : '确认删除节点？';
  const busy = state === 'pending';
  async function submit() {
    if (state !== 'ready') return;
    setState('pending');
    try {
      const error = await confirm({
        type: target.planner ? 'plan.branch_remove' : 'plan.completed_node_delete',
        planId,
        planNodeId,
        expectedSeq,
        by: 'human',
      });
      if (error !== undefined) setState({ error });
    } catch {
      setState({ error: '提交失败，请刷新画布后重新确认。' });
    }
  }
  return (
    <dialog
      className="redraft-dialog completed-delete-dialog"
      aria-label={heading}
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={(event) => {
        if (busy) event.preventDefault();
        else cancel();
      }}
    >
      <strong>{heading}</strong>
      <p>
        将删除「<span title={target.title}>{target.title}</span>」
        {downstreamCount > 0 && `及其 ${downstreamCount} 个下游节点`}，此操作无法撤销。
      </p>
      {target.planner && <p>若仍在规划，将同时停止本轮。有关联下游或被其他节点引用时不会删除。</p>}
      {typeof state === 'object' && <p role="alert">{state.error}</p>}
      <div className="row">
        <button type="button" disabled={busy} onClick={cancel}>
          {typeof state === 'object' ? '关闭' : '取消'}
        </button>
        {typeof state !== 'object' && (
          <button type="button" className="danger" disabled={busy} onClick={submit}>
            {busy ? '删除中…' : '确认删除'}
          </button>
        )}
      </div>
    </dialog>
  );
}

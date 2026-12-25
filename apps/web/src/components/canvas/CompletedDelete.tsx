import type { RemoteStudioClient } from '@nan-studio/client';
import type { AnyCommand, CompletedNodeDeletePreview, PlanId } from '@nan-studio/protocol';
import { useState } from 'react';
import type { ContextMenuItem } from '../../interaction/contextMenuModel.js';
import type { CanvasNode } from './canvasDisplayTypes.js';

export interface DeleteTarget {
  readonly title: string;
  readonly preview: CompletedNodeDeletePreview;
}

type MenuAction = Extract<ContextMenuItem, { kind: 'item' }>;

export function completedDeleteItem(
  client: Pick<RemoteStudioClient, 'previewCompletedNodeDelete'>,
  planId: PlanId,
  node: CanvasNode,
  open: (target: DeleteTarget) => void,
): MenuAction | undefined {
  if (node.kind === 'root' || node.draft || node.status !== 'completed') return;
  const action = {
    kind: 'item',
    id: 'plan-node-delete-completed',
    label: '删除节点',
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
    command: Extract<AnyCommand, { type: 'plan.completed_node_delete' }>,
  ) => Promise<string | undefined>;
}) {
  const [state, setState] = useState<'ready' | 'pending' | { error: string }>('ready');
  const { planId, planNodeId, expectedSeq, downstreamCount } = target.preview;
  const busy = state === 'pending';
  async function submit() {
    if (state !== 'ready') return;
    setState('pending');
    try {
      const error = await confirm({
        type: 'plan.completed_node_delete',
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
      aria-label="确认删除节点？"
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={(event) => {
        if (busy) event.preventDefault();
        else cancel();
      }}
    >
      <strong>确认删除节点？</strong>
      <p>
        将删除「<span title={target.title}>{target.title}</span>」
        {downstreamCount > 0 && `及其 ${downstreamCount} 个下游节点`}，此操作无法撤销。
      </p>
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

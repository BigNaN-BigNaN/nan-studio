import { canEditPlanIncomingEdges, type PlanEdge } from '@nan-studio/protocol';
import type { ContextMenuItem } from '../../../interaction/contextMenuModel.js';
import type { CanvasNode, CanvasPlan } from '../display/canvasDisplayTypes.js';

export const NODE_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: '草稿',
  pending: '待启动',
  waiting: '等待投喂',
  running: '执行中',
  awaiting_approval: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  archived: '已归档',
  superseded: '已替代',
};

export function incomingEdgeReason(node: CanvasNode): string | undefined {
  if (canEditPlanIncomingEdges(node)) return undefined;
  if (node.kind === 'root') return '根节点不接受入线';
  return `目标节点${NODE_STATUS_LABELS[node.status]}，无法修改入线`;
}

export function planEdgeMenu(
  plan: CanvasPlan,
  edgeId: string,
  disconnect: (id: PlanEdge['id']) => Promise<void>,
): ContextMenuItem[] {
  const edge = plan.edges.find((item) => item.id === edgeId);
  if (!edge) return [];
  const target = plan.nodes.find((node) => node.id === edge.to);
  const reason = target ? incomingEdgeReason(target) : '目标节点已移除';
  return [
    {
      kind: 'item',
      id: 'plan-edge-remove',
      danger: true,
      label: reason ? `断开连接（${reason}）` : '断开连接',
      ...(reason && { disabled: true, disabledReason: reason }),
      onSelect: () => (reason ? undefined : disconnect(edge.id)),
    },
  ];
}

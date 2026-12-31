import {
  type CompletedNodeDeletePreview,
  makeAssistantNodeRunId,
  type PlanNode,
  type PlanNodeId,
  type PlanState,
} from '@nan-studio/protocol';

import { wishTreeRemoval } from './wish-tree.js';

function isRestingDeletableWish(node: PlanNode): boolean {
  return !!node.wish && !node.draft && (node.well?.phase === 'paused' || node.well?.phase === 'stopped');
}

function active(state: PlanState, node: PlanNode): boolean {
  if (node.well) {
    if (
      ['thinking', 'waiting', 'pausing'].includes(node.well.phase) ||
      node.well.tasks.some((t) => t.status === 'queued' || t.status === 'running')
    )
      return true;
  } else if (!['completed', 'failed', 'cancelled', 'draft', 'archived', 'superseded'].includes(node.status)) {
    return true;
  }
  if (node.mergeStatus && ['queued', 'merging', 'conflict', 'resolving'].includes(node.mergeStatus))
    return true;
  const request = state.assistantRequests?.[makeAssistantNodeRunId(state.id, node.id)];
  return (
    !!node.lockWaitOwnerKey ||
    (!!request && request.status !== 'aborted') ||
    (node.kind === 'work' && (node.workStatus === 'running' || node.workStatus === 'awaiting_approval'))
  );
}

export function completedNodeDeleteScope(
  state: PlanState,
  planNodeId: PlanNodeId,
  busyIds: readonly PlanNodeId[] = [],
) {
  const nodes = new Map(state.nodes.map((n) => [n.id, n]));
  const target = nodes.get(planNodeId);
  const cascadeRemovedIds: PlanNodeId[] = [];
  function result(status: CompletedNodeDeletePreview['status'], message: string) {
    const preview: CompletedNodeDeletePreview = {
      planId: state.id,
      planNodeId,
      expectedSeq: state.lastSeq,
      downstreamCount: cascadeRemovedIds.length,
      status,
      message,
    };
    return { preview, cascadeRemovedIds };
  }
  const removal = wishTreeRemoval(state, planNodeId);
  if (typeof removal === 'string') return result('ineligible', removal);
  if (removal) {
    cascadeRemovedIds.push(...(removal.removedNodeIds ?? []).filter((id) => id !== planNodeId));
    return result('allowed', '');
  }
  if (
    !target ||
    target.kind === 'root' ||
    target.draft ||
    (target.status !== 'completed' && !isRestingDeletableWish(target))
  )
    return result('ineligible', '仅可删除非根的已完成节点或已暂停、已停止的许愿节点');

  const outgoing = new Map<PlanNodeId, PlanNodeId[]>();
  function link(from: PlanNodeId, to: PlanNodeId) {
    const children = outgoing.get(from);
    if (children) children.push(to);
    else outgoing.set(from, [to]);
  }
  // Manual input wires are dependencies here. Material and node sourceRefs stay outside the graph.
  for (const edge of state.edges) link(edge.from, edge.to);
  for (const node of state.nodes) {
    if (node.kind === 'join') for (const from of node.dependsOn) link(from, node.id);
    if (node.kind === 'wait') for (const to of node.blocks) link(node.id, to);
  }
  const visiting = new Set<PlanNodeId>([planNodeId]);
  const visited = new Set<PlanNodeId>();
  const stack: Array<{ id: PlanNodeId; index: number }> = [{ id: planNodeId, index: 0 }];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (!frame) break;
    const children = outgoing.get(frame.id) ?? [];
    if (frame.index >= children.length) {
      stack.pop();
      visiting.delete(frame.id);
      visited.add(frame.id);
      continue;
    }
    const child = children[frame.index++];
    if (child === undefined) continue;
    if (visiting.has(child)) {
      cascadeRemovedIds.length = 0;
      return result('ineligible', '检测到依赖环，无法安全确定删除范围');
    }
    if (visited.has(child)) continue;
    visiting.add(child);
    cascadeRemovedIds.push(child);
    stack.push({ id: child, index: 0 });
  }
  const scope = visited;
  const busy = new Set(busyIds);
  for (const id of scope) {
    const node = nodes.get(id);
    if (!node || node.kind === 'root') return result('ineligible', '节点关系已变化，请刷新后重新确认');
    if (busy.has(id) || active(state, node))
      return result(
        'active',
        id === planNodeId ? '节点仍在执行或收尾，暂时无法删除' : '下游节点正在执行，暂时无法删除',
      );
  }
  for (const [from, children] of outgoing) {
    if (!scope.has(from) && children.some((to) => to !== planNodeId && scope.has(to)))
      return result('shared', '下游存在被其他分支共享的节点，无法删除');
  }
  return result('allowed', '');
}

import type { NodeId, PlanNodeId, WorkId, WorkState } from '@nan-studio/protocol';
import type { CanvasNode } from '../../components/canvas/display/canvasDisplayTypes.js';

export interface PendingGateEntry {
  readonly planNodeId: PlanNodeId;
  readonly workId: WorkId;
  readonly workTitle: string;
  readonly nodeId: NodeId;
  readonly nodeName: string;
  readonly attempt: number;
}

export function collectPendingGates(
  nodes: readonly CanvasNode[],
  workStatesById: Readonly<Record<string, WorkState | undefined>>,
): readonly PendingGateEntry[] {
  const result: PendingGateEntry[] = [];
  for (const node of nodes) {
    if (node.kind !== 'work' || !node.workId) continue;
    if (node.status === 'archived' || node.status === 'superseded' || node.status === 'cancelled') {
      continue;
    }
    const ws = workStatesById[node.workId];
    if (!ws) continue;
    for (const planNode of ws.plan.nodes) {
      if (planNode.kind !== 'gate' && !planNode.decision) continue;
      const runtime = ws.nodes[planNode.id];
      if (runtime?.status !== 'awaiting') continue;
      result.push({
        planNodeId: node.id,
        workId: ws.id,
        workTitle: node.title,
        nodeId: planNode.id,
        nodeName: planNode.name || planNode.id,
        attempt: runtime.attempt,
      });
    }
  }
  return result;
}

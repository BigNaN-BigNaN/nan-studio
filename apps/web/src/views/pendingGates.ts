import type { CaseNode, CaseNodeId, NodeId, WorkId, WorkState } from '@nan-studio/protocol';

export interface PendingGateEntry {
  readonly caseNodeId: CaseNodeId;
  readonly workId: WorkId;
  readonly workTitle: string;
  readonly nodeId: NodeId;
  readonly nodeName: string;
  readonly attempt: number;
  readonly subFlowRfId: string;
}

export function buildSubFlowRfId(caseNodeId: string, subNodeId: string): string {
  return `${caseNodeId}::sub::${subNodeId}`;
}

export function collectPendingGates(
  nodes: readonly CaseNode[],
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
      if (planNode.kind !== 'gate') continue;
      const runtime = ws.nodes[planNode.id];
      if (runtime?.status !== 'awaiting') continue;
      result.push({
        caseNodeId: node.id,
        workId: ws.id,
        workTitle: node.title,
        nodeId: planNode.id,
        nodeName: planNode.name || planNode.id,
        attempt: runtime.attempt,
        subFlowRfId: buildSubFlowRfId(node.id, planNode.id),
      });
    }
  }
  return result;
}

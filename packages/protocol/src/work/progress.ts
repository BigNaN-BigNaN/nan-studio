import type { FlowEdge, FlowNode } from '../flow/ir.js';
import type { NodeId } from '../kernel/brand.js';
import type { NodeState, WorkState } from './state.js';

export interface WorkStepProgress {
  readonly done: number;
  readonly total: number;
  readonly text: string;
}

const EXECUTED_NODE_STATUSES: ReadonlySet<NodeState['status']> = new Set([
  'completed',
  'running',
  'awaiting',
  'coworking',
  'stopped',
  'failed',
]);

/**
 * Compute effective task/gate step progress from the active execution graph.
 * Completed branch nodes prune untaken conditional paths; back-edges and cycles
 * are guarded against infinite traversal; completed works never report under-full
 * ratios due to unexecuted pending/cancelled conditional nodes.
 */
export function computeWorkStepProgress(ws: WorkState): WorkStepProgress {
  const { nodes: planNodes, edges: planEdges } = ws.plan;
  const nodeById = new Map<NodeId, FlowNode>();
  for (const n of planNodes) {
    nodeById.set(n.id, n);
  }

  const forwardEdgesByFrom = new Map<NodeId, FlowEdge[]>();
  const hasForwardIn = new Set<NodeId>();
  for (const e of planEdges) {
    if (e.back) continue;
    hasForwardIn.add(e.to);
    const list = forwardEdgesByFrom.get(e.from);
    if (list) {
      list.push(e);
    } else {
      forwardEdgesByFrom.set(e.from, [e]);
    }
  }

  const startNodes = planNodes.filter((n) => n.kind === 'start');
  const queue: NodeId[] =
    startNodes.length > 0
      ? startNodes.map((n) => n.id)
      : planNodes.filter((n) => !hasForwardIn.has(n.id)).map((n) => n.id);

  const reachable = new Set<NodeId>();
  let head = 0;
  while (head < queue.length) {
    const curId = queue[head++]!;
    if (reachable.has(curId)) continue;
    reachable.add(curId);

    const outEdges = forwardEdgesByFrom.get(curId);
    if (!outEdges || outEdges.length === 0) continue;

    const curDef = nodeById.get(curId);
    const curState = ws.nodes[curId];
    const resolvedBranchExit =
      curDef?.kind === 'branch' &&
      curState?.status === 'completed' &&
      curState.exit !== undefined &&
      curState.exit.length > 0
        ? curState.exit
        : undefined;

    for (const edge of outEdges) {
      if (resolvedBranchExit !== undefined && edge.exit !== resolvedBranchExit) {
        continue;
      }
      if (!reachable.has(edge.to)) {
        queue.push(edge.to);
      }
    }
  }

  const countedNodes = planNodes.filter((n) => {
    if (n.kind !== 'task' && n.kind !== 'gate') return false;
    const status = ws.nodes[n.id]?.status;
    return reachable.has(n.id) || (status !== undefined && EXECUTED_NODE_STATUSES.has(status));
  });

  const done = countedNodes.filter((n) => ws.nodes[n.id]?.status === 'completed').length;

  let total = countedNodes.length;
  if (ws.status === 'completed' && done > 0) {
    total = countedNodes.filter((n) => {
      const status = ws.nodes[n.id]?.status ?? 'pending';
      return status !== 'pending' && status !== 'cancelled';
    }).length;
  }

  return {
    done,
    total,
    text: `${done}/${total}`,
  };
}

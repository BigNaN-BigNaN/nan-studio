import type { FlowDocument, FlowEdge, FlowNode, WorkState } from '@nan-studio/protocol';

export type CompactStageStatus =
  | 'waiting'
  | 'merge'
  | 'draft'
  | 'done'
  | 'queued'
  | 'stopped'
  | 'running'
  | 'gate'
  | 'rejected'
  | 'conflict'
  | 'pending';

export interface CompactStageStep {
  readonly id: string;
  readonly label: string;
  readonly status: CompactStageStatus;
}

export type CompactStageFlowItem =
  | { readonly kind: 'step'; readonly step: CompactStageStep }
  | { readonly kind: 'parallel'; readonly id: string; readonly branches: readonly CompactStageStep[] };

export interface CompactStageFlowModel {
  readonly historyItems: readonly CompactStageFlowItem[];
  readonly activeItems: readonly CompactStageFlowItem[];
}

export const stageLabels: Record<CompactStageStatus, string> = {
  waiting: '等待中',
  merge: '冲突',
  draft: '待确认',
  done: '已完成',
  running: '执行中',
  queued: '排队中',
  gate: '待确认',
  conflict: '失败',
  rejected: '已取消',
  pending: '待执行',
  stopped: '已停止',
};

export function stageStatus(status: import('@nan-studio/protocol').NodeState['status']): CompactStageStatus {
  switch (status) {
    case 'completed':
      return 'done';
    case 'coworking':
      return 'running';
    case 'awaiting':
      return 'gate';
    case 'failed':
      return 'conflict';
    case 'cancelled':
      return 'rejected';
    default:
      return status;
  }
}

interface StageGraphNodeLike {
  readonly id: string;
  readonly kind: FlowNode['kind'];
  readonly name?: string;
}

interface StageGraphEdgeLike {
  readonly from: string;
  readonly to: string;
  readonly back?: unknown;
}

function buildCompactStageFlowFromGraph<TNode extends StageGraphNodeLike>(
  nodesInput: readonly TNode[],
  edgesInput: readonly StageGraphEdgeLike[],
  resolveStatus: (node: TNode) => CompactStageStatus,
  maxTailItems = 3,
): CompactStageFlowModel {
  const nodes = nodesInput.filter((n) => n.kind !== 'start' && n.kind !== 'end');
  if (nodes.length === 0) {
    return { historyItems: [], activeItems: [] };
  }

  const nodeById = new Map<string, TNode>(nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, string[]>();
  const incomingCount = new Map<string, number>();

  for (const n of nodes) {
    outgoing.set(n.id, []);
    incomingCount.set(n.id, 0);
  }
  for (const edge of edgesInput) {
    if (edge.back) continue;
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) continue;
    outgoing.get(edge.from)!.push(edge.to);
    incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
  }

  // Topological level grouping: nodes at the same BFS depth >= 2 form a parallel lane block
  const depth = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((incomingCount.get(n.id) ?? 0) === 0) {
      depth.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (queue.length === 0 && nodes[0]) {
    depth.set(nodes[0].id, 0);
    queue.push(nodes[0].id);
  }

  let cursor = 0;
  while (cursor < queue.length) {
    const id = queue[cursor++]!;
    const d = depth.get(id) ?? 0;
    for (const next of outgoing.get(id) ?? []) {
      const prev = depth.get(next);
      if (prev === undefined || d + 1 > prev) {
        depth.set(next, d + 1);
        queue.push(next);
      }
    }
  }

  // Ensure any disconnected node still has a deterministic depth
  let maxD = 0;
  for (const v of depth.values()) {
    if (v > maxD) maxD = v;
  }
  for (const n of nodes) {
    if (!depth.has(n.id)) {
      maxD += 1;
      depth.set(n.id, maxD);
    }
  }

  const buckets = new Map<number, TNode[]>();
  for (const n of nodes) {
    if (n.kind === 'fork' || n.kind === 'join') continue;
    const d = depth.get(n.id) ?? 0;
    const list = buckets.get(d);
    if (list) list.push(n);
    else buckets.set(d, [n]);
  }

  const orderedDepths = [...buckets.keys()].sort((a, b) => a - b);
  const items: CompactStageFlowItem[] = [];

  for (const d of orderedDepths) {
    const bucket = buckets.get(d)!;
    if (bucket.length === 1) {
      const n = bucket[0]!;
      items.push({
        kind: 'step',
        step: {
          id: n.id,
          label: n.name ?? n.id,
          status: resolveStatus(n),
        },
      });
    } else if (bucket.length > 1) {
      items.push({
        kind: 'parallel',
        id: `par-${d}-${bucket.map((b) => b.id).join('_')}`,
        branches: bucket.map((n) => ({
          id: n.id,
          label: n.name ?? n.id,
          status: resolveStatus(n),
        })),
      });
    }
  }

  if (items.length <= maxTailItems) {
    return { historyItems: [], activeItems: items };
  }

  // Keep the active/tail items visible, fold earlier completed items into historyItems
  const isItemDone = (item: CompactStageFlowItem): boolean =>
    item.kind === 'step'
      ? item.step.status === 'done' || item.step.status === 'rejected'
      : item.branches.every((b) => b.status === 'done');

  let firstNonDone = items.findIndex((it) => !isItemDone(it));
  if (firstNonDone < 0) {
    firstNonDone = Math.max(0, items.length - maxTailItems);
  }
  const splitIdx = Math.min(firstNonDone, Math.max(0, items.length - maxTailItems));
  return {
    historyItems: items.slice(0, splitIdx),
    activeItems: items.slice(splitIdx),
  };
}

/**
 * Project a Work's FlowIR + live node states into a compact stage flow model:
 * - Groups parallel fan-out branches into stacked `parallel` blocks (`并行 ×N`).
 * - Separates completed older history into `historyItems` so cards focus on the active tail.
 */
export function buildCompactStageFlow(work: WorkState, maxTailItems = 3): CompactStageFlowModel {
  return buildCompactStageFlowFromGraph(
    work.plan.nodes,
    work.plan.edges as readonly FlowEdge[],
    (node) => stageStatus(work.nodes[node.id]?.status ?? 'pending'),
    maxTailItems,
  );
}

/**
 * Project a FlowDocument blueprint (e.g. a draft preview work node with flowId but no workId)
 * into the same CompactStageFlowModel structure with all stages marked `pending`.
 */
export function buildCompactStageFlowFromFlowDoc(
  doc: Pick<FlowDocument, 'nodes' | 'edges'>,
  maxTailItems = 3,
): CompactStageFlowModel {
  return buildCompactStageFlowFromGraph(doc.nodes, doc.edges, () => 'pending', maxTailItems);
}

export function relayStep(node: import('../display/canvasDisplayTypes.js').CanvasNode): CompactStageStep {
  const status =
    node.mergeStatus === 'conflict'
      ? 'merge'
      : node.draft
        ? 'draft'
        : (
            {
              completed: 'done',
              running: 'running',
              awaiting_approval: 'gate',
              failed: 'conflict',
              cancelled: 'rejected',
              archived: 'stopped',
              superseded: 'stopped',
              waiting: 'waiting',
              pending: 'pending',
              draft: 'draft',
            } as const
          )[node.status];
  return { id: node.id, label: node.title, status };
}
